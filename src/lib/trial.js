// 领域「立即试采」：只跑这个领域的 1-2 个查询，30 秒硬超时，拿不到就返回已有的。
//
// 为什么需要它（设计契约 4.1）：用户建完领域后不能等第二天才发现配错了。
// 试采是产品信任的基石——「找到 12 条，8 条看起来相关」必须当场给出。
//
// 四条硬约束：
//   1. 零 Key 必须可用：领域关键词为空 / 全是中文时，用 config/domain-roots.json 展开成英文再搜
//   2. 不碰全量配额、不影响其它领域：只读，不写任何配置文件（试采结果由前端在「确认」时提交）
//   3. 30 秒硬超时：超时返回已拿到的部分结果 + timedOut: true，绝不空等
//   4. 只做 GitHub：行业资讯 / 论文是 Round 3 的数据源扩展，本轮不做，
//      所以这里不提供「假勾选框」对应的后端能力，避免界面承诺了却拿不到东西。
//
// 复用（不重写）：
//   - discover.js 的 buildQuery / discoverByKeywords（含 GitHub 403 退避与查询间隔）
//   - domain-roots.js 的 expandChineseRoots（中文 → 英文词根）
//   - domains.js 的 classifyByDomains（解释「为什么这条属于这个领域」）
import { buildQuery, discoverByKeywords } from './discover.js';
import { expandChineseRoots } from './domain-roots.js';
import { classifyByDomains, getDomain } from './domains.js';
import path from 'node:path';
import { CONFIG_DIR, readJSON } from './util.js';

/** 试采的硬超时（毫秒）。契约 4.1 要求「30 秒内看到结果」 */
export const TRIAL_TIMEOUT_MS = 30000;
/** 一次试采最多跑几个关键词。契约要求「1-2 个 query，不动全量配额」 */
export const TRIAL_MAX_KEYWORDS = 2;

/**
 * 试采必须与正式采集**用同一套门槛**，否则试采就是在说谎（Round 2 修正 C3）。
 *
 * 原实现：试采 minStars=10、十年窗口；正式采集读 config/sources.json 的
 * github.minStars（当前 120）。实测同一批结果：试采 21 条 → 星数 ≥120 的只有 2 条
 * → 正式采集最终只入选 1 条。用户看到「找到 21 条」，第二天只拿到 1 条，
 * 这是对产品信任最直接的伤害。
 *
 * 现在：直接从 sources.json 读，不写死任何数字。读不到时用 100（与 github.js 的兜底一致）。
 */
export function trialThresholds(domain) {
  let minStars = 100;
  let windowDays = 90;
  try {
    const cfg = readJSON(path.join(CONFIG_DIR, 'sources.json'), null) || {};
    const gh = cfg.github || {};
    if (Number.isFinite(Number(gh.minStars))) minStars = Number(gh.minStars);
    // 与正式采集的 fresh 窗口对齐（sources.json 里是 [7,30,90]，取最大）
    const wins = gh.fresh && Array.isArray(gh.fresh.windows) ? gh.fresh.windows.filter((n) => Number.isFinite(Number(n))) : [];
    if (wins.length) windowDays = Math.max.apply(null, wins);
  } catch { /* 读不到就用上面的默认值 */ }
  // 领域级门槛优先（C3）：垂直领域可以自己定一个更低的星数线和更长的时间窗，
  // 试采和正式采集都读这两个值，两边永远一致。
  const ownStars = domain && domain.minStars;
  if (Number.isFinite(Number(ownStars)) && Number(ownStars) >= 0) minStars = Number(ownStars);
  const ownWindow = domain && domain.windowDays;
  if (Number.isFinite(Number(ownWindow)) && Number(ownWindow) > 0) windowDays = Number(ownWindow);
  return { minStars: minStars, windowDays: windowDays };
}

const CJK_RE = /[\u4e00-\u9fff]/;
const LATIN_RE = /[a-zA-Z]/;

/**
 * 把 GitHub 查询式还原成「人话关键词」。
 *   "topic:presentation stars:>150"                    → "presentation"
 *   "markdown slides created:>=2025-12-04 stars:>200"  → "markdown slides"
 *   "language:rust stars:>500"                         → "rust"
 *   "created:>=2026-11-04 stars:>800"                  → ""（没有任何语义，只能走词根表）
 *
 * 注意 topic: / language: 是**有语义**的限定符，它们的值本身就是好关键词，
 * 所以取值保留、只去掉前缀。原来把整个 `topic:presentation` 一起剥掉，
 * 导致「PPT · 演示」这种只配了 topic 查询的领域在试采时一个词都拿不到。
 */
export function cleanKeyword(q) {
  return String(q == null ? '' : q)
    // 有语义的限定符：只去前缀，保留值
    .replace(/\b(?:topic|language):([^\s]+)/gi, ' $1 ')
    // 纯过滤性质的限定符：整段丢弃
    .replace(/\b(?:created|pushed|stars|forks|size|license|user|org|in|repo|is|mirror|archived|good-first-issues|help-wanted-issues):[^\s]+/gi, ' ')
    .replace(/["'“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 决定这次试采用哪些英文关键词。
 *
 * 顺序（先具体后兜底）：
 *   1. 领域自己的启用关键词（剥掉 GitHub 限定符后仍有英文的）
 *   2. 中文关键词 / 领域名 / 描述 / classify 词 → 词根表展开
 *   3. 领域名本身就是英文 → 直接用它
 *
 * 返回 { keywords, fromRoots, droppedChinese, note }
 *   droppedChinese：被丢掉的中文词（前端要告诉用户「中文词在 GitHub 上搜不到」）
 */
export function resolveTrialKeywords(domain, opts) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const o = opts || {};
  const max = Math.max(1, Math.min(4, Number(o.max || TRIAL_MAX_KEYWORDS)));

  const keywords = [];
  const droppedChinese = [];
  const push = function (word, from) {
    const w = String(word == null ? '' : word).replace(/\s+/g, ' ').trim();
    if (!w || w.length > 80) return;
    if (!LATIN_RE.test(w)) {
      // 中文词在 GitHub 上命中率接近零，但记录下来供诊断 / 界面提示
      if (CJK_RE.test(w) && droppedChinese.indexOf(w) === -1) droppedChinese.push(w);
      return;
    }
    const lower = w.toLowerCase();
    if (keywords.some(function (x) { return x.q.toLowerCase() === lower; })) return;
    keywords.push({ q: w, from: from });
  };

  // 1) 领域自己的启用关键词
  for (const k of (Array.isArray(d.keywords) ? d.keywords : [])) {
    if (!k || k.enabled === false) continue;
    const cleaned = cleanKeyword(k.q);
    if (!cleaned) continue;
    if (CJK_RE.test(cleaned) && !LATIN_RE.test(cleaned)) {
      if (droppedChinese.indexOf(cleaned) === -1) droppedChinese.push(cleaned);
      continue;
    }
    push(cleaned, 'keyword');
  }

  // 2) 中文线索 → 词根表。领域一个英文词都没有时无条件走这一步（零 Key 兜底的核心）
  let fromRoots = false;
  if (!keywords.length || droppedChinese.length) {
    const clues = [d.name, d.en, d.desc]
      .concat(droppedChinese)
      .concat((d.classify && d.classify.strong) || [])
      .concat((d.classify && d.classify.weak) || [])
      .filter(Boolean)
      .join(' ');
    try {
      const r = expandChineseRoots(clues);
      for (const en of r.en) {
        const before = keywords.length;
        push(en, 'roots');
        if (keywords.length > before) fromRoots = true;
      }
    } catch { /* 词根表坏了不影响试采：下面还有领域名兜底 */ }
  }

  // 3) 领域名本身是英文（用户建了 "Geotech" 这种）
  if (!keywords.length) push(d.name, 'name');

  const note = keywords.length
    ? (fromRoots
      ? '领域里没有可用的英文关键词，已用本地词根表展开成英文'
      : '')
    : '没能生成任何英文关键词，请手动填一个英文词（如 geotech）';

  return {
    keywords: keywords.slice(0, max),
    fromRoots: fromRoots,
    droppedChinese: droppedChinese.slice(0, 8),
    note: note,
  };
}

/** 给 Promise 加一个「到点就放弃等待」的上限，超时返回 { __timeout: true } */
function withDeadline(promise, ms) {
  let timer = null;
  const timeout = new Promise(function (resolve) {
    timer = setTimeout(function () { resolve({ __timeout: true }); }, Math.max(0, ms));
  });
  const guarded = Promise.resolve(promise)
    .then(function (v) { return { value: v }; })
    .catch(function (e) { return { error: e }; });
  return Promise.race([guarded, timeout]).finally(function () {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 给一条结果解释「为什么它在这个领域里」。
 *
 * 分三档，前端据此默认勾选：
 *   strong  —— 命中领域自己的分类词（岩土、边坡…）→ 默认勾选
 *   keyword —— 只是搜索词命中（geotech 出现在仓库名/描述里）→ 默认勾选
 *   weak    —— 仅来自该词的搜索结果，没有任何词面证据 → 默认也勾选，
 *              但界面标黄提示「没有直接命中领域词表，建议勾掉」，
 *              让用户按自己的判断决定，而不是替他决定。
 */
function explain(item, domain) {
  const text = [item.title, item.description, (item.topics || []).join(' ')].filter(Boolean).join(' ');
  let cls = null;
  try {
    cls = classifyByDomains({
      title: item.title,
      description: item.description,
      summary: item.description,
      topics: item.topics || [],
      language: item.language || '',
      kind: item.kind === 'article' ? 'article' : 'repo',
      module: '',
    });
  } catch { cls = null; }

  const kw = item.matchedKeyword || '';
  const kwHit = kw && text.toLowerCase().indexOf(String(kw).toLowerCase()) !== -1;

  if (cls && cls.domain === domain.id && cls.confident) {
    const words = String(cls.reason || '').replace(/^[a-z-]+:/i, '').split(',').filter(Boolean);
    return {
      level: 'strong',
      relevant: true,
      why: words.length
        ? '命中「' + (domain.name || '本领域') + '」的分类词：' + words.slice(0, 3).join('、')
        : '分类规则判定属于「' + (domain.name || '本领域') + '」',
    };
  }
  if (kwHit) {
    return {
      level: 'keyword',
      relevant: true,
      why: '仓库名或描述里出现了搜索词「' + kw + '」',
    };
  }
  return {
    level: 'weak',
    relevant: false,
    why: kw
      ? '来自搜索词「' + kw + '」的结果，但没有直接命中领域词表，建议勾掉'
      : '没有词面证据，建议勾掉',
  };
}

/**
 * 执行一次试采（只跑 GitHub）。
 *
 * 兼容两种调用方式（server.js 里两种都出现过，统一在这里吸收，避免改路由）：
 *   trialCollect('ppt', { limit: 2 })                        ← 领域 id
 *   trialCollect({ domain: {...}, timeoutMs: 30000 })        ← 领域草稿对象（向导里还没保存）
 *
 * @param {string|object} domainOrOpts 领域 id，或完整的 opts 对象
 * @param {object} maybeOpts           { limit / timeoutMs }
 * @returns {{domain, keywords, items, timedOut, elapsedMs, errors, ...}}
 */
export async function trialCollect(domainOrOpts, maybeOpts) {
  const o = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  let domain = null;
  let passOpts = o;

  if (typeof domainOrOpts === 'string') {
    // 传的是领域 id：从配置里读出来。读不到时返回结构完整的错误结果，不抛异常
    const id = domainOrOpts.trim();
    const found = getDomain(id);
    if (!found) {
      return {
        domain: id, name: '', keywords: [], keywordSources: [],
        fromRoots: false, droppedChinese: [], note: '',
        sources: ['github'], items: [], relevantCount: 0, excludedCount: 0,
        timedOut: false, elapsedMs: 0, errors: ['领域不存在：' + id],
      };
    }
    domain = found;
  } else if (domainOrOpts && typeof domainOrOpts === 'object') {
    passOpts = domainOrOpts;
    domain = passOpts.domain && typeof passOpts.domain === 'object' ? passOpts.domain : null;
  }

  const o2 = passOpts || {};
  domain = domain || {};

  const started = Date.now();
  const timeoutMs = Math.max(3000, Math.min(60000, Number(o2.timeoutMs || TRIAL_TIMEOUT_MS)));
  const deadline = started + timeoutMs;
  const maxKeywords = Math.max(1, Math.min(4, Number(o2.limit || o2.max || TRIAL_MAX_KEYWORDS)));

  const kwInfo = resolveTrialKeywords(domain, { max: maxKeywords });
  const errors = [];
  const items = [];
  const seen = new Set();
  // 是否真的因为超时而提前收工：只有「还没跑完所有关键词」才算超时
  let timedOut = false;

  const addItem = function (it) {
    const key = String(it.url || it.title || '').toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    items.push(it);
    return true;
  };

  /* ---------- GitHub：每个关键词一次查询，复用 discover.js 的退避与间隔 ---------- */
  // 门槛与正式采集一致（C3）：用户看到什么，第二天就得到什么。
  const th = trialThresholds(domain);
  for (let i = 0; i < kwInfo.keywords.length; i++) {
    const kw = kwInfo.keywords[i];
    // 留 800ms 余量，避免「刚好卡在超时边界」导致请求发出去了但结果被丢掉
    if (Date.now() > deadline - 800) {
      timedOut = true;
      break;
    }
    const r = await withDeadline(
      discoverByKeywords([kw.q], {
        days: th.windowDays,
        minStars: th.minStars,
        perPage: 15,
        maxQueries: 1,
        sort: 'stars',
      }),
      deadline - Date.now()
    );
    if (r.__timeout) {
      timedOut = true;
      break;
    }
    if (r.error) {
      errors.push('GitHub「' + kw.q + '」：' + (r.error && r.error.message ? r.error.message : String(r.error)));
      continue;
    }
    const got = (r.value && r.value.items) || [];
    for (const e of ((r.value && r.value.errors) || [])) errors.push('GitHub：' + e);
    for (const g of got) {
      addItem({
        // 保留 discover.js 归一化后的**完整**仓库字段。
        // 原来这里只挑了几个字段、并把 fullName 塞进 title，
        // 导致试采结果无法还原成正式采集的条目（缺 createdAt → 年龄算不出来 →
        // 时效准入直接判 abandoned → 「试采 12 条、正式采集 0 条」）。
        // 注意 discover.js 用的是 name（不是 title），也没有 repo/issues/updatedAt。
        title: g.name || g.fullName || '',
        name: g.name || '',
        fullName: g.fullName || '',
        repo: g.fullName || '',
        url: g.url,
        description: g.description || '',
        stars: g.stars || 0,
        forks: g.forks || 0,
        issues: g.issues || 0,
        language: g.language || '',
        topics: g.topics || [],
        license: g.license || '',
        homepage: g.homepage || '',
        pushedAt: g.pushedAt || '',
        createdAt: g.createdAt || '',
        updatedAt: g.updatedAt || '',
        ownerAvatar: g.ownerAvatar || '',
        kind: 'repo',
        source: 'GitHub',
        query: g.query || buildQuery(kw.q, { days: th.windowDays, minStars: th.minStars }),
        matchedKeyword: g.matchedKeyword || kw.q,
      });
    }
  }

  /* ---------- 领域级 exclude：命中即剔除，并如实汇报剔了几条 ---------- */
  const excludeWords = (Array.isArray(domain.exclude) ? domain.exclude : [])
    .map(function (w) { return String(w || '').trim().toLowerCase(); })
    .filter(Boolean);
  let excluded = 0;
  let kept = items;
  if (excludeWords.length) {
    kept = [];
    for (const it of items) {
      const text = [it.title, it.description].filter(Boolean).join(' ').toLowerCase();
      if (excludeWords.some(function (w) { return text.indexOf(w) !== -1; })) { excluded++; continue; }
      kept.push(it);
    }
  }

  /* ---------- 解释「为什么在这个领域」+ 相关度 ---------- */
  const out = kept.map(function (it) {
    const ex = explain(it, domain);
    return Object.assign({}, it, {
      why: ex.why,
      whyLevel: ex.level,
      relevant: ex.relevant,
    });
  });

  // 强相关排前面，同档按星数
  const rank = { strong: 0, keyword: 1, weak: 2 };
  out.sort(function (a, b) {
    const ra = rank[a.whyLevel] == null ? 3 : rank[a.whyLevel];
    const rb = rank[b.whyLevel] == null ? 3 : rank[b.whyLevel];
    if (ra !== rb) return ra - rb;
    return (b.stars || 0) - (a.stars || 0);
  });

  const relevantCount = out.filter(function (x) { return x.relevant; }).length;

  /**
   * 试采结果为空时，必须给出**明确解释**，而不是让用户对着空列表发呆（C3 要求）。
   * 门槛抬到与正式采集一致后，小众领域返回 0 条是正常的——要讲清楚是哪个门槛卡住了。
   */
  let emptyReason = '';
  if (!out.length) {
    if (!kwInfo.keywords.length) {
      emptyReason = kwInfo.note || '没能生成任何英文关键词，请手动填一个（如 geotech）。';
    } else if (errors.length) {
      emptyReason = '搜索出错了：' + errors[0];
    } else {
      emptyReason = '这个领域在 ★≥' + th.minStars + ' 的项目里暂时没有内容'
        + '（试采用的是和正式采集一样的门槛，所以这不是白跑）。'
        + '可以换个更常见的英文词，或在「高级设置」里调低星数门槛。';
    }
  }

  return {
    domain: domain.id || '',
    name: domain.name || '',
    keywords: kwInfo.keywords.map(function (k) { return k.q; }),
    keywordSources: kwInfo.keywords.map(function (k) { return { q: k.q, from: k.from }; }),
    fromRoots: kwInfo.fromRoots,
    droppedChinese: kwInfo.droppedChinese,
    note: kwInfo.note,
    // 试采与正式采集一致的门槛，前端要展示出来，让用户知道「看到的就是能得到的」
    thresholds: { minStars: th.minStars, windowDays: th.windowDays },
    sources: ['github'],
    items: out,
    relevantCount: relevantCount,
    excludedCount: excluded,
    emptyReason: emptyReason,
    timedOut: timedOut,
    elapsedMs: Date.now() - started,
    errors: errors,
  };
}

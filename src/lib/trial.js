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
//   - curate.js 的 isJunkRepo + domains.js 的 freshnessGate（与正式采集同一套质量门）
import { buildQuery, discoverByKeywords } from './discover.js';
import { expandChineseRoots } from './domain-roots.js';
import { classifyByDomains, getDomain, getFreshness, freshnessGate, FRESHNESS_MODES, selectForDomain } from './domains.js';
import { repoAgeDays, starVelocity, repoHeat } from './github.js';
import { isJunkRepo } from './curate.js';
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
  //
  // 注意必须用 `!= null` 判断，不能用 Number.isFinite(Number(x))：
  // Number(null) === 0，会把「没有领域级门槛」误判成「领域级门槛 = 0」，
  // 进而让 minStars 变成 0，再被 buildQuery 的 (o.minStars || 50) 吞成 50 ——
  // 内置领域试采就变成 ★≥50，而正式采集是 ★≥120，两边又不一致了。
  const ownStars = domain && domain.minStars;
  if (ownStars != null && ownStars !== '' && Number.isFinite(Number(ownStars)) && Number(ownStars) >= 0) {
    minStars = Number(ownStars);
  }
  const ownWindow = domain && domain.windowDays;
  if (ownWindow != null && ownWindow !== '' && Number.isFinite(Number(ownWindow)) && Number(ownWindow) > 0) {
    windowDays = Number(ownWindow);
  }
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

  /* ---------- 与正式采集同口径的质量门（C3 真正的解法） ---------- */
  // 上一轮试采只按星数搜，不跑 isJunkRepo / freshnessGate，而正式采集两样都跑。
  // 结果：试采里用户勾选的条目，第二天全被 freshnessGate 挡掉——
  // 「试采 12 条 → 正式 6 条，留存率 50%」正是这个不一致的产物，不是修好的证据。
  //
  // 现在试采用与 curate.js 完全相同的两道门、同一个 freshnessOf(module)：
  //   isJunkRepo（质量底线，所有模式都跑）
  //   freshnessGate（时效准入，按该领域的 freshness 策略）
  // 这样「试采看到什么」= 「正式采集得到什么」，留存率应该接近 100%。
  let junkDropped = 0;
  let freshnessDropped = 0;
  const qualityKept = [];
  /**
   * 时效策略的取值（P0-1 Bug A）：
   * 草稿（向导里还没保存的领域）没有 id，`getFreshness('')` 对未知领域返回
   * 'strict'，会把用户在草稿里选的 relaxed/off 完全无视 ——
   * 结果是「新建领域点立即试采永远 0 条」。
   * 所以：有 id 就查配置（已保存领域以配置为准），没 id 就用草稿自己带的值。
   */
  let freshnessMode;
  if (domain.id) {
    try { freshnessMode = getFreshness(domain.id) || domain.freshness || 'relaxed'; } catch { freshnessMode = domain.freshness || 'relaxed'; }
  } else {
    freshnessMode = domain.freshness || 'relaxed';
  }
  if (!FRESHNESS_MODES.includes(freshnessMode)) freshnessMode = 'relaxed';
  for (const it of kept) {
    if (isJunkRepo(it)) { junkDropped++; continue; }
    const age = repoAgeDays(it);
    const vel = starVelocity(it);
    const gate = freshnessGate(age, vel, freshnessMode, it);
    if (!gate.pass) { freshnessDropped++; continue; }
    qualityKept.push(it);
  }
  kept = qualityKept;

  /**
   * 归属过滤（C3 收尾之一）：正式采集会先跑 classifyByDomains 决定归属，
   * 只有 module === 本领域 的条目才可能被选进这个领域。
   * 试采如果不跑这一步，用户会看到「搜到 8 条」但其中 1 条其实归到了别的领域，
   * 第二天不会出现在这里。
   */
  /**
   * 归属过滤（C3 收尾之一）：正式采集会先跑 classifyByDomains 决定归属，
   * 只有 module === 本领域 的条目才可能被选进这个领域。
   * 试采如果不跑这一步，用户会看到「搜到 8 条」但其中几条其实归到了别的领域。
   *
   * 但**草稿（id === ''）必须跳过这一步**（P0-1 Bug B）：
   * 草稿还没有 id，classifyByDomains 返回的是 'ai'/'tech' 这种真实 id，
   * 永远 !== ''，于是每一条都会被判定为「归到别的领域」而丢弃 ——
   * 这是「新建领域点立即试采永远 0 条」的第二个原因。
   * 草稿阶段谈不上「归到别的领域」，它就是用户想看的候选。
   */
  let otherDomainDropped = 0;
  if (domain.id) {
    const owned = [];
    for (const it of kept) {
      let cls = null;
      try { cls = classifyByDomains({ ...it, kind: 'repo' }); } catch { cls = null; }
      // 分类失败时保守放行（不因为分类器异常就吞掉用户的内容）
      if (cls && cls.domain && cls.domain !== domain.id) { otherDomainDropped++; continue; }
      if (cls && cls.dropped) { otherDomainDropped++; continue; }
      owned.push(it);
    }
    kept = owned;
  }

  /**
   * 选序：直接调用 domains.js 的 selectForDomain —— 与正式采集**同一份实现**。
   *
   * 上一轮的教训（P1-1）：试采自己按 quota.repo 封顶（8 条），而 buildEdition
   * 第一轮的封顶是 moduleCap = article + repo（14 条），两边不同。
   * 候选恰好 6 条时两边都撞到 6，于是「6 → 6 = 100%」看起来完美，
   * 其实是语料构造出来的巧合：候选 20 条时试采报 8、正式 14。
   *
   * 现在物理上共用同一个函数，不可能再分叉。
   */
  const quotaDroppedResult = selectForDomain(
    kept.map(function (it) { return Object.assign({}, it, { heat: repoHeat(it), kind: it.kind || 'repo' }); }),
    { article: domain.quota && domain.quota.article, repo: domain.quota && domain.quota.repo }
  );
  const quotaDropped = quotaDroppedResult.dropped;
  kept = quotaDroppedResult.picked;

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
   * 试采结果为空时，必须给出**明确解释**（C3 要求），且**归因必须是真的**。
   *
   * 上一轮的错误：0 条时一律说「去调低星数门槛」，而实际可能是被归属过滤
   * 或配额吃掉的 —— 用户照着提示调星数，还是 0 条。这是主动误导。
   *
   * 现在的原则：
   *   1. 按「挡掉最多条数」的那道门来归因（counts 排序，取最大）
   *   2. 说不出原因时，如实说「搜到了 N 条但都没留下」，不猜
   */
  const dropStats = [
    { n: freshnessDropped, text: '不满足时效要求（太久没更新且星数/星速不够）',
      hint: '可以在「高级设置」里把时效策略调成「宽松」或「最宽」，或者换更活跃的关键词。' },
    { n: otherDomainDropped, text: '归属到了其它领域',
      hint: '这些内容被判定更属于别的领域。可以把它们的特征词加进本领域的分类词，或者换更精准的关键词。' },
    { n: junkDropped, text: '是无效项目（缺描述或缺语言）',
      hint: '换一个更具体的关键词试试。' },
    { n: quotaDropped, text: '因为超出本领域配额被截掉',
      hint: '可以在「高级设置」里调大本领域的仓库配额。' },
    { n: excluded, text: '命中了本领域的排除词',
      hint: '去「排除词」里检查一下有没有误加的。' },
  ].filter(function (x) { return x.n > 0; })
    .sort(function (a, b) { return b.n - a.n; });

  const totalDropped = freshnessDropped + otherDomainDropped + junkDropped + quotaDropped + excluded;

  let emptyReason = '';
  if (!out.length) {
    if (!kwInfo.keywords.length) {
      emptyReason = kwInfo.note || '没能生成任何英文关键词，请手动填一个（如 geotech）。';
    } else if (errors.length) {
      emptyReason = '搜索出错了：' + errors[0];
    } else if (dropStats.length) {
      // 有明确的挡路者：说清楚是哪一道门、挡了多少条
      const top = dropStats[0];
      emptyReason = '搜到了 ' + totalDropped + ' 个项目，但都留不下来：'
        + top.n + ' 条' + top.text
        + (dropStats.length > 1 ? '（另有 ' + dropStats.slice(1).map(function (x) { return x.n + ' 条' + x.text; }).join('、') + '）' : '')
        + '。' + top.hint;
    } else {
      // 归因不明：不要猜一个原因告诉用户
      emptyReason = '这个领域在 ★≥' + th.minStars + '、' + th.windowDays + ' 天内的项目里没有搜到内容。'
        + '可以换个更常见的英文词，或在「高级设置」里调低星数门槛 / 放宽时间窗。';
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
    thresholds: { minStars: th.minStars, windowDays: th.windowDays, freshness: freshnessMode },
    sources: ['github'],
    items: out,
    relevantCount: relevantCount,
    // 每个漏斗环节挡掉多少条，全部返回（前端可展示、emptyReason 也据此归因）
    excludedCount: excluded,
    junkDropped: junkDropped,
    freshnessDropped: freshnessDropped,
    otherDomainDropped: otherDomainDropped,
    quotaDropped: quotaDropped,
    emptyReason: emptyReason,
    timedOut: timedOut,
    elapsedMs: Date.now() - started,
    errors: errors,
  };
}

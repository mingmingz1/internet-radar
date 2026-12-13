// 领域采集诊断：回答「领域建好了，为什么采不到内容」。
//
// 设计契约 4.3 要求覆盖 6 个断点，每个都要用人话说原因：
//   1. 没配 query            → no-keyword
//   2. query 太窄            → too-narrow
//   3. 中文搜不到            → chinese-only
//   4. 被 exclude 清掉       → filtered-by-exclude
//   5. 被 minScore 判掉      → below-min-score
//   6. 配额为 0              → quota-zero
//
// 数据来源（都不联网，纯本地推断，保证接口秒回）：
//   - config/domains.json         该领域的配置
//   - data/history/*.json         最近几期采集结果（该领域入选了几条）
//   - data/keyword-stats.json     每个关键词的 raw / adopted
//
// 兜底：没有任何历史数据时也能返回结构完整的结果（reason: no-history），
// 前端据此显示「还没采集过」而不是报错。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, readJSON } from './util.js';
import { expandChineseRoots } from './domain-roots.js';
import { loadKeywordStats, statsFor } from './keyword-stats.js';
// 资讯源也是采集来源（Round 4 C4）：诊断必须知道它，否则「0 关键词 + 3 资讯源」
// 会被误判成「采不到内容」。
import { loadFeeds, feedBelongsTo } from './sources.js';

const HISTORY_DIR = path.join(DATA_DIR, 'history');
const CJK_RE = /[\u4e00-\u9fff]/;
const LATIN_RE = /[a-zA-Z]/;

/** 断点代码 → 中文标题。前端直接展示，不再自己拼文案 */
const TITLES = {
  'no-keyword': '没有配置关键词',
  'all-keywords-disabled': '关键词全部被停用',
  'chinese-only': '关键词是中文',
  'too-narrow': '关键词太窄',
  'filtered-by-exclude': '被排除词过滤掉了',
  'below-min-score': '被分类阈值判掉了',
  'quota-zero': '配额设为 0',
  'disabled': '领域已禁用',
  'no-history': '还没有采集过',
  'no-result': '采集了但没有内容入选',
};

/** 该领域在最近 N 期里的入选数量（按 module 字段统计） */
function recentDomainCounts(domainId, limit) {
  const out = [];
  let files = [];
  try {
    files = fs.readdirSync(HISTORY_DIR)
      .filter(function (f) { return /^\d{4}-\d{2}-\d{2}\.json$/.test(f); })
      .sort().reverse().slice(0, Math.max(1, limit || 3));
  } catch {
    return out;
  }
  for (const f of files) {
    const ed = readJSON(path.join(HISTORY_DIR, f), null);
    if (!ed) continue;
    const items = Array.isArray(ed.items) ? ed.items : [];
    const mine = items.filter(function (it) { return it && it.module === domainId; });
    out.push({
      date: String(ed.date || f.replace('.json', '')),
      collected: mine.length,
      total: items.length,
      // 只留前 3 条的标题，用于给用户「看看到底采到了什么」的直观证据
      samples: mine.slice(0, 3).map(function (it) { return it.titleZh || it.title || ''; }),
      generatedAt: ed.generatedAt || '',
    });
  }
  return out;
}

/**
 * 关键词是否「太窄」：限定条件叠加到几乎搜不到东西。
 *
 * 注意区分两类限定符（这里踩过坑）：
 *   - `topic:` / `language:` 是**正常的检索方式**，`topic:presentation stars:>150`
 *     是很健康的查询，不能算窄。把它们算进来会误报，用户会去改本来没问题的词。
 *   - 真正会把结果清零的是：过高的星数门槛、很短的时间窗、多个限定符叠加。
 */
function narrownessOf(q) {
  const s = String(q || '').trim();
  if (!s) return { narrow: false, score: 0 };
  let score = 0;

  // 星数门槛：这是最常见的「自己把结果筛没了」的原因
  const starNum = /\bstars:\s*>=?\s*(\d+)/i.exec(s);
  const minStars = starNum ? Number(starNum[1]) : 0;
  if (minStars >= 1000) score += 3;
  else if (minStars >= 500) score += 2;
  else if (minStars >= 200) score += 1;

  // 时间窗：created:>= 越近越窄
  const created = /\bcreated:\s*>=?\s*(\d{4}-\d{2}-\d{2})/i.exec(s);
  if (created) {
    const days = (Date.now() - Date.parse(created[1])) / 86400000;
    if (Number.isFinite(days)) {
      if (days <= 30) score += 2.5;
      else if (days <= 90) score += 1.5;
      else if (days <= 180) score += 0.8;
    }
  }

  // 多个「过滤性质」的限定符叠加（topic/language 不算，它们是正常检索手段）
  const filters = (s.match(/\b(?:created|pushed|size|stars|forks|license|user|org|archived|mirror):/gi) || []);
  if (filters.length >= 3) score += 1.5;
  else if (filters.length === 2) score += 0.5;

  // 词太多（"a b c d"）通常意味着范围被收得很死
  const words = s.replace(/\b\w+:[^\s]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 4) score += 1.5;
  else if (words.length >= 3) score += 0.8;

  return { narrow: score >= 2.5, score: score, minStars: minStars, filters: filters.length, words: words.length };
}

/**
 * 生成诊断报告。
 *
 * @param {object} domain 领域对象（必须有 id）
 * @param {object} opts   { historyLimit }
 * @returns {{domain, name, lastRun, collected, status, reasons, suggestions, keywords, healthy}}
 */
export function diagnoseDomain(domain, opts) {
  const o = opts || {};
  const d = domain && typeof domain === 'object' ? domain : {};
  const id = String(d.id || '');
  const reasons = [];
  const suggestions = [];

  const add = function (code, message, extra) {
    if (reasons.some(function (r) { return r.code === code; })) return;
    reasons.push(Object.assign({ code: code, title: TITLES[code] || code, message: message }, extra || {}));
  };

  const keywords = Array.isArray(d.keywords) ? d.keywords : [];
  const enabledKeywords = keywords.filter(function (k) { return k && k.enabled !== false && String(k.q || '').trim(); });
  const stats = loadKeywordStats();
  const history = recentDomainCounts(id, o.historyLimit || 3);
  const latest = history[0] || null;
  const collected = latest ? latest.collected : 0;

  /**
   * 该领域名下的资讯源数量（Round 4 C4）。
   *
   * 为什么必须有：Round 3 之后「资讯源」也是一条采集来源，但 diagnose 只统计关键词。
   * 结果一个「0 个关键词 + 3 个资讯源、实际入选 14 条」的领域被诊断成
   * 「采不到内容 / 不会为它搜索任何内容」——Round 4 造出了「有源却说没源」的反向误导。
   * 有资讯源时不能报 bad，要降级成「只靠资讯源采集」的提示。
   */
  const feedCount = (function () {
    try {
      const all = loadFeeds().feeds;
      return all.filter(function (f) {
        return f.enabled !== false && feedBelongsTo(f, id);
      }).length;
    } catch { return 0; }
  })();

  /* ---------- 断点 1：没配 query ---------- */
  if (!keywords.length) {
    // 领域名 / 描述本身是中文时，给出可点的英文候选（零 Key 兜底的核心价值）
    let suggest = [];
    try {
      suggest = expandChineseRoots([d.name, d.desc].filter(Boolean).join(' ')).en.slice(0, 4);
    } catch { suggest = []; }
    if (feedCount > 0) {
      // 有资讯源：这不是「采不到内容」，只是没有 GitHub 关键词。
      // 用 info 级提示，且不参与 bad 判定（下面 status 用 hasInfoOnly 排除）。
      add('no-keyword-feed-only',
        '这个领域没有配置 GitHub 关键词，采集时只靠 ' + feedCount + ' 个资讯源拿文章，'
        + '不会搜索开源项目。想要项目内容，可以加几个英文关键词。', {
          level: 'info',
          feedCount: feedCount,
          suggest: suggest,
          action: 'trial',
        });
      suggestions.push('想要 GitHub 项目内容：在关键词面板加 1-2 个英文词（比如上面这些候选）。');
    } else {
      add('no-keyword', '这个领域还没有配置关键词，采集时不会为它搜索任何内容。', {
        suggest: suggest,
        action: 'trial',
      });
      if (suggest.length) {
        suggestions.push('点「立即试采」可以直接用词根表生成的英文词（' + suggest.join(' / ') + '）先看看效果。');
      } else {
        suggestions.push('在关键词面板里给这个领域加一个英文关键词，例如 geotech。');
      }
    }
  }

  /* ---------- 断点 2：关键词全部停用 ---------- */
  if (keywords.length && !enabledKeywords.length) {
    add('all-keywords-disabled', '这个领域的 ' + keywords.length + ' 个关键词全部处于停用状态。', {
      action: 'enable-keywords',
    });
    suggestions.push('在关键词面板里把至少一个关键词打开，否则这个领域不会被采集。');
  }

  /* ---------- 断点 3：中文搜不到 ---------- */
  const chineseKeywords = enabledKeywords.filter(function (k) {
    const q = String(k.q || '');
    return CJK_RE.test(q) && !LATIN_RE.test(q.replace(/\b\w+:[^\s]+/g, ''));
  });
  if (chineseKeywords.length) {
    let suggest = [];
    try {
      suggest = expandChineseRoots(chineseKeywords.map(function (k) { return k.q; }).join(' ')).en.slice(0, 4);
    } catch { suggest = []; }
    add('chinese-only', '关键词是中文（' + chineseKeywords.map(function (k) { return k.q; }).slice(0, 3).join('、')
      + '），GitHub 上几乎没有中文仓库名，直接搜命中率接近零。', {
      words: chineseKeywords.map(function (k) { return k.q; }).slice(0, 5),
      suggest: suggest,
      action: 'add-keyword',
    });
    if (suggest.length) suggestions.push('把中文词换成英文词试试：' + suggest.join(' / ') + '。');
  }

  /* ---------- 断点 4：query 太窄 ---------- */
  const narrowOnes = enabledKeywords.filter(function (k) { return narrownessOf(k.q).narrow; });
  if (narrowOnes.length) {
    add('too-narrow', '有 ' + narrowOnes.length + ' 个关键词的限定条件太多（星数门槛高或限定符叠加），'
      + '能匹配到的仓库极少。', {
      words: narrowOnes.map(function (k) { return k.q; }).slice(0, 3),
      action: 'edit-keyword',
    });
    suggestions.push('把星数门槛降到 50 以下，或去掉多余的限定符，先确认能搜到东西再加限制。');
  }

  /* ---------- 断点 5：被 exclude 清掉 ---------- */
  const excludeWords = (Array.isArray(d.exclude) ? d.exclude : []).filter(Boolean);
  if (excludeWords.length) {
    // 用最近一期的样本标题反查：有多少条其实命中了领域词、但被 exclude 干掉
    let wouldMatch = 0;
    if (latest && latest.samples.length) {
      for (const t of latest.samples) {
        const text = String(t || '').toLowerCase();
        if (excludeWords.some(function (w) { return text.indexOf(String(w).toLowerCase()) !== -1; })) wouldMatch++;
      }
    }
    // 更可靠的证据：关键词统计里 raw 有量但 adopted 为 0
    const starved = enabledKeywords.filter(function (k) {
      const s = statsFor(id, k.q, stats);
      return s.raw > 0 && s.adopted === 0;
    });
    if (starved.length || wouldMatch) {
      add('filtered-by-exclude', starved.length
        ? '有 ' + starved.length + ' 个关键词搜到了内容（合计 ' + starved.reduce(function (n, k) { return n + statsFor(id, k.q, stats).raw; }, 0)
          + ' 条），但一条都没入选——很可能是被排除词清掉了。'
        : '最近入选的内容里有 ' + wouldMatch + ' 条命中了排除词，说明排除词可能设得太宽。', {
        words: excludeWords.slice(0, 5),
        action: 'edit-exclude',
      });
      suggestions.push('到「高级设置」里检查排除词：' + excludeWords.slice(0, 5).join('、') + '，看是不是误伤了这个领域的正常内容。');
    }
  }

  /* ---------- 断点 6：被 minScore 判掉 ---------- */
  const minScore = Number.isFinite(Number(d.minScore)) ? Number(d.minScore) : null;
  const strongWords = (d.classify && d.classify.strong) || [];
  const weakWords = (d.classify && d.classify.weak) || [];
  const classifyWords = strongWords.concat(weakWords);

  /**
   * D2：原来只在 minScore > 3 时才报这个断点，但最常见的失败恰恰是
   * 「只有 1 个 weak 词 + 默认 minScore 1.5」：weak 命中一次只有 1.2 分，
   * 永远够不到 1.5，于是领域一条都收不进来，诊断却只报 no-keyword / no-result，
   * 完全没提「你命中了 1.2 分，低于 1.5」这个真正的原因。
   *
   * 现在按「本领域实际能拿到的最低分」来判断：
   *   只有 weak 词 → 单个 weak 命中 = 1.2 分；若 minScore > 1.2 就永远不可能命中
   *   有 strong 词   → 单个 strong 命中 = 3 分；若 minScore > 3 才需要报
   */
  const onlyWeak = !strongWords.length && weakWords.length > 0;
  const lowestHitScore = onlyWeak ? 1.2 : (strongWords.length ? 3 : 0);
  const unreachable = minScore != null && lowestHitScore > 0 && minScore > lowestHitScore;

  if (unreachable) {
    add('below-min-score', onlyWeak
      ? '这个领域只配了「弱词」（' + weakWords.slice(0, 3).join('、') + '），'
        + '而弱词命中一次只有 1.2 分；分类阈值 minScore 却是 ' + minScore
        + '，所以即使命中也不可能达标，采回来的内容会被全部判掉。'
      : '分类阈值 minScore 设为 ' + minScore
        + '，命中一个分类词只有 3 分，所以至少要命中两个词才算「属于本领域」，绝大多数内容会被判掉。', {
      minScore: minScore,
      lowestHitScore: lowestHitScore,
      onlyWeak: onlyWeak,
      action: 'lower-min-score',
    });
    suggestions.push(onlyWeak
      ? '两种改法任选：把 minScore 降到 1.2 或更低，或者把几个弱词移到「分类强词」里（强词一次 3 分）。'
      : '把 minScore 降到 ' + lowestHitScore + ' 或更低（0 表示命中即算），再重新采集看看。');
  } else if (!classifyWords.length && enabledKeywords.length) {
    // 没有分类词：采回来的内容无法被判定归属，会落到「未分类」/热点
    add('below-min-score', '这个领域没有配置分类词（classify.strong），采回来的内容无法被判定为属于它，'
      + '会落到「未分类」或其它领域。', {
      action: 'add-classify',
    });
    suggestions.push('在「高级设置」里加几个分类词（例如 岩土、边坡、geotech），采集结果才能归到这个领域。');
  }

  /* ---------- 断点 7：配额为 0 ---------- */
  const quota = d.quota && typeof d.quota === 'object' ? d.quota : {};
  const quotaTotal = (Number(quota.article) || 0) + (Number(quota.repo) || 0);
  if (quotaTotal === 0) {
    add('quota-zero', '内容配额设为 0（文章 ' + (Number(quota.article) || 0)
      + ' 条 / 项目 ' + (Number(quota.repo) || 0) + ' 条），即使搜到了内容也不会收录任何一条。', {
      action: 'edit-quota',
    });
    suggestions.push('在「高级设置」里把配额调到至少 1 条。');
  }

  /* ---------- 领域被禁用 ---------- */
  if (d.enabled === false) {
    add('disabled', '这个领域当前是禁用状态，采集时会跳过它。', { action: 'enable-domain' });
    suggestions.push('在领域卡片上点「启用」。');
  }

  /* ---------- 兜底：配置看着没问题但确实没内容 ---------- */
  if (!history.length) {
    // E1：「还没采集过」是全新安装的正常状态，不是「采不到内容」。
    //
    // 原来这条没有 level，于是 problems.length > 0 → collected===0 → status='bad'，
    // 卡片显示「采不到内容」。而「刚建好领域、刚勾完源、还没点采集」恰恰是
    // 新用户看到的第一个状态——第一次打开就看到红色警告，会以为功能坏了。
    //
    // 有资讯源时明确标成 info：用户已经有可用的采集来源，只是还没跑过。
    // 没资讯源时保持原样（确实什么都没配，提示去采集是合理的）。
    add('no-history', feedCount > 0
      ? '这个领域还没采集过，所以暂时没有数据。它已经配了 ' + feedCount + ' 个资讯源，跑一次就能看到内容。'
      : '还没有采集过这个领域，所以暂时没有数据。', {
      action: 'collect',
      ...(feedCount > 0 ? { level: 'info', feedCount: feedCount } : {}),
    });
    suggestions.push('点右上角「本地化采集」跑一次，大约需要几分钟。');
  } else if (collected === 0 && !reasons.length) {
    add('no-result', '上次采集这个领域没有内容入选，但配置看起来没有问题——可能只是这段时间没有新的相关内容。', {
      action: 'collect',
    });
    suggestions.push('再采集一次，或者把关键词放宽一点（降低星数门槛）。');
  }

  /**
   * 状态判定（C4）。
   * level:'info' 的提示（「没有关键词，只靠 N 个资讯源采集」）不算问题——
   * 它只是说明采集来源有限，不代表采不到内容。原来的 `reasons.length ? 'bad'`
   * 会把这种正常情况判成「采不到内容」，而实际入选了 14 条。
   */
  const problems = reasons.filter(function (r) { return r.level !== 'info'; });
  const status = collected > 0
    ? (problems.length ? 'warn' : 'ok')
    : (problems.length ? 'bad' : 'idle');

  return {
    domain: id,
    name: d.name || id,
    lastRun: latest ? (latest.generatedAt || latest.date) : '',
    lastDate: latest ? latest.date : '',
    collected: collected,
    // 最近几期的入选数，前端可以画个小趋势
    history: history,
    status: status,
    // 该领域名下的资讯源数量：前端和关键词数并列显示，说明「采集来源有哪些」
    feedCount: feedCount,
    healthy: problems.length === 0,
    reasons: reasons,
    suggestions: suggestions.slice(0, 5),
    // 关键词层面的明细：前端不用再算一遍
    keywords: keywords.map(function (k) {
      const s = statsFor(id, k.q, stats);
      return {
        q: k.q,
        enabled: k.enabled !== false,
        runs: s.runs,
        raw: s.raw,
        adopted: s.adopted,
        adoptRate: s.adoptRate,
        verdict: s.verdict,
        lastHitAt: s.lastHitAt,
      };
    }),
    quotaTotal: quotaTotal,
    excludeCount: excludeWords.length,
    checkedAt: new Date().toISOString(),
  };
}

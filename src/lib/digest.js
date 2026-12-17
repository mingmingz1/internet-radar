// 每日简报（Digest）：把当期 100+ 条压缩成一页可读的日报
//
// 设计契约 第三节 + 原则 1（AI 强化 + 本地兜底，双机制必须始终有效）。
//
// 两条路径，都必须完整可用：
//   AI 路径    —— 复用 ai.js 的 chat()，生成导语 + 每领域 top 3-5 + why
//   模板路径   —— 纯规则拼装：lead 由统计与信号生成，why 由 importanceSignals 拼装，
//                 每领域 top N 复用 repoHeat / articleHeat 的排序（条目上已有的 score）
//
// 关键约束：
//   1. generatedBy 必须如实标注 'ai' 或 'template'，绝不混淆
//   2. AI 调用全部包在 try/catch 里，catch 分支必须有兜底产物
//   3. 无 Key 时不是「返回空」，而是给出一份结构完整、内容可读的模板日报
//   4. 生成日报失败绝不影响采集主流程（run.js 里调用处已 try/catch）
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir, hasCJK, readJSON, today, truncate, writeJSON } from './util.js';
import { chat, isAiReady, loadAiConfig, aiReadyReason } from './ai.js';
import { loadDomains } from './domains.js';

export const DIGEST_DIR = path.join(DATA_DIR, 'digest');
export const DIGEST_VERSION = 1;
/** 每个领域最多几条（契约：top 3-5） */
export const DEFAULT_TOP_N = 5;
/** 喂给模型的条目上限：太多会撞 maxTokens，输出被截断成非法 JSON */
export const DEFAULT_AI_ITEMS = 60;
/** AI 单次调用超时：日报不该拖住采集流程 */
export const AI_TIMEOUT_MS = 60000;

export function digestPath(date) {
  const d = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('日期格式应为 YYYY-MM-DD');
  return path.join(DIGEST_DIR, d + '.json');
}

export function digestMarkdownPath(date) {
  const d = String(date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('日期格式应为 YYYY-MM-DD');
  return path.join(DIGEST_DIR, d + '.md');
}

/* ------------------------------------------------------------------ */
/* 读写                                                                */
/* ------------------------------------------------------------------ */

function toItems(input, max) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const title = truncate(it.title || '', 160);
    const url = String(it.url || '').slice(0, 2000);
    const why = truncate(it.why || '', 220);
    if (!title) continue;
    out.push({
      title: title,
      url: url,
      why: why,
      // 附加字段（契约字段之外的增强，前端可用可不用）
      id: String(it.id || '').slice(0, 40),
      kind: it.kind === 'repo' ? 'repo' : 'article',
      source: String(it.source || '').slice(0, 60),
      stars: Number.isFinite(Number(it.stars)) ? Number(it.stars) : 0,
      points: Number.isFinite(Number(it.points)) ? Number(it.points) : 0,
      signals: Array.isArray(it.signals) ? it.signals.slice(0, 4).map(String) : [],
      level: ['top', 'high', 'normal'].indexOf(it.level) !== -1 ? it.level : 'normal',
    });
    if (out.length >= (max || 1000)) break;
  }
  return out;
}

/** 整理一份日报；结构非法返回 null（调用方决定 404 还是重新生成） */
export function sanitizeDigest(input) {
  if (!input || typeof input !== 'object') return null;
  const date = String(input.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const sections = [];
  for (const s of Array.isArray(input.sections) ? input.sections : []) {
    if (!s || typeof s !== 'object') continue;
    const items = toItems(s.items, 12);
    if (!items.length) continue;
    sections.push({
      domain: String(s.domain || '').slice(0, 40),
      title: String(s.title || s.domain || '未命名领域').slice(0, 40),
      count: Number.isFinite(Number(s.count)) ? Math.max(0, Math.round(Number(s.count))) : items.length,
      items: items,
    });
    if (sections.length >= 30) break;
  }
  const stats = input.stats && typeof input.stats === 'object' ? input.stats : {};
  return {
    version: DIGEST_VERSION,
    date: date,
    generatedAt: String(input.generatedAt || new Date().toISOString()).slice(0, 40),
    // 如实标注：只有 'ai' 和 'template' 两个合法值，未知一律按 template 处理
    generatedBy: input.generatedBy === 'ai' ? 'ai' : 'template',
    lead: truncate(input.lead || '', 600),
    sections: sections,
    stats: {
      total: Math.max(0, Math.round(Number(stats.total) || 0)),
      repos: Math.max(0, Math.round(Number(stats.repos) || 0)),
      articles: Math.max(0, Math.round(Number(stats.articles) || 0)),
    },
    meta: input.meta && typeof input.meta === 'object' ? {
      model: String(input.meta.model || '').slice(0, 60),
      note: String(input.meta.note || '').slice(0, 300),
      aiError: String(input.meta.aiError || '').slice(0, 300),
      topN: Number(input.meta.topN) || DEFAULT_TOP_N,
    } : { model: '', note: '', aiError: '', topN: DEFAULT_TOP_N },
  };
}

/** 读某天的日报；没有 / 损坏都返回 null（永不抛异常） */
export function loadDigest(date) {
  try {
    return sanitizeDigest(readJSON(digestPath(date), null));
  } catch {
    return null;
  }
}

/** 列出已生成的日报日期（倒序） */
export function listDigestDates() {
  try {
    if (!fs.existsSync(DIGEST_DIR)) return [];
    return fs.readdirSync(DIGEST_DIR)
      .filter(function (f) { return /^\d{4}-\d{2}-\d{2}\.json$/.test(f); })
      .map(function (f) { return f.replace('.json', ''); })
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

export function saveDigest(digest) {
  const next = sanitizeDigest(digest);
  if (!next) throw new Error('日报结构不合法');
  ensureDir(DIGEST_DIR);
  writeJSON(digestPath(next.date), next);
  // Markdown 是契约要求的第二种产出，写失败不影响 JSON
  try {
    fs.writeFileSync(digestMarkdownPath(next.date), digestToMarkdown(next), 'utf8');
  } catch { /* 写不了 md 就算了，JSON 已经在 */ }
  return next;
}

/* ------------------------------------------------------------------ */
/* 模板路径（零 Key 兜底）                                              */
/* ------------------------------------------------------------------ */

function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 1000).toFixed(1) + 'k';
  return String(v);
}

/**
 * 取一段摘要的「首句」：到第一个句号为止。
 *
 * 为什么不直接 truncate：截断会把句子从中间切断（「来自 IT之家，IT之家 12 月 13 日消息，
 * 漫步者旗下…」），读起来像坏了。取完整首句至少是通顺的。
 */
/**
 * 剥掉中文资讯稿开头那些「什么也没说」的套话（Round 6，契约 3.1）。
 *
 * 真实样本（IT之家）：
 *   「IT之家 12 月 13 日消息，漫步者旗下 HECATE G2 MAX…」
 *     ↑ 这 15 个字占掉了 why 的前半段，信息量为零
 *   「据《EVE Online》官网于 12 月 11 日发布的安全公告，…」
 *     ↑ 「据…公告，」这种引导语同样可以去掉
 *
 * 注意只剥**开头**，不碰正文中间的同形文本——否则会把「该公司 12 月 13 日
 * 宣布…」这类真实信息也切掉。
 */
function stripBoilerplate(text) {
  let s = String(text || '').trim();
  const patterns = [
    // 「IT之家 12 月 13 日消息，」/「快科技 12 月 13 日消息，」——来源名 + 日期 + 消息
    /^[^\s，。]{1,12}\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*消息[，,]\s*/,
    // 「12 月 13 日消息，」——没有来源名的纯日期套话
    /^\d{1,2}\s*月\s*\d{1,2}\s*日\s*消息[，,]\s*/,
    // 「2026 年 12 月 13 日消息，」
    /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*消息[，,]\s*/,
    // 「原标题：」「摘要：」「导语：」
    /^(?:原标题|摘要|导语|编者按)\s*[：:]\s*/,
    // 「据…报道，」「据…消息，」——引导语后跟逗号
    /^据[^，。]{2,30}?(?:报道|消息|公告|通报|介绍)[，,]\s*/,
  ];
  for (const re of patterns) {
    const next = s.replace(re, '');
    if (next !== s && next.trim()) s = next.trim();
  }
  return s;
}

function firstSentence(text, max) {
  let s = String(text || '')
    // 摘要里混进 HTML 实体转义的 URL（https:&#x2F;&#x2F;...）时，整段都是噪声，直接丢弃
    .replace(/https?:(?:&#x2F;|&#47;|\/){2}\S*/gi, '')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    // 上游 summaryZh 被截断时会留下「…，News 热议（197 分）」这种半个词，补回完整名称
    .replace(/(^|[，、,（(\s])News\s*热议/g, '$1Hacker News 热议')
    .replace(/\s+/g, ' ')
    .trim();
  s = stripBoilerplate(s);
  if (!s) return '';
  const limit = max || 80;
  const cut = s.search(/[。！？!?]/);
  let one = cut > 0 && cut < limit ? s.slice(0, cut + 1) : s;
  if (one.length > limit) {
    // 契约 3.1：截断必须落在句读边界，绝不能出现「业…」这种半个词。
    // 优先在最后一个逗号/分号处断；找不到就在最后一个空格处断；
    // 都没有才硬切，且切点前至少要留下 60% 的内容，避免切得太碎。
    const slice = one.slice(0, limit);
    const punct = Math.max(
      slice.lastIndexOf('，'), slice.lastIndexOf('、'), slice.lastIndexOf('；'),
      slice.lastIndexOf(','), slice.lastIndexOf(';'), slice.lastIndexOf('：'),
    );
    if (punct >= Math.floor(limit * 0.5)) {
      one = slice.slice(0, punct).replace(/[，、,；;：:\s]+$/, '') + '…';
    } else {
      const space = slice.lastIndexOf(' ');
      if (space >= Math.floor(limit * 0.5)) {
        one = slice.slice(0, space).replace(/[，、,；;：:\s]+$/, '') + '…';
      } else {
        one = slice.slice(0, limit - 1) + '…';
      }
    }
  }

  // 截断可能把嵌套括号切成半个（上游的 summaryZh 是「…（Hacker News 热议（197 分），142 条讨论）」，
  // 外层括号还没闭合就被切掉了）。这里做配平：多出来的开括号连同它后面的内容一起丢掉。
  const stack = [];
  let safeEnd = one.length;
  for (let i = 0; i < one.length; i++) {
    const ch = one[i];
    if (ch === '（' || ch === '(') stack.push(i);
    else if (ch === '）' || ch === ')') {
      if (!stack.length) { safeEnd = Math.min(safeEnd, i); break; }
      stack.pop();
    }
  }
  if (stack.length) safeEnd = Math.min(safeEnd, stack[0]);
  if (safeEnd < one.length) {
    one = one.slice(0, safeEnd).replace(/[，、,；;：:\s]+$/, '').replace(/…$/, '');
    if (!/[。！？!?]$/.test(one)) one += '…';
  }
  return one;
}

/**
 * 由已有字段拼装一句「为什么值得看」。
 *
 * 全部来自 importanceOf 已经算好的 level / signals（「3 家同时报道」「星速爆发」）
 * 加上条目自身的真实数字，不编造任何东西。
 * 契约原话：「why：从已有字段拼装。importanceOf 已经算出 level 和 signals，直接用这些信号」
 */
export function whyOf(item) {
  const it = item || {};
  const signals = Array.isArray(it.importanceSignals) ? it.importanceSignals.filter(Boolean) : [];
  // 信号里可能已经带了 HN 分数（translate.js 会生成「Hacker News 热议（398 分）」），
  // 这种情况再拼一次「HN 398 分」就是重复。先看看信号里有没有说过分数。
  const signalsMentionPoints = signals.some(function (s) {
    return /分|points|讨论|comments/i.test(String(s));
  });
  // 信号里已经含「未提供摘要」这种无信息量的话时，不要再拿来当理由；
  // 括号不配对的信号（上游截断导致）也不要——拼进句子会变成半个括号。
  const usefulSignals = signals.filter(function (s) {
    const t = String(s);
    if (/未提供摘要|点击查看原文|该来源未提供/.test(t)) return false;
    const open = (t.match(/（/g) || []).length;
    const close = (t.match(/）/g) || []).length;
    if (open !== close) return false;
    if (/^[a-z]/.test(t)) return false;  // 英文残片（被截断的站名）
    return true;
  });
  const bits = [];
  if (usefulSignals.length) bits.push(usefulSignals.slice(0, 2).join('、'));

  if (it.kind === 'repo') {
    const stars = Number(it.stars) || 0;
    const vel = Number(it.starVelocity) || 0;
    if (stars > 0) {
      bits.push(vel >= 1
        ? '★' + fmtNum(stars) + '，日均 +' + fmtNum(vel)
        : '★' + fmtNum(stars));
    }
    if (it.language) bits.push(it.language + ' 项目');
    // 没有任何信号也没有星数时，退回描述（宁可给一句朴素说明，也不留空）
    if (bits.length < 2 && it.description) bits.push(firstSentence(it.description, 60));
  } else {
    const points = Number(it.points) || 0;
    const comments = Number(it.comments) || 0;
    const rawDesc = String(it.summaryZh || it.summary || '');
    // 上游的 summaryZh 可能是「Hacker News 热议（398 分），182 条讨论，原文未提供摘要。」
    // 这种纯模板串——它确实「提到了分数」，但拿它当理由等于什么都没说。
    // 所以先判断这段摘要有没有真实信息量，再决定要不要采信它的分数。
    //
    // 还有一种更隐蔽的情况（Round 6 实测）：summaryZh 整段是 HTML 实体转义的 URL
    //   "https:&#x2F;&#x2F;lwn.net&#x2F;Articles&#x2F;1113166&#x2F; ..."
    // firstSentence 会把 URL 剥掉，剥完只剩「News 热议（191 分），141 条讨论）」——
    // 仍然是纯模板串，但原来的 descUsable 判它「可用」，于是 why 就变成了
    // 「Hacker News 热议（191 分），141 条讨论…。」，明明有条目自己的标题却没用上。
    // 所以要用**剥完之后的实际内容**来判断，而不是用原始串。
    const descAfterStrip = firstSentence(rawDesc, 70);
    const descLooksTemplate = /^(?:Hacker\s*)?News\s*热议|^HN\s*\d+\s*分/.test(descAfterStrip)
      || /^\s*[，、）)]/.test(descAfterStrip);
    const descUsable = rawDesc.length > 0
      && !/^(Hacker News|HN)[\s\S]{0,40}?(分|条讨论)[\s\S]*?(未提供摘要|点击查看原文)/.test(rawDesc.trim())
      && !/^[^。]{0,60}未提供摘要/.test(rawDesc.trim())
      && !descLooksTemplate
      && descAfterStrip.replace(/[。，、；：\s]/g, '').length >= 8;
    const descMentionsPoints = descUsable && /\d+\s*分|\d+\s*条讨论|\d+\s*points/i.test(rawDesc);
    // 只有信号和摘要都没说过分数时，才用 HN 分数补一句
    if (points > 0 && !signalsMentionPoints && !descMentionsPoints) {
      bits.push('HN ' + fmtNum(points) + ' 分' + (comments > 0 ? '、' + fmtNum(comments) + ' 条讨论' : ''));
    }
    // 有信号/有分时，来源作为补充；否则来源放最后
    if (bits.length < 2) {
      // 无任何量化信号：给「首句摘要」+ 来源后缀。
      // 摘要里常常已经包含了来源名（「IT之家 12 月 13 日消息…」），
      // 这时不再重复追加「来自 IT之家」，否则就成了 PM 指出的那种重复句。
      const desc = descUsable ? firstSentence(rawDesc, 70) : '';
      const src = String(it.source || '').trim();
      const title = String(it.title || '').trim();
      if (desc && !/未提供摘要/.test(desc)) {
        bits.push(src && desc.indexOf(src) === -1 ? desc + '（来自 ' + src + '）' : desc);
      } else if (title) {
        // 契约 3.1：不能退化成「来自 X。」——那等于什么都没说。
        //
        // 实测：真实日报 80 条里有 30 条所有描述字段全空（OSCHINA / Product Hunt /
        // IT之家 / 掘金 的部分条目上游就没给摘要）。这种时候标题本身是唯一
        // 有信息量的东西，用它比报个来源名有用得多。
        //
        // 注意顺序：**标题优先于「X 今天有新内容」**。有信号时（比如
        // 「Hacker News 热议（191 分）」）再加一句「Hacker News 今天有新内容」
        // 只是把来源名重复了一遍，等于零信息。
        bits.push('「' + firstSentence(title, 40) + '」' + (src ? '（' + src + '）' : ''));
      } else if (src && !bits.length) {
        // 连标题都没有（极端情况）：这时才退到「该来源今天有新内容」。
        // 若 bits 里已经有信号，就不要再补来源名——信号本身已经说明了来源。
        bits.push(src + ' 今天有新内容');
      } else if (!bits.length) {
        bits.push('今天新收录的内容');
      }
    } else if (it.source && !bits.some(function (b) { return b.indexOf(it.source) !== -1; })) {
      bits.push('来自 ' + it.source);
    }
  }
  if (!bits.length) return '今天新收录的内容。';
  // 拼起来的整句末尾统一一个句号：片段自带「。」时不再叠加，
  // 但片段以「）」结尾（如「（来自 X）」）时仍需补句号。
  let body = bits.join('，');
  if (/[。！？!?]$/.test(body)) return body;
  body = body.replace(/[.．]$/, '');
  return body + '。';
}

/** 排序权重：score（= repoHeat / articleHeat × 轮换衰减）为主，重要度做小幅加成 */
function rankOf(item) {
  const base = Number(item.score) || Number(item.baseScore) || 0;
  const bonus = item.importance === 'top' ? 0.06 : (item.importance === 'high' ? 0.03 : 0);
  return base + bonus;
}

/** 按领域分组 + 每领域取 top N，返回 { domain, title, count, items }[] */
function pickByDomain(items, modulesConfig, topN) {
  const list = Array.isArray(items) ? items : [];
  const byModule = new Map();
  for (const it of list) {
    const key = String(it.module || '');
    if (!key) continue;
    if (!byModule.has(key)) byModule.set(key, []);
    byModule.get(key).push(it);
  }

  // 领域顺序以 modulesConfig.order 为准；不在 order 里的（比如 uncategorized）排在后面
  const cfg = modulesConfig && typeof modulesConfig === 'object' ? modulesConfig : {};
  const order = Array.isArray(cfg.order) ? cfg.order.slice() : [];
  for (const key of byModule.keys()) if (order.indexOf(key) === -1) order.push(key);

  const sections = [];
  for (const domain of order) {
    const bucket = byModule.get(domain);
    if (!bucket || !bucket.length) continue;
    const sorted = bucket.slice().sort(function (a, b) { return rankOf(b) - rankOf(a); });
    const top = sorted.slice(0, topN);
    const name = (cfg.modules && cfg.modules[domain] && cfg.modules[domain].name) || domain;

    /**
     * 每节最多 2 条「重点」。
     *
     * 为什么还要在渲染层兜一道（importanceOf 的阈值已经提到 900）：
     * 实测 2026-12-15 的数据里，「互联网热点」这个领域当期全是 HN 高分条目，
     * 1711 / 798 / 637 / 489 / 443 分——即便阈值 900，5 条里仍会有 1 条 top，
     * 但某些日期 HN 会同时出现多条 900+ 的帖子，那一节又会全红。
     *
     * 「重点」是一个**相对**概念：一节里 5 条全重点 = 没有重点。
     * 所以这里按排序后的位置再收一次口：只有本节前 2 名才保留 top，
     * 第 3 名及以后降为 high（仍标注「热度较高」，不丢信息）。
     */
    const TOP_PER_SECTION = 2;
    let topSeen = 0;
    const items = top.map(function (it) {
      let level = it.importance || 'normal';
      if (level === 'top') {
        topSeen++;
        if (topSeen > TOP_PER_SECTION) level = 'high';
      }
      return {
        id: it.id,
        title: it.titleZh || it.title || '',
        url: it.url || '',
        why: whyOf(it),
        kind: it.kind === 'repo' ? 'repo' : 'article',
        source: it.source || '',
        stars: Number(it.stars) || 0,
        points: Number(it.points) || 0,
        signals: Array.isArray(it.importanceSignals) ? it.importanceSignals : [],
        level: level,
      };
    });

    sections.push({
      domain: domain,
      title: name,
      count: bucket.length,
      items: items,
    });
  }
  return sections;
}

/** 找当期最值得点名的两条：星数最高的仓库 + 讨论最多的文章 */
function highlightsOf(items) {
  const list = Array.isArray(items) ? items : [];
  const repos = list.filter(function (x) { return x.kind === 'repo' && (Number(x.stars) || 0) > 0; });
  const arts = list.filter(function (x) { return x.kind !== 'repo' && (Number(x.points) || 0) > 0; });
  repos.sort(function (a, b) {
    const va = Number(a.starVelocity) || 0;
    const vb = Number(b.starVelocity) || 0;
    if (vb !== va) return vb - va;
    return (Number(b.stars) || 0) - (Number(a.stars) || 0);
  });
  arts.sort(function (a, b) { return (Number(b.points) || 0) - (Number(a.points) || 0); });
  const topRepo = repos[0] || null;
  const topArt = arts[0] || null;
  return {
    repo: topRepo ? {
      title: topRepo.titleZh || topRepo.title || '',
      stars: Number(topRepo.stars) || 0,
      velocity: Number(topRepo.starVelocity) || 0,
    } : null,
    article: topArt ? {
      title: topArt.titleZh || topArt.title || '',
      points: Number(topArt.points) || 0,
      comments: Number(topArt.comments) || 0,
    } : null,
  };
}

/**
 * 规则生成导语（2-3 句）。
 * 契约原文示例：「今日收录 108 条，其中 AI 前沿 18 条、开发工具 16 条…」
 */
export function buildLead(sections, stats, items) {
  const total = Number(stats && stats.total) || 0;
  const repos = Number(stats && stats.repos) || 0;
  const arts = Number(stats && stats.articles) || 0;
  if (!total) {
    return '今天还没有收录到内容。可以点右上角的采集按钮跑一次，或者检查一下资讯源和领域关键词。';
  }

  // 第一句：总量 + 构成
  const head = '今日收录 ' + total + ' 条（开源 ' + repos + ' 条、资讯 ' + arts + ' 条）';

  // 第二句：领域分布，按条数取前 3 个，避免导语变成一串流水账
  const named = (sections || [])
    .slice()
    .sort(function (a, b) { return (b.count || 0) - (a.count || 0); })
    .slice(0, 3)
    .filter(function (s) { return (s.count || 0) > 0; });
  let second = '';
  if (named.length) {
    second = '，其中 ' + named.map(function (s) { return s.title + ' ' + s.count + ' 条'; }).join('、') + '。';
    if ((sections || []).length > named.length) {
      second = second.replace('。', '，另有 ' + ((sections || []).length - named.length) + ' 个领域也有内容。');
    }
  } else {
    second = '。';
  }

  // 第三句：点名两条最值得看的（星速最高的仓库 / 讨论最多的文章）
  const hi = highlightsOf(items);
  const parts = [];
  if (hi.repo) {
    parts.push('开源侧最亮眼的是「' + truncate(hi.repo.title, 40) + '」'
      + '（★' + fmtNum(hi.repo.stars) + (hi.repo.velocity >= 1 ? '，日均 +' + fmtNum(hi.repo.velocity) + ' 星' : '') + '）');
  }
  if (hi.article) {
    parts.push('讨论最多的是「' + truncate(hi.article.title, 40) + '」'
      + '（' + fmtNum(hi.article.points) + ' 分'
      + (hi.article.comments > 0 ? '、' + fmtNum(hi.article.comments) + ' 条讨论' : '') + '）');
  }
  const third = parts.length ? '值得关注：' + parts.join('；') + '。' : '';

  return head + second + third;
}

/** 纯本地拼装的模板日报（零 Key 完整可用） */
export function buildTemplateDigest(input) {
  const o = input || {};
  const date = String(o.date || today());
  const items = Array.isArray(o.items) ? o.items : [];
  const topN = Math.min(10, Math.max(1, Number(o.topN) || DEFAULT_TOP_N));
  const sections = pickByDomain(items, o.modulesConfig, topN);
  const stats = {
    total: items.length,
    repos: items.filter(function (x) { return x.kind === 'repo'; }).length,
    articles: items.filter(function (x) { return x.kind !== 'repo'; }).length,
  };
  return sanitizeDigest({
    date: date,
    generatedAt: new Date().toISOString(),
    generatedBy: 'template',
    lead: buildLead(sections, stats, items),
    sections: sections,
    stats: stats,
    meta: { model: '', note: '本日报由规则生成（未配置 AI）', aiError: '', topN: topN },
  });
}

/* ------------------------------------------------------------------ */
/* AI 路径                                                             */
/* ------------------------------------------------------------------ */

/** 给模型的最小上下文：只给必要字段，控制 token 也减少幻觉空间 */
function buildAiPayload(sections, date) {
  return {
    date: date,
    domains: sections.map(function (s) {
      return {
        domain: s.domain,
        name: s.title,
        total: s.count,
        items: s.items.map(function (it, i) {
          return {
            i: i + 1,
            title: truncate(it.title, 90),
            kind: it.kind,
            source: it.source || '',
            stars: it.stars || 0,
            points: it.points || 0,
            signals: it.signals || [],
          };
        }),
      };
    }),
  };
}

function extractJson(text) {
  if (!text) return null;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch { /* 继续兜底解析 */ }
  const start = s.search(/[[{]/);
  if (start === -1) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/**
 * AI 生成导语 + 每领域 top picks + why。
 *
 * 返回 { lead, picks: Map<domain, Map<index, why>> } 或抛异常（调用方降级）。
 * 注意：这里只产出「文本增强」，条目的挑选仍以模板排序为基线——
 * 模型可以挑，但挑不出来时我们不会少一条内容。
 */
async function aiEnhance(sections, date) {
  const cfg = loadAiConfig();
  if (!isAiReady(cfg)) throw new Error(aiReadyReason(cfg));

  const sys = [
    '你是「互联网雷达」的日报编辑。雷达每天从 GitHub / Hacker News / RSS 抓取科技内容，按领域分组。',
    '你的任务：把当期内容压缩成一页可读的中文日报。',
    '规则：',
    '1. lead 是 2-3 句中文导语，说清「今天最值得知道的是什么」，不要罗列清单；',
    '2. 每个领域挑 3-5 条最值得看的，按重要程度排序，用条目给的 i 编号指代；',
    '3. 每条给一句 why，30-50 字中文，说清「为什么值得看」，不要复述标题；',
    '4. 只能用给定信息，**不要编造**星数、公司、功能、数字；',
    '5. 不要出现「本文将」「该工具」这类模板腔；专有名词（Rust、MCP、DeepSeek）保留英文；',
    '6. 每个领域最多挑 5 条，最少 3 条（该领域不足 3 条就全挑）。',
    '只输出 JSON，不要任何解释文字，格式：',
    '{"lead":"...","sections":[{"domain":"ai","picks":[{"i":1,"why":"..."}]}]}',
  ].join('\n');

  const user = JSON.stringify(buildAiPayload(sections, date));
  const r = await chat(
    [{ role: 'system', content: sys }, { role: 'user', content: user }],
    { maxTokens: 4000, timeoutMs: AI_TIMEOUT_MS }
  );
  const parsed = extractJson(r.text);
  if (!parsed || typeof parsed !== 'object') throw new Error('模型返回的不是合法 JSON');

  const picks = new Map();
  for (const s of Array.isArray(parsed.sections) ? parsed.sections : []) {
    if (!s || !s.domain) continue;
    const inner = new Map();
    for (const p of Array.isArray(s.picks) ? s.picks : []) {
      if (!p) continue;
      const idx = Number(p.i);
      const why = String(p.why || '').trim();
      // 中文界面：模型偶尔会用英文写 why，这种直接丢弃，回落到模板 why
      if (!Number.isFinite(idx) || idx < 1 || !why || !hasCJK(why)) continue;
      if (!inner.has(idx)) inner.set(idx, truncate(why, 200));
    }
    if (inner.size) picks.set(String(s.domain), inner);
  }

  const lead = String(parsed.lead || '').trim();
  return { lead: hasCJK(lead) ? truncate(lead, 600) : '', picks: picks, model: cfg.model };
}

/* ------------------------------------------------------------------ */
/* 双路径入口                                                          */
/* ------------------------------------------------------------------ */

/**
 * 生成某天的日报。
 *
 * @param {object} input
 *   date           YYYY-MM-DD
 *   items          当期条目（历史数据的 items 数组）
 *   modulesConfig  { order, modules }（deriveModulesConfig 的产物）
 *   topN           每领域条数，默认 5
 *   useAi          是否允许调用本机 AI（默认按 ai.json 判断）
 *   force          强制重新生成（默认 true；接口层可传 false 复用已有文件）
 * @returns {object} 结构完整的日报，generatedBy 如实标注
 */
export async function generateDigest(input) {
  const o = input || {};
  const date = String(o.date || today());
  const items = Array.isArray(o.items) ? o.items : [];
  const topN = Math.min(10, Math.max(1, Number(o.topN) || DEFAULT_TOP_N));

  // 基线永远先算出来：AI 只是「增强」，不是「前置依赖」
  const base = buildTemplateDigest({ date: date, items: items, modulesConfig: o.modulesConfig, topN: topN });
  if (!base) throw new Error('日报生成失败：条目结构不合法');

  const wantAi = o.useAi !== false;
  const cfg = loadAiConfig();
  const aiAvailable = wantAi && isAiReady(cfg);
  if (!aiAvailable) {
    const reason = !wantAi ? '已关闭 AI 增强' : aiReadyReason(cfg);
    // 原因本身可能已经带括号（如「未启用（设置里打开…）」），
    // 所以用「·」分隔而不是再套一层括号，避免出现「（（…）」这种叠括号
    return sanitizeDigest({
      ...base,
      generatedBy: 'template',
      meta: { model: '', note: '本日报由规则生成 · ' + reason, aiError: '', topN: topN },
    });
  }

  // ---- AI 路径：任何异常都回落到 base，绝不让日报变成空 ----
  try {
    const ai = await aiEnhance(base.sections, date);
    let applied = 0;

    const sections = base.sections.map(function (sec) {
      const inner = ai.picks.get(sec.domain);
      let picked = sec.items;
      if (inner && inner.size) {
        // 模型挑的条目按它的顺序排在前面，剩下的模板条目补在后面
        const chosen = [];
        const chosenIdx = new Set();
        for (const idx of inner.keys()) {
          const it = sec.items[idx - 1];
          if (!it || chosenIdx.has(idx)) continue;
          chosenIdx.add(idx);
          chosen.push({ ...it, why: inner.get(idx) });
        }
        const rest = sec.items.filter(function (_, i) { return !chosenIdx.has(i + 1); });
        picked = chosen.concat(rest).slice(0, topN);
        applied += chosen.length;
      }
      return { ...sec, items: picked };
    });

    const lead = ai.lead || base.lead;
    // generatedBy 的判据只能是「AI 真的产出了被采用的 why」。
    // 曾经写成 `applied > 0 || !!ai.lead`，于是模型只要回一句中文导语，
    // 哪怕 40 条理由全是模板拼的，界面也会显示「本日报由 AI 生成」——
    // 这是契约明令禁止的混淆。导语由 AI 撰写这件事单独用 note 说明。
    const aiUsed = applied > 0;
    const leadByAi = !!ai.lead;

    let note;
    if (aiUsed) {
      note = '本日报由 AI 生成（' + (ai.model || cfg.model) + '）';
    } else if (leadByAi) {
      note = '本日报由规则生成 · 导语由 AI 撰写，条目理由为规则拼装';
    } else {
      note = 'AI 没有返回可用内容，已用规则兜底';
    }

    return sanitizeDigest({
      ...base,
      generatedBy: aiUsed ? 'ai' : 'template',
      lead: lead,
      sections: sections,
      meta: {
        model: ai.model || cfg.model,
        note: note,
        aiError: '',
        topN: topN,
      },
    });
  } catch (e) {
    // 契约硬约束：AI 失败不能中断主流程，catch 分支必须有兜底产物
    return sanitizeDigest({
      ...base,
      generatedBy: 'template',
      meta: {
        model: cfg.model || '',
        note: 'AI 生成失败，已用规则兜底（' + truncate(e && e.message ? e.message : String(e), 160) + '）',
        aiError: truncate(e && e.message ? e.message : String(e), 300),
        topN: topN,
      },
    });
  }
}

/* ------------------------------------------------------------------ */
/* Markdown 产出                                                       */
/* ------------------------------------------------------------------ */

/** 契约要求同时产出 data/digest/YYYY-MM-DD.md */
export function digestToMarkdown(digest) {
  const d = digest || {};
  const lines = [];
  lines.push('# 互联网雷达 · ' + (d.date || '') + ' 日报');
  lines.push('');
  const by = d.generatedBy === 'ai' ? '本日报由 AI 生成' : '本日报由规则生成（未配置 AI）';
  lines.push('> ' + by + ' · 共 ' + ((d.stats && d.stats.total) || 0) + ' 条（开源 '
    + ((d.stats && d.stats.repos) || 0) + ' / 资讯 ' + ((d.stats && d.stats.articles) || 0) + '）');
  lines.push('');
  if (d.lead) {
    lines.push(d.lead);
    lines.push('');
  }
  for (const s of d.sections || []) {
    lines.push('## ' + s.title + '（' + s.count + ' 条）');
    lines.push('');
    for (const it of s.items || []) {
      lines.push('- [' + it.title + '](' + it.url + ')');
      if (it.why) lines.push('  ' + it.why);
    }
    lines.push('');
  }
  if (!(d.sections || []).length) {
    lines.push('_当天没有收录到内容。_');
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 便捷入口：给定日期，读历史数据 → 生成 → 落盘。
 * run.js 采集完成后调它；POST /api/digest/generate 也调它。
 * 历史数据不存在时抛错（由调用方转成 404）。
 */
export async function generateDigestForDate(date, opts) {
  const o = opts || {};
  const d = String(date || today());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('日期格式应为 YYYY-MM-DD');
  const edition = readJSON(path.join(DATA_DIR, 'history', d + '.json'), null);
  if (!edition) {
    const err = new Error('没有 ' + d + ' 的采集数据，无法生成日报');
    err.code = 'NO_EDITION';
    throw err;
  }
  // modulesConfig 由调用方给；没给就按 domains.json 现算（永不返回空 order）
  let modulesConfig = o.modulesConfig;
  if (!modulesConfig) {
    try {
      const { deriveModulesConfig } = await import('./domains.js');
      modulesConfig = deriveModulesConfig();
    } catch {
      modulesConfig = { order: [], modules: {} };
    }
  }
  const digest = await generateDigest({
    date: d,
    items: edition.items || [],
    modulesConfig: modulesConfig,
    topN: o.topN,
    useAi: o.useAi,
  });
  return saveDigest(digest);
}

/** 供诊断/前端展示：当前日期、是否有 AI、已有日报 */
export function digestStatus() {
  const cfg = loadAiConfig();
  const dates = listDigestDates();
  return {
    date: today(),
    dates: dates.slice(0, 60),
    latest: dates[0] || '',
    aiReady: isAiReady(cfg),
    aiReason: aiReadyReason(cfg),
    domainCount: (function () {
      try { return loadDomains().domains.length; } catch { return 0; }
    })(),
  };
}

// 关键词效果统计：data/keyword-stats.json
//
// 契约原则 3 要求 GET /api/keywords/effectiveness 能返回每个关键词的
// runs / raw / adopted / lastHitAt。数据在采集流程里累加，这里负责读写。
//
// 兜底：文件缺失 / 损坏 → 空统计结构，接口照样 200，不返回 500。
import path from 'node:path';
import { DATA_DIR, readJSON, writeJSON, today } from './util.js';

export const KEYWORD_STATS_FILE = path.join(DATA_DIR, 'keyword-stats.json');

const EMPTY = { version: 1, updatedAt: '', items: {} };

/** 关键词的稳定 key：领域 + 查询式（同一个词在不同领域分开统计） */
export function statsKey(domainId, q) {
  return String(domainId || '-') + '\u0001' + String(q || '');
}

function sanitize(input) {
  const src = input && typeof input === 'object' && input.items && typeof input.items === 'object' ? input.items : {};
  const items = {};
  for (const [k, v] of Object.entries(src)) {
    if (!v || typeof v !== 'object') continue;
    const num = function (x) { const n = Number(x); return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0; };
    items[k] = {
      runs: num(v.runs),
      raw: num(v.raw),
      adopted: num(v.adopted),
      // 连续「零产出」次数：契约 4.4 的「连续 3 次 adopted===0 标黄」靠它判定
      zeroStreak: num(v.zeroStreak),
      lastHitAt: typeof v.lastHitAt === 'string' ? v.lastHitAt : '',
      domain: typeof v.domain === 'string' ? v.domain : '',
      q: typeof v.q === 'string' ? v.q : '',
    };
  }
  return { version: 1, updatedAt: typeof input?.updatedAt === 'string' ? input.updatedAt : '', items: items };
}

/** 读统计：永不抛异常 */
export function loadKeywordStats() {
  try {
    const d = readJSON(KEYWORD_STATS_FILE, null);
    if (d) return sanitize(d);
  } catch { /* 走空结构 */ }
  return JSON.parse(JSON.stringify(EMPTY));
}

/** 记一次采集：每个关键词「跑了、抓到多少原始条目、最终入选多少」 */
export function recordKeywordRun(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return loadKeywordStats();
  const stats = loadKeywordStats();
  const now = new Date().toISOString();
  for (const e of list) {
    if (!e || !e.q) continue;
    const key = statsKey(e.domain, e.q);
    const cur = stats.items[key] || { runs: 0, raw: 0, adopted: 0, zeroStreak: 0, lastHitAt: '', domain: e.domain || '', q: e.q };
    cur.runs += 1;
    const addRaw = Math.max(0, Number(e.raw) || 0);
    const addAdopted = Math.max(0, Number(e.adopted) || 0);
    cur.raw += addRaw;
    cur.adopted += addAdopted;
    // 连续零产出计数。
    //
    // 契约 4.4 原文：「连续 3 次采集 adopted === 0 标黄」。所以判据是 **adopted === 0**，
    // 不看 raw。两种死法因此都能被抓到：
    //   raw === 0            → 立刻死（这个词根本搜不出任何东西）
    //   raw > 0, adopted === 0 连续 3 次 → 慢性死（搜得到，但一条都没被采纳，词太泛或跑偏）
    //
    // 注意：lead 给的片段是 `raw === 0 && adopted === 0` 才 +1，那样 zeroStreak 就退化成
    // 「raw===0 的计数」，与立刻死完全重合，抓不到慢性死。这里按契约原文实现，理由见上。
    if (addAdopted === 0) {
      cur.zeroStreak = (cur.zeroStreak || 0) + 1;
    } else {
      cur.zeroStreak = 0;
    }
    cur.domain = e.domain || cur.domain || '';
    cur.q = e.q;
    if (e.raw > 0 || e.adopted > 0) cur.lastHitAt = now;
    stats.items[key] = cur;
  }
  stats.updatedAt = now;
  try {
    writeJSON(KEYWORD_STATS_FILE, stats);
  } catch { /* 写不了就算了，不影响采集 */ }
  return stats;
}

/**
 * 判定一个关键词的健康度（契约 4.4）。
 *
 * 两种「死法」都要算：
 *   raw === 0            → 立刻死：这个词根本搜不出任何东西（写错了 / 太窄）
 *   zeroStreak >= 3      → 慢性死：能搜到，但连续 3 次一条都没被采纳（太泛 / 跑偏）
 * 契约原文是「连续 3 次采集 adopted === 0 标黄」，所以只看 raw 是不够的。
 *
 * 抽成函数是为了让 statsFor() 和 keywordEffectiveness() 永远一致——
 * 两处各写一份判断迟早会漂移。
 */
export function verdictOf(v) {
  if (!v || v.runs === 0) return 'untested';
  if (v.raw === 0 || (v.zeroStreak || 0) >= 3) return 'dead';
  const rate = v.raw > 0 ? (v.adopted / v.raw) * 100 : 0;
  return rate >= 20 ? 'good' : rate >= 5 ? 'ok' : 'weak';
}

/**
 * 单个关键词的统计摘要，供 GET /api/domains 内联使用。
 *
 * 契约（Round 1 修正）：没有统计时返回 verdict:'untested' 的一致结构，
 * 而不是 null —— 前端可以无脑读 stats.verdict，不用写 `stats && stats.verdict`。
 */
export function statsFor(domainId, q, stats) {
  const src = stats || loadKeywordStats();
  const key = statsKey(domainId, q);
  const v = src.items[key];
  if (!v) {
    return { runs: 0, raw: 0, adopted: 0, adoptRate: 0, zeroStreak: 0, verdict: 'untested', lastHitAt: '' };
  }
  const rate = v.raw > 0 ? Math.round((v.adopted / v.raw) * 1000) / 10 : 0;
  return {
    runs: v.runs,
    raw: v.raw,
    adopted: v.adopted,
    adoptRate: rate,
    zeroStreak: v.zeroStreak || 0,
    verdict: verdictOf(v),
    lastHitAt: v.lastHitAt,
  };
}

/**
 * 效果报告：把扁平 map 摊成可读的列表，并算出采纳率。
 * 采纳率 = adopted / raw（抓到的东西里有多少最终入选），是衡量关键词质量的核心指标。
 */
export function keywordEffectiveness(opts) {
  const o = opts || {};
  const stats = loadKeywordStats();
  const rows = Object.entries(stats.items).map(function (e) {
    const [key, v] = e;
    const rate = v.raw > 0 ? Math.round((v.adopted / v.raw) * 1000) / 10 : 0;
    return {
      domain: v.domain || key.split('\u0001')[0] || '',
      q: v.q || key.split('\u0001')[1] || key,
      runs: v.runs,
      raw: v.raw,
      adopted: v.adopted,
      adoptRate: rate,
      zeroStreak: v.zeroStreak || 0,
      lastHitAt: v.lastHitAt,
      // 从未抓到东西 / 连续零产出 → 标黄告警
      verdict: verdictOf(v),
    };
  });
  rows.sort(function (a, b) {
    if (b.adopted !== a.adopted) return b.adopted - a.adopted;
    return b.runs - a.runs;
  });
  const limit = Math.min(500, Math.max(1, Number(o.limit || 200)));
  const top = rows.slice(0, limit);
  return {
    date: today(),
    updatedAt: stats.updatedAt,
    total: rows.length,
    // 空库也是合法结果（第一次采集前就是这个状态），前端应显示引导而不是报错
    empty: rows.length === 0,
    summary: {
      keywords: rows.length,
      runs: rows.reduce(function (s, r) { return s + r.runs; }, 0),
      raw: rows.reduce(function (s, r) { return s + r.raw; }, 0),
      adopted: rows.reduce(function (s, r) { return s + r.adopted; }, 0),
      dead: rows.filter(function (r) { return r.verdict === 'dead'; }).length,
      good: rows.filter(function (r) { return r.verdict === 'good'; }).length,
    },
    items: top,
  };
}

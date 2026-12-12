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
    const cur = stats.items[key] || { runs: 0, raw: 0, adopted: 0, lastHitAt: '', domain: e.domain || '', q: e.q };
    cur.runs += 1;
    cur.raw += Math.max(0, Number(e.raw) || 0);
    cur.adopted += Math.max(0, Number(e.adopted) || 0);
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
      lastHitAt: v.lastHitAt,
      // 从未抓到东西的关键词要能被一眼看出来（多半是写错了或者太窄）
      verdict: v.runs === 0 ? 'untested'
        : v.raw === 0 ? 'dead'
          : rate >= 20 ? 'good'
            : rate >= 5 ? 'ok' : 'weak',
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

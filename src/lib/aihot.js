// AIHOT 公开 API 接入：作为「资讯」内容的补充源
// 文档：https://aihot.news/llms.txt  |  OpenAPI: /openapi-v1.json
// 只读、匿名、无需 Key。注意：服务端要求 gzip，否则返回 406；同一 IP 每小时合计 150 次。
import { log } from './util.js';

const BASE = 'https://aihot.news';
const UA = 'internet-radar/2.0 (+local desktop)';

// 分类映射到我们的模块
const CATEGORY_MODULE = {
  'ai-models': 'ai',
  'ai-products': 'ai',
  industry: 'hot',
  paper: 'ai',
  tip: 'devtools',
  opinion: 'hot'
};

async function getJSON(path, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  try {
    const res = await fetch(BASE + path, {
      signal: ctrl.signal,
      headers: {
        'accept-encoding': 'gzip, deflate',
        'user-agent': UA,
        accept: 'application/json'
      }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 把 AIHOT 的 item 转成我们站点的 article 结构 */
export function normalizeItem(it) {
  const cat = it.category || 'industry';
  return {
    kind: 'article',
    module: CATEGORY_MODULE[cat] || 'hot',
    title: it.originalTitle || it.title || '',
    titleZh: it.title || '',
    summary: it.summary || '',
    summaryZh: it.summary || '',
    summaryQuality: 'aihot',
    url: (it.links && it.links.original) || (it.links && it.links.aihot) || '',
    source: (it.source && it.source.name) || 'AIHOT',
    publishedAt: it.publishedAt || '',
    tags: [cat],
    score: typeof it.score === 'number' ? it.score / 100 : 0.5,
    aihotScore: typeof it.score === 'number' ? it.score : null,
    aihotReason: it.reason || '',
    aihotId: it.id || '',
    aihotUrl: (it.links && it.links.aihot) || '',
    external: true,
    attribution: 'AIHOT'
  };
}

/** 拉取精选（默认最近 24h） */
export async function fetchSelected(opts) {
  const o = opts || {};
  const limit = Math.min(Number(o.limit || 20), 50);
  const win = o.window || '24h';
  const mode = o.mode || 'selected';
  const j = await getJSON('/api/v1/items?mode=' + mode + '&window=' + win + '&limit=' + limit);
  const items = (j.items || []).map(normalizeItem);
  log('  AIHOT 精选 → ' + items.length + ' 条');
  return { items: items, source: 'AIHOT' };
}

/** 拉取热点榜（带 rank 与多源计数） */
export async function fetchHotTopics(opts) {
  const o = opts || {};
  const j = await getJSON('/api/v1/hot-topics');
  const items = (j.items || []).slice(0, o.limit || 10).map(function (h) {
    return {
      rank: h.rank,
      title: h.title,
      sourceCount: h.sourceCount || 0,
      signalCount: h.signalCount || 0,
      sourceNames: h.sourceNames || [],
      latestAt: h.latestAt || '',
      url: (h.links && h.links.original) || (h.links && h.links.aihot) || '',
      aihotUrl: (h.links && h.links.aihot) || ''
    };
  });
  log('  AIHOT 热点榜 → ' + items.length + ' 条');
  return { topics: items };
}

/** 拉取每日 AI 日报（含导语与分栏） */
export async function fetchDaily(date) {
  const p = date ? '/api/v1/dailies/' + encodeURIComponent(date) : '/api/v1/dailies/latest';
  const j = await getJSON(p);
  const r = j.report || {};
  log('  AIHOT 日报 → ' + (r.date || '?'));
  return {
    date: r.date || '',
    lead: r.lead || null,
    sections: (r.sections || []).map(function (s) {
      return {
        label: s.label,
        items: (s.items || []).map(function (it) {
          return {
            title: it.title || '',
            summary: it.summary || '',
            source: (it.source && it.source.name) || '',
            url: (it.links && it.links.original) || ''
          };
        })
      };
    }),
    highlights: r.highlights || [],
    flashes: r.flashes || []
  };
}

// 影视资源检索：专注于「能真的看完一整部」的公开影视
//
// 设计边界（重要）：
//   - 只接**公共领域 / 官方免费**的片源（Internet Archive 的 feature_films、
//     classic_tv、silent_films 等合集），这些是合法可分发的。
//   - 不内置任何盗版影视站的解析接口。用户想要的「茶杯狐」这类站点，
//     本质是盗版聚合搜索，集成它会让我们变成侵权工具。
//   - 但我们可以做的是：**用公开元数据（豆瓣/TMDB）帮你找到片子，
//     再告诉你哪些正规平台能看**，这才是可持续的做法。
import { fetchTextProxied } from './proxy.js';
import { log } from './util.js';

const UA = 'internet-radar/2.1 (+local desktop; movie module)';

/** 可检索的 Internet Archive 影视合集 */
// 这些 id 都实测过（2026-12-08），数量为 0 的合集已剔除
export const ARCHIVE_COLLECTIONS = [
  { id: 'feature_films', name: '公共领域长片', desc: '版权过期的经典电影', count: 30703 },
  { id: 'classic_tv', name: '经典电视剧', desc: '公共领域老剧集', count: 11020 },
  { id: 'short_films', name: '短片', desc: '动画短片、实验片', count: 4722 },
  { id: 'silent_films', name: '默片', desc: '卓别林、基顿等早期默片', count: 3521 },
  { id: 'avgeeks', name: '教育/纪录片', desc: '教学片、纪录片、新闻片', count: 2349 },
  { id: 'SciFi_Horror', name: '科幻与恐怖', desc: 'B 级片与经典科幻', count: 949 }
];

async function getJSON(url, timeoutMs) {
  const r = await fetchTextProxied(url, {
    timeout: timeoutMs || 15000,
    headers: { accept: 'application/json' },
    maxBytes: 6 * 1024 * 1024
  });
  return JSON.parse(r.text);
}

/**
 * 从文件名/标题里判断画质。
 * Archive 的文件名常带 1080p / 720p / 480p / HD 等标记。
 */
export function guessQuality(name) {
  const s = String(name || '').toLowerCase();
  if (/2160p|4k|uhd/.test(s)) return { label: '4K', rank: 4 };
  if (/1080p|fhd|fullhd/.test(s)) return { label: '1080p', rank: 3 };
  if (/720p|hd/.test(s)) return { label: '720p', rank: 2 };
  if (/480p|sd|360p/.test(s)) return { label: '480p', rank: 1 };
  return { label: '未知', rank: 0 };
}

/**
 * 搜索公共领域影视。
 * opts: { q, collections, minQuality, sort, limit }
 */
export async function searchMovies(q, opts) {
  const o = opts || {};
  const query = String(q || '').trim();
  const colls = Array.isArray(o.collections) && o.collections.length ? o.collections : null;
  const limit = Math.min(Number(o.limit || 12), 40);

  // 组装 Archive 查询：先限定合集，再加用户关键词
  const parts = [];
  if (colls) {
    parts.push('(' + colls.map(function (c) { return 'collection:(' + c + ')'; }).join(' OR ') + ')');
  } else {
    parts.push('(' + ARCHIVE_COLLECTIONS.map(function (c) { return 'collection:(' + c.id + ')'; }).join(' OR ') + ')');
  }
  // mediatype:movies 能过滤掉纯音频条目
  parts.push('mediatype:(movies)');
  if (query) {
    // 标题或描述里包含关键词
    const safe = query.replace(/[():\[\]"\\]/g, ' ').trim();
    if (safe) parts.push('(title:(' + safe + ') OR description:(' + safe + '))');
  }
  const fullQ = parts.join(' AND ');

  const sortField = o.sort === 'recent' ? 'publicdate desc'
    : o.sort === 'title' ? 'title asc'
    : 'downloads desc';

  const url = 'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(fullQ) +
    '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&fl%5B%5D=description&fl%5B%5D=downloads&fl%5B%5D=runtime&fl%5B%5D=creator' +
    '&rows=' + Math.min(limit * 2, 60) +
    '&output=json&sort%5B%5D=' + encodeURIComponent(sortField);

  let j;
  try {
    j = await getJSON(url, 22000);
  } catch (e) {
    return { query: query, items: [], errors: ['Internet Archive: ' + e.message], hint: '' };
  }

  const docs = (j.response && j.response.docs) || [];
  const items = docs.map(function (d) {
    const title = Array.isArray(d.title) ? d.title[0] : (d.title || '');
    return {
      source: 'archive-films',
      sourceName: 'Internet Archive',
      id: 'iafilm|' + d.identifier,
      externalId: d.identifier,
      title: String(title).replace(/\s+/g, ' ').trim(),
      description: String(Array.isArray(d.description) ? d.description[0] : (d.description || ''))
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 260),
      year: d.year ? String(d.year) : '',
      creator: Array.isArray(d.creator) ? d.creator[0] : (d.creator || ''),
      downloads: Number(d.downloads || 0),
      runtime: d.runtime || '',
      kind: 'video',
      licence: 'Public Domain / CC',
      collection: colls ? colls[0] : '',
      watchUrl: 'https://archive.org/details/' + d.identifier,
      thumbnail: 'https://archive.org/services/img/' + d.identifier
    };
  });

  // 过滤掉标题太短或明显是资料片段的
  const filtered = items.filter(function (it) {
    return it.title && it.title.length >= 3;
  });

  return {
    query: query,
    total: filtered.length,
    items: filtered.slice(0, limit),
    errors: [],
    hint: filtered.length ? '' : '这个关键词在公共领域影视里没有匹配，试试英文片名或更通用的词（chaplin / noir / sci-fi）'
  };
}

/**
 * 取某个 Archive 影视条目的**可播放文件清单**，带画质标注。
 * 返回按画质降序 + 体积升序排列的候选。
 */
export async function movieFiles(identifier) {
  const id = String(identifier || '').trim();
  if (!id) throw new Error('缺少 identifier');
  const j = await getJSON('https://archive.org/metadata/' + encodeURIComponent(id), 20000);
  const files = (j.files || []).filter(function (f) {
    return /\.(mp4|mkv|ogv|webm|avi|m4v)$/i.test(f.name) && Number(f.size || 0) > 1024 * 1024;
  }).map(function (f) {
    const q = guessQuality(f.name);
    return {
      name: f.name,
      size: Number(f.size || 0),
      format: f.format || '',
      quality: q.label,
      qualityRank: q.rank,
      url: 'https://archive.org/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(f.name)
    };
  });
  files.sort(function (a, b) {
    if (b.qualityRank !== a.qualityRank) return b.qualityRank - a.qualityRank;
    return a.size - b.size;
  });
  const meta = (j && j.metadata) || {};
  const pick = function (v) {
    if (v == null) return '';
    return Array.isArray(v) ? String(v[0] || '') : String(v);
  };
  return {
    identifier: id,
    title: pick(meta.title),
    description: pick(meta.description).replace(/<[^>]+>/g, ' ').slice(0, 300),
    year: pick(meta.year),
    files: files,
    best: files[0] || null,
    allQualities: [...new Set(files.map(function (f) { return f.quality; }))]
  };
}

/** 各合集的数量概览（用于界面展示"有多少可看"） */
export async function collectionStats() {
  const out = [];
  for (const c of ARCHIVE_COLLECTIONS) {
    try {
      const j = await getJSON(
        'https://archive.org/advancedsearch.php?q=' + encodeURIComponent('collection:(' + c.id + ') AND mediatype:(movies)') +
        '&fl%5B%5D=identifier&rows=0&output=json', 12000);
      out.push({ id: c.id, name: c.name, desc: c.desc, count: (j.response && j.response.numFound) || 0 });
    } catch (e) {
      out.push({ id: c.id, name: c.name, desc: c.desc, count: 0, error: e.message });
    }
  }
  return out;
}

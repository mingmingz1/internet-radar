// 媒体资源模块：搜索全网合法公开媒体 → 下载到本地 → 本地播放
// 设计原则：
//   1. 只接**明确合法可分发**的源（CC / 公共领域），不碰盗版站
//   2. 所有网络请求走统一的 fetchText，自动带代理
//   3. 下载复用 jobs.js 的进度机制，支持取消
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DATA_DIR, ensureDir, log, readJSON, writeJSON } from './util.js';
import { fetchTextProxied } from './proxy.js';

const LIB_FILE = path.join(DATA_DIR, 'media-library.json');
const UA = 'internet-radar/2.0 (+local desktop; media module)';

/** 支持的源，全部是公共领域 / CC 授权的公开内容 */
export const SOURCES = [
  {
    id: 'peertube',
    name: 'PeerTube',
    kind: 'video',
    desc: '去中心化视频平台，内容多为 CC 授权',
    instances: [
      'https://peertube.tv',
      'https://tube.tchncs.de',
      'https://framatube.org',
      'https://tilvids.com',
      'https://video.ploud.fr'
    ]
  },
  {
    id: 'librivox',
    name: 'LibriVox',
    kind: 'audio',
    desc: '公共领域有声书，全部由志愿者朗读'
  },
  {
    id: 'wikimedia',
    name: 'Wikimedia Commons',
    kind: 'mixed',
    desc: '维基共享资源，图片 / 音频 / 视频'
  },
  {
    id: 'archive',
    name: 'Internet Archive',
    kind: 'mixed',
    desc: '互联网档案馆，海量公共领域影视与音频'
  },
  {
    id: 'nasa',
    name: 'NASA 影像库',
    kind: 'mixed',
    desc: 'NASA 官方图片与视频，全部公有领域（Public Domain）',
    // 新增：NASA 的 images-api 稳定、无需 Key。
    // 实测在部分网络下比 Wikimedia / Archive 更容易直连。
  },
  {
    id: 'europeana',
    name: 'Europeana',
    kind: 'mixed',
    desc: '欧洲数字文化遗产，艺术品 / 历史影像，CC 授权',
    // 新增：用官方公开的 demo key（api2demo）。
    // 该 key 有速率限制，但用于课程演示完全够。若后续拿到正式 key 可替换。
  }
];

/* ---------------- 基础 HTTP ---------------- */

async function getJSON(url, timeoutMs) {
  // 走统一代理入口：用户自己开好代理，我们只是复用它借用本机网络。
  // 这样 Wikimedia / Archive 这类在部分网络下不可达的源也能拿到数据。
  const r = await fetchTextProxied(url, {
    timeout: timeoutMs || 12000,
    headers: { accept: 'application/json' },
    maxBytes: 4 * 1024 * 1024
  });
  return JSON.parse(r.text);
}

/** PeerTube：多个实例**并行**查询（串行会超过整体超时） */
async function searchPeerTube(q, limit) {
  const out = [];
  const bases = SOURCES[0].instances;
  const results = await Promise.all(bases.map(function (base) {
    return getJSON(base + '/api/v1/search/videos?search=' + encodeURIComponent(q) + '&count=' + Math.min(limit, 8) + '&nsfw=false', 12000)
      .then(function (j) { return { base: base, data: (j && j.data) || [] }; })
      .catch(function () { return { base: base, data: [] }; });
  }));
  for (const r of results) {
    const base = r.base;
    {
      for (const v of r.data) {
        out.push({
          source: 'peertube',
          sourceName: 'PeerTube',
          id: base + '|' + v.uuid,
          externalId: v.uuid,
          instance: base,
          title: v.name || '',
          description: String(v.truncatedDescription || v.description || '').slice(0, 300),
          thumbnail: v.thumbnailPath ? (v.isLocal === false && v.account && v.account.host ? 'https://' + v.account.host + v.thumbnailPath : base + v.thumbnailPath) : '',
          duration: v.duration || 0,
          publishedAt: v.publishedAt || '',
          author: (v.account && (v.account.displayName || v.account.name)) || '',
          licence: (v.licence && v.licence.label) || 'Unknown',
          kind: 'video',
          watchUrl: v.url || '',
          views: v.views || 0
        });
      }
    }
  }
  return out;
}

/** LibriVox：公共领域有声书 */
async function searchLibriVox(q, limit) {
  try {
    const j = await getJSON('https://librivox.org/api/feed/audiobooks/?title=' + encodeURIComponent('^' + q) + '&limit=' + Math.min(limit, 10) + '&format=json&extended=1', 22000);
    const books = j.books || [];
    return books.map(function (b) {
      const sec = (b.sections && b.sections[0]) || null;
      return {
        source: 'librivox',
        sourceName: 'LibriVox',
        id: 'librivox|' + b.id,
        externalId: b.id,
        title: b.title || '',
        description: String(b.description || '').replace(/<[^>]+>/g, '').slice(0, 300),
        thumbnail: '',
        duration: b.totaltimesecs || 0,
        publishedAt: '',
        author: (b.authors && b.authors[0] && (b.authors[0].first_name + ' ' + b.authors[0].last_name)) || '',
        licence: 'Public Domain',
        kind: 'audio',
        watchUrl: b.url_librivox || '',
        zipUrl: b.url_zip_file || '',
        sections: (b.sections || []).length
      };
    });
  } catch (e) { return []; }
}

/** Wikimedia Commons：图片/音视频 */
async function searchWikimedia(q, limit) {
  try {
    const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search' +
      '&gsrsearch=' + encodeURIComponent(q) + '&gsrlimit=' + Math.min(limit, 10) + '&gsrnamespace=6' +
      '&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=400';
    const j = await getJSON(url, 22000);
    const pages = (j.query && j.query.pages) || {};
    return Object.values(pages).map(function (p) {
      const ii = (p.imageinfo && p.imageinfo[0]) || {};
      const meta = ii.extmetadata || {};
      const mime = ii.mime || '';
      const kind = mime.indexOf('video') === 0 ? 'video' : (mime.indexOf('audio') === 0 ? 'audio' : 'image');
      return {
        source: 'wikimedia',
        sourceName: 'Wikimedia',
        id: 'commons|' + p.pageid,
        externalId: String(p.pageid),
        title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
        description: String((meta.ImageDescription && meta.ImageDescription.value) || '').replace(/<[^>]+>/g, '').slice(0, 300),
        thumbnail: ii.thumburl || '',
        duration: 0,
        publishedAt: '',
        author: String((meta.Artist && meta.Artist.value) || '').replace(/<[^>]+>/g, '').slice(0, 80),
        licence: String((meta.LicenseShortName && meta.LicenseShortName.value) || 'See page'),
        kind: kind,
        size: ii.size || 0,
        mime: mime,
        watchUrl: ii.descriptionurl || ('https://commons.wikimedia.org/wiki/' + p.title),
        downloadUrl: ii.url || ''
      };
    });
  } catch (e) { return []; }
}

/** Internet Archive：公共领域影视/音频（可能不可达，超时即跳过） */
async function searchArchive(q, limit) {
  try {
    const q2 = 'collection:(feature_films OR audio_music OR moviesandfilms) AND (' + q + ')';
    const url = 'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(q2) +
      '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=year&fl%5B%5D=description&fl%5B%5D=mediatype' +
      '&rows=' + Math.min(limit, 10) + '&output=json';
    const j = await getJSON(url, 12000);
    const docs = (j.response && j.response.docs) || [];
    return docs.map(function (d) {
      return {
        source: 'archive',
        sourceName: 'Internet Archive',
        id: 'ia|' + d.identifier,
        externalId: d.identifier,
        title: Array.isArray(d.title) ? d.title[0] : (d.title || ''),
        description: String(Array.isArray(d.description) ? d.description[0] : (d.description || '')).replace(/<[^>]+>/g, '').slice(0, 300),
        thumbnail: 'https://archive.org/services/img/' + d.identifier,
        duration: 0,
        publishedAt: d.year ? String(d.year) : '',
        author: '',
        licence: 'See item page',
        kind: d.mediatype === 'audio' ? 'audio' : 'video',
        watchUrl: 'https://archive.org/details/' + d.identifier
      };
    });
  } catch (e) { return []; }
}

/** NASA 影像库：官方图片/视频，全部公有领域，无需 API Key。 */
async function searchNasa(q, limit) {
  try {
    const url = 'https://images-api.nasa.gov/search?q=' + encodeURIComponent(q) +
      '&media_type=image,video&page_size=' + Math.min(limit, 10);
    const j = await getJSON(url, 12000);
    const items = (j.collection && j.collection.items) || [];
    return items.map(function (it) {
      const d = (it.data && it.data[0]) || {};
      const links = it.links || [];
      const img = links.find(function (l) { return l.render === 'image'; }) || links[0] || {};
      const isVideo = String(d.media_type || '').toLowerCase() === 'video';
      return {
        source: 'nasa',
        sourceName: 'NASA 影像库',
        id: 'nasa|' + (d.nasa_id || d.title || ''),
        externalId: d.nasa_id || d.title || '',
        title: d.title || '',
        description: String(d.description || '').replace(/<[^>]+>/g, '').slice(0, 300),
        thumbnail: img.href || '',
        duration: 0,
        publishedAt: d.date_created || '',
        author: d.center || 'NASA',
        licence: 'Public Domain',
        kind: isVideo ? 'video' : 'image',
        watchUrl: 'https://images.nasa.gov/details/' + encodeURIComponent(d.nasa_id || ''),
        downloadUrl: img.href || ''
      };
    });
  } catch (e) { return []; }
}

/** 把 Europeana 的 rights URL 转成人类可读的授权标签 */
function formatEuropeanaRights(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'See page';
  // 常见 CC 授权 URL 形式：
  //   http://creativecommons.org/licenses/by-nc-sa/4.0/
  //   http://creativecommons.org/publicdomain/mark/1.0/
  const cc = s.match(/creativecommons\.org\/(?:licenses\/([a-z-]+)|publicdomain\/([a-z]+))/i);
  if (cc) {
    if (cc[1]) {
      return 'CC ' + cc[1].toUpperCase().replace(/-/g, '-');
    }
    if (cc[2]) return 'Public Domain';
  }
  if (/rightsstatements\.org/i.test(s)) return '查看版权说明';
  return s.length > 40 ? s.slice(0, 40) + '…' : s;
}

/** Europeana：欧洲数字文化遗产，用官方公开 demo key。 */
async function searchEuropeana(q, limit) {
  try {
    const url = 'https://api.europeana.eu/record/v2/search.json?wskey=api2demo&media=true' +
      '&query=' + encodeURIComponent(q) + '&rows=' + Math.min(limit, 10);
    const j = await getJSON(url, 14000);
    return (j.items || []).map(function (it) {
      const shown = (it.edmIsShownBy && it.edmIsShownBy[0]) || '';
      const preview = (it.edmPreview && it.edmPreview[0]) || '';
      const typeMap = { IMAGE: 'image', SOUND: 'audio', VIDEO: 'video', TEXT: 'image' };
      const type = typeMap[String(it.type || '').toUpperCase()] || 'image';
      return {
        source: 'europeana',
        sourceName: 'Europeana',
        id: 'europeana|' + it.id,
        externalId: it.id,
        title: Array.isArray(it.title) ? it.title[0] : (it.title || ''),
        description: String((it.dcDescription && it.dcDescription[0]) || '').replace(/<[^>]+>/g, '').slice(0, 300),
        thumbnail: preview || shown,
        duration: 0,
        publishedAt: it.year ? String(it.year) : '',
        author: (it.dataProvider && it.dataProvider[0]) || '',
        // Europeana 的 rights 常是完整 URL，直接显示给用户很难读。
        // 转成人类可读的短标签：CC BY-NC-SA → 保留署名-非商业性使用-相同方式共享
        licence: formatEuropeanaRights(it.rights && it.rights[0]),
        kind: type,
        watchUrl: it.guid || ('https://www.europeana.eu/item' + (it.id || '')),
        downloadUrl: shown
      };
    });
  } catch (e) { return []; }
}

/** 汇总搜索 */
export async function searchMedia(query, opts) {
  const o = opts || {};
  const q = String(query || '').trim();
  if (!q) return { items: [], errors: [], query: '' };
  // 中文查询在 PeerTube / Archive 上命中率低，提示用户换英文
  const hasCJK = /[\u4e00-\u9fa5]/.test(q);
  const limit = Math.min(Number(o.limit || 6), 10);
  const want = Array.isArray(o.sources) && o.sources.length ? o.sources : ['peertube', 'wikimedia', 'librivox', 'archive', 'nasa', 'europeana'];

  // 每个源独立超时 + 独立失败，任何一个源挂掉都不能拖累整体
  // 略大于单源内部超时（PeerTube 12s），保证内部超时先触发、能拿到部分结果
  const SOURCE_TIMEOUT = 14000;
  const withTimeout = function (p, name) {
    return Promise.race([
      p.catch(function (e) {
        return { __sourceError: name + ': ' + (e && e.message ? e.message : 'failed') };
      }),
      new Promise(function (resolve) {
        setTimeout(function () { resolve({ __sourceError: name + ': 超时（' + SOURCE_TIMEOUT + 'ms）' }); }, SOURCE_TIMEOUT);
      })
    ]);
  };

  const tasks = [];
  const names = [];
  if (want.indexOf('peertube') !== -1) { tasks.push(withTimeout(searchPeerTube(q, limit), 'PeerTube')); names.push('PeerTube'); }
  if (want.indexOf('wikimedia') !== -1) { tasks.push(withTimeout(searchWikimedia(q, limit), 'Wikimedia')); names.push('Wikimedia'); }
  if (want.indexOf('librivox') !== -1) { tasks.push(withTimeout(searchLibriVox(q, limit), 'LibriVox')); names.push('LibriVox'); }
  if (want.indexOf('archive') !== -1) { tasks.push(withTimeout(searchArchive(q, limit), 'Internet Archive')); names.push('Internet Archive'); }
  if (want.indexOf('nasa') !== -1) { tasks.push(withTimeout(searchNasa(q, limit), 'NASA')); names.push('NASA'); }
  if (want.indexOf('europeana') !== -1) { tasks.push(withTimeout(searchEuropeana(q, limit), 'Europeana')); names.push('Europeana'); }

  const results = await Promise.all(tasks);
  let items = [];
  const errors = [];
  const okSources = [];
  results.forEach(function (arr, i) {
    if (arr && arr.__sourceError) {
      errors.push(arr.__sourceError);
    } else {
      okSources.push(names[i]);
      items = items.concat(arr || []);
    }
  });

  // 排序：有缩略图的优先，再按播放量/时长
  items.sort(function (a, b) {
    const ta = a.thumbnail ? 1 : 0;
    const tb = b.thumbnail ? 1 : 0;
    if (ta !== tb) return tb - ta;
    return (b.views || 0) - (a.views || 0);
  });

  return {
    query: q,
    items: items.slice(0, Number(o.max || 40)),
    errors: errors,
    okSources: okSources,
    hint: [
      errors.length ? ('有 ' + errors.length + ' 个源不可达：' + errors.join('；') + '。已返回其它源的结果。') : '',
      (hasCJK && items.length < 3) ? ('中文关键词命中较少，试试英文（如 music / history / nature）。') : ''
    ].filter(Boolean).join(' ')
  };
}

/* ---------------- 下载 ---------------- */

function libFile() {
  return readJSON(LIB_FILE, { items: [] }) || { items: [] };
}

export function listLibrary() {
  const lib = libFile();
  return (lib.items || []).filter(function (it) {
    try { return fs.existsSync(it.file); } catch (e) { return false; }
  });
}

function recordMedia(rec) {
  const lib = libFile();
  if (!Array.isArray(lib.items)) lib.items = [];
  lib.items = lib.items.filter(function (x) { return x.id !== rec.id; });
  lib.items.unshift(rec);
  writeJSON(LIB_FILE, lib);
  return rec;
}

/** 解析某个媒体条目的真实可下载地址 */
export async function resolveDownload(item) {
  const it = item || {};
  const src = String(it.source || '');

  if (src === 'wikimedia' && it.downloadUrl) {
    return { url: it.downloadUrl, filename: safeFilename(it.title) + guessExt(it.mime || it.downloadUrl) };
  }

  // NASA：搜索时已经拿到 assets 链接（thumbnail 用的那张），直接下它。
  // NASA 的图片都是公有领域，不需要再查详情接口。
  if (src === 'nasa') {
    if (!it.downloadUrl) throw new Error('这条 NASA 影像没有可直接下载的图片地址');
    const ext = guessExt(it.downloadUrl) || '.jpg';
    return { url: it.downloadUrl, filename: safeFilename(it.title) + ext };
  }

  // Europeana：edmIsShownBy 是原始文件的直链（已在搜索时存进 downloadUrl）
  if (src === 'europeana') {
    if (!it.downloadUrl) throw new Error('这条 Europeana 条目没有可直接下载的文件（可能只提供页面链接）');
    const ext = guessExt(it.downloadUrl) || '.jpg';
    return { url: it.downloadUrl, filename: safeFilename(it.title) + ext };
  }

  if (src === 'peertube') {
    const base = it.instance || 'https://peertube.tv';
    const j = await getJSON(base + '/api/v1/videos/' + encodeURIComponent(it.externalId), 20000);
    const files = j.files || [];
    // 优先挑最小的 mp4（音频或低分辨率），避免动辄 1GB
    const video = files.filter(function (f) { return f.fileUrl && /\.mp4(\?|$)/i.test(f.fileUrl); })
      .sort(function (a, b) { return (a.size || 0) - (b.size || 0); });
    if (video.length) {
      return { url: video[0].fileUrl, filename: safeFilename(it.title) + '-' + (video[0].resolution ? video[0].resolution.label : 'sd') + '.mp4', size: video[0].size };
    }
    const sp = (j.streamingPlaylists || [])[0];
    if (sp && sp.files && sp.files.length) {
      const f = sp.files.slice().sort(function (a, b) { return (a.size || 0) - (b.size || 0); })[0];
      return { url: f.fileUrl, filename: safeFilename(it.title) + '.mp4', size: f.size };
    }
    throw new Error('这个视频没有可直接下载的文件（可能是 HLS 流）');
  }

  if (src === 'librivox') {
    const j = await getJSON('https://librivox.org/api/feed/audiobooks/?id=' + encodeURIComponent(it.externalId) + '&format=json&extended=1', 20000);
    const b = (j.books || [])[0];
    if (!b) throw new Error('LibriVox 找不到这本书');
    if (b.url_zip_file) {
      return { url: b.url_zip_file, filename: safeFilename(it.title) + '.zip', isZip: true };
    }
    throw new Error('这本书没有打包下载地址');
  }

  if (src === 'archive-films') {
    // 影视条目：调 movies.movieFiles 挑最佳画质，或按用户指定
    const { movieFiles } = await import('./movies.js');
    const info = await movieFiles(it.externalId);
    if (!info.files.length) throw new Error('这个条目没有可直接下载的视频文件');
    let pick = info.best;
    if (it.preferFile) {
      const hit = info.files.find(function (f) { return f.name === it.preferFile; });
      if (hit) pick = hit;
    }
    return {
      url: pick.url,
      filename: safeFilename(it.title) + ' [' + pick.quality + ']' + path.extname(pick.name),
      size: pick.size
    };
  }
  if (src === 'archive') {
    const j = await getJSON('https://archive.org/metadata/' + encodeURIComponent(it.externalId), 15000);
    const files = (j.files || []).filter(function (f) {
      return /\.(mp4|ogv|mp3|ogg|flac)$/i.test(f.name) && Number(f.size || 0) < 800 * 1024 * 1024;
    }).sort(function (a, b) { return Number(a.size || 0) - Number(b.size || 0); });
    if (!files.length) throw new Error('这个条目没有可直接下载的媒体文件');
    const f = files[0];
    return {
      url: 'https://archive.org/download/' + encodeURIComponent(it.externalId) + '/' + encodeURIComponent(f.name),
      filename: safeFilename(it.title) + path.extname(f.name),
      size: Number(f.size || 0)
    };
  }

  throw new Error('未知的媒体来源：' + src);
}

function safeFilename(s) {
  return String(s || 'media')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'media';
}

function guessExt(mimeOrUrl) {
  const m = String(mimeOrUrl || '').toLowerCase();
  const map = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'video/mp4': '.mp4', 'video/webm': '.webm' };
  for (const k of Object.keys(map)) if (m.indexOf(k) !== -1) return map[k];
  const ext = path.extname(m.split('?')[0]);
  return ext && ext.length <= 5 ? ext : '.bin';
}

/** 媒体库根目录（默认用户目录下 RadarMedia） */
export function mediaRoot() {
  const cfg = readJSON(path.join(DATA_DIR, '..', 'config', 'install.json'), null) || {};
  const base = cfg.mediaRoot || path.join(os.homedir(), 'RadarMedia');
  return base;
}

export const MEDIA_ROOT_DEFAULT = path.join(os.homedir(), 'RadarMedia');

/* ---------------- 下载执行 ---------------- */

const MIME_EXT = {
  'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp'
};

/**
 * 流式下载到本地媒体库。
 * onEvent({ phase, percent, bytes, totalBytes, speed, etaSec, message })
 * 返回 { size, file, elapsed }
 */
export async function downloadMedia(item, opts) {
  const o = opts || {};
  const onEvent = o.onEvent || function () {};
  const shouldAbort = o.shouldAbort || function () { return false; };
  const cfg = o.config || {};

  onEvent({ phase: 'resolve', message: '解析下载地址…' });
  const target = await resolveDownload(item);

  const root = mediaRoot();
  ensureDir(root);
  let filename = target.filename;
  let dest = path.join(root, filename);
  // 重名时加后缀
  let n = 1;
  while (fs.existsSync(dest)) {
    const ext = path.extname(filename);
    const base = path.basename(filename, ext);
    dest = path.join(root, base + ' (' + n + ')' + ext);
    n++;
  }

  onEvent({ phase: 'download', percent: 0, totalBytes: target.size || 0, message: '开始下载 ' + path.basename(dest) });

  const ctrl = new AbortController();
  const timeoutMs = Number(cfg.downloadTimeoutMs || 600000);
  const timer = setTimeout(function () { ctrl.abort(); }, timeoutMs);
  const t0 = Date.now();
  let got = 0;
  let total = Number(target.size || 0);

  try {
    // 部分 CDN 首连会失败（DNS/TLS 抖动），重试一次
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await fetch(target.url, {
          signal: ctrl.signal,
          headers: { 'user-agent': UA, accept: '*/*' },
          redirect: 'follow'
        });
        if (res.ok) break;
        if (attempt === 2) throw new Error('下载失败：HTTP ' + res.status);
      } catch (e) {
        if (shouldAbort()) throw e;
        if (attempt === 2) throw new Error('下载失败：' + e.message);
        await new Promise(function (r) { setTimeout(r, 1200 * (attempt + 1)); });
      }
    }
    if (!res || !res.ok) throw new Error('下载失败：无法连接源站');
    if (!total) total = Number(res.headers.get('content-length') || 0);

    ensureDir(path.dirname(dest));
    const out = fs.createWriteStream(dest);
    const reader = res.body.getReader();
    let lastAt = Date.now();
    let lastBytes = 0;
    let smooth = 0;

    for (;;) {
      if (shouldAbort()) {
        ctrl.abort();
        out.destroy();
        try { fs.unlinkSync(dest); } catch (e) {}
        throw new Error('任务已取消');
      }
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      out.write(Buffer.from(value));

      const now = Date.now();
      if (now - lastAt >= 300) {
        const inst = (got - lastBytes) / ((now - lastAt) / 1000);
        smooth = smooth ? smooth * 0.7 + inst * 0.3 : inst;
        lastAt = now;
        lastBytes = got;
        const pct = total ? Math.round(got / total * 100) : null;
        const eta = total && smooth > 0 ? (total - got) / smooth : 0;
        onEvent({
          phase: 'download', percent: pct, bytes: got, totalBytes: total,
          speed: Math.round(smooth), etaSec: Math.round(eta) || 0,
          message: '下载中 ' + fmtSize(got) + (total ? ' / ' + fmtSize(total) : '')
            + ' · ' + fmtSpeed(smooth) + (eta ? ' · 剩余 ' + fmtEta(eta) : '')
        });
      }
    }
    await new Promise(function (r) { out.end(r); });

    if (!got) throw new Error('下载内容为空');

    const rec = recordMedia({
      id: item.id || ('media|' + Date.now()),
      title: item.title || filename,
      source: item.source,
      sourceName: item.sourceName || item.source,
      kind: item.kind || 'video',
      author: item.author || '',
      licence: item.licence || '',
      watchUrl: item.watchUrl || '',
      file: dest,
      size: got,
      downloadedAt: Date.now()
    });

    onEvent({ phase: 'done', percent: 100, bytes: got, totalBytes: got, message: '已保存到 ' + dest + '（' + fmtSize(got) + '）' });
    return { size: got, file: dest, elapsed: Math.round((Date.now() - t0) / 1000), record: rec };
  } finally {
    clearTimeout(timer);
  }
}

function fmtSize(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtSpeed(bps) {
  if (!bps) return '0 B/s';
  if (bps < 1024) return bps.toFixed(0) + ' B/s';
  if (bps < 1048576) return (bps / 1024).toFixed(0) + ' KB/s';
  return (bps / 1048576).toFixed(1) + ' MB/s';
}
function fmtEta(sec) {
  if (!sec || !isFinite(sec)) return '';
  const s = Math.round(sec);
  if (s < 60) return s + ' 秒';
  return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
}

/** 删除媒体库里的文件 */
export function removeMedia(id) {
  const lib = libFile();
  const hit = (lib.items || []).find(function (x) { return x.id === id; });
  if (!hit) return { removed: false };
  try { fs.unlinkSync(hit.file); } catch (e) { /* 文件可能已不在 */ }
  lib.items = (lib.items || []).filter(function (x) { return x.id !== id; });
  writeJSON(LIB_FILE, lib);
  return { removed: true, file: hit.file };
}

/** 用系统默认播放器打开 */
export async function openMedia(id, opts) {
  const o = opts || {};
  const lib = libFile();
  const hit = (lib.items || []).find(function (x) { return x.id === id; });
  if (!hit) throw new Error('媒体库里没有这个条目');
  if (!fs.existsSync(hit.file)) throw new Error('文件已不存在：' + hit.file);
  const { spawn } = await import('node:child_process');
  if (o.player) {
    // 用指定播放器（如 mpv.exe）
    spawn(o.player, [hit.file], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } else if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', hit.file], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [hit.file], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [hit.file], { detached: true, stdio: 'ignore' }).unref();
  }
  return { file: hit.file, title: hit.title };
}

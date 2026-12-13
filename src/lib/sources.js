// RSS / Atom 资讯源管理（config/feeds.json）
//
// 设计契约 原则 5：「RSS 源 CRUD 优先于接新源」。
// 背景：Round 1-2 把「领域」做成了可配置，但用户领域只有 GitHub 一条腿——
// 岩土工程从业者要的不是开源项目，是行业资讯，而 sources.json 里 14 个 RSS 源
// 全是科技媒体，一个都不对口。所以这里把 RSS 源从「硬编码数组」升级成「可管理配置」。
//
// 兜底原则（违反即失败）：
//   1. loadFeeds() 永不抛异常：文件缺失 / 损坏 / 结构非法 → 从 sources.json 的 rss 数组推导
//   2. feeds.json 不存在时，把 sources.json 的 14 个源迁进来（builtin: true）并落盘
//   3. 用户把源全删了（feeds: []）时**不会**重新迁移——空配置是合法状态，尊重用户
//   4. 单个源的健康度回写失败不影响采集主流程
import path from 'node:path';
import { CONFIG_DIR, fetchText, hashId, log, readJSON, writeJSON } from './util.js';
import { parseFeed } from './rss.js';

export const FEEDS_FILE = path.join(CONFIG_DIR, 'feeds.json');
export const SOURCES_FILE = path.join(CONFIG_DIR, 'sources.json');
export const FEEDS_VERSION = 1;

/** 单个源的抓取超时（毫秒）。和 collectRSS 保持一致 */
export const FEED_FETCH_TIMEOUT_MS = 18000;
/** /api/feeds/discover 的硬超时：契约要求 10 秒，失败必须给明确原因 */
export const DISCOVER_TIMEOUT_MS = 10000;
/** 常见 feed 路径（用户手里通常只有网站首页） */
export const COMMON_FEED_PATHS = [
  '/feed',
  '/rss',
  '/feed.xml',
  '/atom.xml',
  '/index.xml',
  '/rss.xml',
];

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

/* ------------------------------------------------------------------ */
/* 规范化                                                              */
/* ------------------------------------------------------------------ */

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

/**
 * 把用户粘进来的地址补成合法 URL。
 * 用户经常只粘 `sspai.com/feed`（没有协议头），这里补 https。
 * 返回 '' 表示不合法。
 */
export function normalizeFeedUrl(input) {
  const raw = str(input, 2000);
  if (!raw) return '';
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    // 只补 http(s)，不认 file:// / ftp:// 这类（安全边界）
    candidate = 'https://' + candidate.replace(/^\/+/, '');
  }
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname || u.hostname.indexOf('.') === -1) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function defaultHealth() {
  return {
    lastFetchAt: '',
    lastStatus: 'unknown', // unknown | ok | error
    lastError: '',
    consecutiveFailures: 0,
    itemCount: 0,
  };
}

function toHealth(input) {
  const h = input && typeof input === 'object' ? input : {};
  const fails = Number(h.consecutiveFailures);
  const count = Number(h.itemCount);
  return {
    lastFetchAt: str(h.lastFetchAt, 40),
    lastStatus: h.lastStatus === 'ok' || h.lastStatus === 'error' ? h.lastStatus : 'unknown',
    lastError: str(h.lastError, 300),
    consecutiveFailures: Number.isFinite(fails) && fails > 0 ? Math.min(999, Math.round(fails)) : 0,
    itemCount: Number.isFinite(count) && count > 0 ? Math.round(count) : 0,
  };
}

/**
 * 整理单个源。url 不合法时返回 null（由调用方决定是丢弃还是报错），
 * 其它字段一律给默认值——契约「新增配置项必须有默认值」。
 */
export function sanitizeFeed(input) {
  const f = input && typeof input === 'object' ? input : {};
  const url = normalizeFeedUrl(f.url);
  if (!url) return null;
  const limit = Number(f.limit);
  const weight = Number(f.weight);
  return {
    id: str(f.id, 40) || makeFeedId(url),
    name: str(f.name, 60) || hostOf(url),
    url: url,
    // 归属领域：空串表示「按内容分类」，不写死成某个领域
    domain: str(f.domain, 40),
    enabled: f.enabled !== false,
    // 内置源只能禁用不能删除（与领域规则一致，避免用户清空后「恢复默认」无从谈起）
    builtin: f.builtin === true,
    limit: Number.isFinite(limit) && limit > 0 ? Math.min(MAX_LIMIT, Math.round(limit)) : DEFAULT_LIMIT,
    // 来源权重：沿用 sources.json 的 weight 语义，影响 articleHeat
    weight: Number.isFinite(weight) && weight > 0 ? Math.min(2, weight) : 1,
    addedAt: str(f.addedAt, 40) || new Date().toISOString(),
    health: toHealth(f.health),
  };
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '未命名源';
  }
}

/**
 * 由 URL 生成稳定 id（同一个 URL 永远得到同一个 id，便于前端复现）。
 * 撞车时由调用方加序号，这里只保证「稳定」不保证「唯一」。
 */
export function makeFeedId(url) {
  const u = str(url, 2000);
  return 'f-' + hashId(u).slice(0, 6);
}

function sanitizeFeeds(input) {
  const src = Array.isArray(input) ? input : (input && Array.isArray(input.feeds) ? input.feeds : null);
  if (!src) return null;
  const feeds = [];
  const seenIds = new Set();
  const seenUrls = new Set();
  for (const raw of src) {
    const f = sanitizeFeed(raw);
    if (!f) continue;
    // 同一个 URL 只保留一条：重复添加是最常见的误操作
    const urlKey = f.url.toLowerCase();
    if (seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);
    let id = f.id;
    let n = 2;
    while (seenIds.has(id)) id = (f.id + '-' + n++).slice(0, 40);
    seenIds.add(id);
    f.id = id;
    feeds.push(f);
    if (feeds.length >= 200) break;
  }
  return { version: FEEDS_VERSION, feeds: feeds };
}

/* ------------------------------------------------------------------ */
/* 迁移：从 sources.json 的 rss 数组推导                                */
/* ------------------------------------------------------------------ */

/** 旧 sources.json 的 rss 数组 → feeds 结构（全部标 builtin: true） */
export function migrateFromSources() {
  const legacy = readJSON(SOURCES_FILE, null) || {};
  const rss = Array.isArray(legacy.rss) ? legacy.rss : [];
  const feeds = [];
  for (const r of rss) {
    const f = sanitizeFeed({
      name: r.name,
      url: r.url,
      // 旧字段叫 module，新结构叫 domain
      domain: r.domain || r.module || '',
      enabled: r.enabled !== false,
      builtin: true,
      limit: r.limit,
      weight: r.weight,
    });
    if (f) feeds.push(f);
  }
  return sanitizeFeeds({ feeds: feeds }) || { version: FEEDS_VERSION, feeds: [] };
}

/* ------------------------------------------------------------------ */
/* 读写                                                                */
/* ------------------------------------------------------------------ */

/** 读配置：永不抛异常，文件缺失时自动迁移并落盘 */
export function loadFeeds() {
  let saved = null;
  try {
    saved = readJSON(FEEDS_FILE, null);
  } catch {
    saved = null;
  }
  const cfg = sanitizeFeeds(saved);
  if (cfg) return cfg;

  // 文件不存在 / 损坏：从 sources.json 推导，并尝试落盘（写不了也不影响使用）
  const migrated = migrateFromSources();
  try {
    writeJSON(FEEDS_FILE, migrated);
  } catch {
    /* 落盘失败就用内存里的结果，采集照跑 */
  }
  return migrated;
}

/** 写回配置；格式非法或写盘失败会抛错，由 API 层转成错误响应 */
export function saveFeeds(input) {
  const next = sanitizeFeeds(input);
  if (!next) throw new Error('资讯源配置不合法：需要一个 feeds 数组');
  writeJSON(FEEDS_FILE, next);
  return next;
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

export function getFeed(id) {
  const key = str(id, 40);
  if (!key) return null;
  return loadFeeds().feeds.find(function (f) { return f.id === key; }) || null;
}

/** 启用中的源（采集用） */
export function listEnabledFeeds() {
  return loadFeeds().feeds.filter(function (f) { return f.enabled !== false; });
}

export function addFeed(patch) {
  const cfg = loadFeeds();
  const p = patch && typeof patch === 'object' ? patch : {};
  const base = sanitizeFeed({
    name: p.name,
    url: p.url,
    domain: p.domain,
    enabled: p.enabled,
    limit: p.limit,
    weight: p.weight,
    builtin: false,
  });
  if (!base) throw new Error('资讯源地址不合法：需要一个 http(s) 网址');
  if (cfg.feeds.some(function (f) { return f.url.toLowerCase() === base.url.toLowerCase(); })) {
    throw new Error('这个地址已经添加过了：' + base.url);
  }
  let id = base.id;
  let n = 2;
  while (cfg.feeds.some(function (f) { return f.id === id; })) {
    id = (base.id + '-' + n++).slice(0, 40);
    if (n > 99) throw new Error('无法生成唯一 id，请稍后重试');
  }
  base.id = id;
  base.builtin = false;
  base.addedAt = new Date().toISOString();
  cfg.feeds.push(base);
  saveFeeds(cfg);
  return base;
}

export function updateFeed(id, patch) {
  const cfg = loadFeeds();
  const key = str(id, 40);
  const idx = cfg.feeds.findIndex(function (f) { return f.id === key; });
  if (idx === -1) throw new Error('资讯源不存在：' + key);
  const cur = cfg.feeds[idx];
  const p = patch && typeof patch === 'object' ? patch : {};

  // id / builtin / health 不允许通过 PATCH 改（health 只由采集回写）
  const merged = {
    ...cur,
    ...(p.name != null ? { name: p.name } : {}),
    ...(p.url != null ? { url: p.url } : {}),
    ...(p.domain != null ? { domain: p.domain } : {}),
    ...(p.enabled != null ? { enabled: p.enabled !== false } : {}),
    ...(p.limit != null ? { limit: p.limit } : {}),
    ...(p.weight != null ? { weight: p.weight } : {}),
    id: cur.id,
    builtin: cur.builtin,
  };
  const next = sanitizeFeed(merged);
  if (!next) throw new Error('资讯源地址不合法：需要一个 http(s) 网址');
  if (next.url.toLowerCase() !== cur.url.toLowerCase()
    && cfg.feeds.some(function (f) { return f.id !== cur.id && f.url.toLowerCase() === next.url.toLowerCase(); })) {
    throw new Error('这个地址已经被另一个源占用：' + next.url);
  }
  next.id = cur.id;
  next.builtin = cur.builtin;
  next.addedAt = cur.addedAt;
  next.health = cur.health;
  cfg.feeds[idx] = next;
  saveFeeds(cfg);
  return next;
}

/**
 * 删除源。内置源拒绝删除，只能禁用——
 * 与领域规则一致：避免用户清空后「恢复默认」无从谈起。
 */
export function removeFeed(id) {
  const cfg = loadFeeds();
  const key = str(id, 40);
  const idx = cfg.feeds.findIndex(function (f) { return f.id === key; });
  if (idx === -1) throw new Error('资讯源不存在：' + key);
  const removed = cfg.feeds[idx];
  if (removed.builtin) throw new Error('内置资讯源不能删除，请改用禁用');
  cfg.feeds.splice(idx, 1);
  saveFeeds(cfg);
  return { removed: removed.id, feeds: cfg.feeds };
}

/* ------------------------------------------------------------------ */
/* 健康度回写                                                          */
/* ------------------------------------------------------------------ */

/**
 * 批量回写健康度。results: [{ id, ok, error, itemCount }]
 * 一次写盘，避免每个源都读写一遍文件（14 个源就是 14 次全量读写）。
 * 失败静默：健康度只是辅助信息，写不了不能让采集失败。
 */
export function recordFeedHealth(results) {
  const list = Array.isArray(results) ? results : [];
  if (!list.length) return null;
  try {
    const cfg = loadFeeds();
    const now = new Date().toISOString();
    let touched = false;
    for (const r of list) {
      if (!r || !r.id) continue;
      const f = cfg.feeds.find(function (x) { return x.id === r.id; });
      if (!f) continue;
      touched = true;
      const health = toHealth(f.health);
      health.lastFetchAt = now;
      if (r.ok) {
        health.lastStatus = 'ok';
        health.lastError = '';
        health.consecutiveFailures = 0;
        health.itemCount = Number.isFinite(Number(r.itemCount)) ? Math.max(0, Math.round(Number(r.itemCount))) : 0;
      } else {
        health.lastStatus = 'error';
        health.lastError = str(r.error, 300) || '未知错误';
        health.consecutiveFailures = (health.consecutiveFailures || 0) + 1;
      }
      f.health = health;
    }
    if (touched) saveFeeds(cfg);
    return cfg;
  } catch (e) {
    log('  资讯源健康度回写失败（不影响采集）：' + e.message);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 单源测试                                                            */
/* ------------------------------------------------------------------ */

/**
 * 把异常对象摊平成一句可匹配的文本。
 *
 * 为什么需要它：Node 原生 fetch 的网络错误，`err.message` 永远只有 "fetch failed"，
 * 真正的 DNS / 连接错误码藏在 `err.cause` 里（可能是多层嵌套）。
 * 不解包的话，用户看到的原因就是一句毫无信息量的 "fetch failed"——
 * 而契约明确要求「失败要有明确原因（不是笼统的『失败』）」。
 */
export function flattenError(err) {
  const parts = [];
  let cur = err;
  let depth = 0;
  while (cur && depth < 5) {
    if (typeof cur === 'string') { parts.push(cur); break; }
    if (cur.code) parts.push(String(cur.code));
    if (cur.message) parts.push(String(cur.message));
    // undici 把真实原因放在 cause，同时也有 syscall/hostname 等字段
    if (cur.hostname) parts.push('host=' + cur.hostname);
    cur = cur.cause;
    depth++;
  }
  // 去重但保持顺序
  const seen = new Set();
  return parts.filter(function (p) {
    if (!p || seen.has(p)) return false;
    seen.add(p);
    return true;
  }).join(' / ');
}

/** 把底层异常翻译成「用户能看懂 + 知道下一步做什么」的原因 */
export function explainFetchError(input) {
  const m = typeof input === 'string' ? input : flattenError(input);
  if (/abort|timeout|timed out|ETIMEDOUT/i.test(m)) {
    return { reason: '请求超时（服务器在限定时间内没有响应）', advice: '换个网络环境再试，或者确认这个地址在浏览器里能打开。' };
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) {
    return { reason: '域名解析失败（找不到这个网站）', advice: '检查网址是否拼错，或者这个站点在当前网络下不可访问。' };
  }
  if (/ECONNREFUSED/i.test(m)) {
    return { reason: '连接被拒绝（服务器没有响应这个端口）', advice: '确认地址和端口是否正确，网站是否还在运行。' };
  }
  if (/ECONNRESET|socket hang up|UND_ERR_SOCKET/i.test(m)) {
    return { reason: '连接被服务器中断', advice: '这个站点可能屏蔽了自动抓取，或者需要更长时间，稍后再试。' };
  }
  if (/CERT|certificate|SSL|TLS|self.signed/i.test(m)) {
    return { reason: 'HTTPS 证书有问题', advice: '确认网站证书是否过期；如果站点只支持 http，把地址改成 http:// 再试。' };
  }
  if (/ENETUNREACH|EHOSTUNREACH/i.test(m)) {
    return { reason: '网络不可达（连不上这个地址）', advice: '检查当前网络，或者这个站点是否屏蔽了你的网络。' };
  }
  const http = m.match(/HTTP\s+(\d{3})/i);
  if (http) {
    const code = Number(http[1]);
    if (code === 401 || code === 403) {
      return { reason: '服务器拒绝访问（HTTP ' + code + '）', advice: '这个源可能需要登录或屏蔽了自动抓取，换一个公开源试试。' };
    }
    if (code === 404) {
      return { reason: '这个地址不存在（HTTP 404）', advice: '地址可能已经变了。试试用「自动发现」从网站首页重新找。' };
    }
    if (code === 429) {
      return { reason: '请求太频繁被限流（HTTP 429）', advice: '过几分钟再试，或者把这个源的抓取上限调低。' };
    }
    if (code >= 500) {
      return { reason: '对方服务器出错（HTTP ' + code + '）', advice: '这是对方站点的问题，稍后再试或先禁用它。' };
    }
    return { reason: '服务器返回 HTTP ' + code, advice: '确认这个地址是不是一个 RSS/Atom 地址。' };
  }
  if (/fetch failed/i.test(m)) {
    return { reason: '连不上这个地址（网络层失败）', advice: '确认网址能在浏览器里打开；如果网站正常，可能是当前网络限制了访问。' };
  }
  return { reason: m || '未知错误', advice: '确认地址能在浏览器里打开，并且返回的是 RSS/Atom 内容。' };
}

/**
 * 测试一个源能不能拉通。
 * 返回结构固定（前端可以直接渲染），失败不抛异常。
 */
export async function testFeedUrl(url, opts) {
  const o = opts || {};
  const target = normalizeFeedUrl(url);
  const started = Date.now();
  if (!target) {
    return {
      ok: false, url: str(url, 2000), ms: 0, itemCount: 0, sample: [],
      reason: '地址不合法（需要一个 http 或 https 网址）',
      advice: '把网站首页地址粘进来，例如 https://example.com',
    };
  }
  const timeout = Math.min(Math.max(Number(o.timeoutMs) || FEED_FETCH_TIMEOUT_MS, 1000), FEED_FETCH_TIMEOUT_MS);
  try {
    const xml = await fetchText(target, { timeout: timeout, retries: 0 });
    const items = parseFeed(xml, { name: o.name || hostOf(target) });
    const ms = Date.now() - started;
    if (!items.length) {
      // 拉通了但不是 feed：给出明确原因，而不是笼统的「失败」
      const head = String(xml).trim().slice(0, 200).toLowerCase();
      const looksHtml = /^<!doctype html|^<html/i.test(head);
      return {
        ok: false, url: target, ms: ms, itemCount: 0, sample: [],
        reason: looksHtml
          ? '这个地址返回的是网页，不是 RSS/Atom'
          : '这个地址能打开，但里面没有可识别的条目',
        advice: looksHtml
          ? '试试用「自动发现」：粘网站首页地址，系统会自动找它背后的订阅地址。'
          : '确认这个地址是一个有效的 RSS/Atom 订阅地址。',
      };
    }
    return {
      ok: true, url: target, ms: ms, itemCount: items.length,
      sample: items.slice(0, 3).map(function (it) {
        return { title: str(it.title, 120), url: it.url, publishedAt: it.publishedAt || '' };
      }),
      reason: '', advice: '',
    };
  } catch (e) {
    const ex = explainFetchError(e);
    return {
      ok: false, url: target, ms: Date.now() - started, itemCount: 0, sample: [],
      reason: ex.reason, advice: ex.advice,
    };
  }
}

/** 测试已保存的源，并把结果回写健康度（用户点「立即测试」时看到的就是最新状态） */
export async function testFeed(id) {
  const feed = getFeed(id);
  if (!feed) throw new Error('资讯源不存在：' + str(id, 40));
  const r = await testFeedUrl(feed.url, { name: feed.name });
  recordFeedHealth([{ id: feed.id, ok: r.ok, error: r.reason, itemCount: r.itemCount }]);
  return { ...r, id: feed.id, name: feed.name };
}

/* ------------------------------------------------------------------ */
/* Feed 发现                                                           */
/* ------------------------------------------------------------------ */

/** 内容看起来是不是一个 feed（契约要求：URL 本身就是 feed 时直接返回它） */
export function looksLikeFeed(text) {
  const head = String(text || '').trim().slice(0, 600).toLowerCase();
  if (!head) return false;
  if (head.startsWith('<?xml')) {
    // <?xml 只是 XML 声明，还要看根元素是不是 rss/feed
    return /<rss[\s>]|<feed[\s>]|<rdf:rdf[\s>]/.test(String(text).toLowerCase());
  }
  return head.startsWith('<rss') || head.startsWith('<feed') || /<rss[\s>]/.test(head) || /<feed[\s>]/.test(head);
}

/** 从 feed XML 里取标题与类型 */
function feedMetaOf(xml, fallbackTitle) {
  const text = String(xml || '');
  const lower = text.toLowerCase();
  const type = /<feed[\s>]/.test(lower) ? 'atom' : 'rss';
  // <channel><title> 或 atom 的 <title>
  const m = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = m && m[1]
    ? String(m[1]).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  return { type: type, title: title || fallbackTitle || '' };
}

/**
 * 从 HTML 里找 <link rel="alternate" type="application/rss+xml|atom+xml" href="...">
 * 返回 [{ href, title, type }]（href 可能是相对路径，由调用方补全）
 */
export function extractFeedLinks(html, baseUrl) {
  const out = [];
  const text = String(html || '');
  const linkRe = /<link\b[^>]*>/gi;
  let m;
  while ((m = linkRe.exec(text))) {
    const tag = m[0];
    const typeM = tag.match(/type\s*=\s*["']([^"']+)["']/i);
    if (!typeM) continue;
    const type = typeM[1].toLowerCase();
    if (!/application\/(rss|atom)\+xml/.test(type)) continue;
    const hrefM = tag.match(/href\s*=\s*["']([^"']+)["']/i);
    if (!hrefM) continue;
    const relM = tag.match(/rel\s*=\s*["']([^"']+)["']/i);
    // rel 可以缺省（部分站点不写），但写了就必须含 alternate
    if (relM && !/alternate/i.test(relM[1])) continue;
    const titleM = tag.match(/title\s*=\s*["']([^"']*)["']/i);
    const absolute = resolveUrl(hrefM[1], baseUrl);
    if (!absolute) continue;
    if (out.some(function (x) { return x.url === absolute; })) continue;
    out.push({
      url: absolute,
      title: (titleM && titleM[1] ? decodeEntities(titleM[1]) : '') || '',
      type: /atom/.test(type) ? 'atom' : 'rss',
      from: 'html-link',
    });
  }
  return out;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}

function resolveUrl(href, baseUrl) {
  const h = str(href, 2000);
  if (!h) return '';
  try {
    const u = new URL(h, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

/** 网站首页 → 常见 feed 路径候选 */
export function commonPathCandidates(baseUrl) {
  let origin = '';
  try {
    const u = new URL(baseUrl);
    origin = u.origin;
  } catch {
    return [];
  }
  const out = [];
  for (const p of COMMON_FEED_PATHS) {
    const url = origin + p;
    if (!out.some(function (x) { return x.url === url; })) {
      out.push({ url: url, title: '', type: 'unknown', from: 'probe' });
    }
  }
  return out;
}

/**
 * 给一个网址，自动发现 RSS/Atom feed。
 *
 * 流程（契约要求，顺序不能乱）：
 *   1. 拉 HTML
 *   2. 找 <link rel="alternate" type="application/rss+xml|atom+xml">
 *   3. 常见路径探测 /feed /rss /feed.xml /atom.xml /index.xml /rss.xml
 *   4. URL 本身就是 feed（内容以 <?xml 或 <rss 开头）→ 直接返回它
 *   5. 返回候选列表让用户选
 *
 * 超时 10 秒硬限制。超时后**已拿到的候选照样返回**（部分成功好过全失败），
 * 并在 note 里说明「还有探测没跑完」。失败一定有具体原因，不是笼统的「失败」。
 */
export async function discoverFeeds(inputUrl, opts) {
  const o = opts || {};
  const budgetMs = Math.min(Math.max(Number(o.timeoutMs) || DISCOVER_TIMEOUT_MS, 2000), DISCOVER_TIMEOUT_MS);
  const deadline = Date.now() + budgetMs;
  const remaining = function () { return Math.max(0, deadline - Date.now()); };

  const target = normalizeFeedUrl(inputUrl);
  if (!target) {
    return {
      ok: false, input: str(inputUrl, 2000), url: '', candidates: [], note: '',
      reason: '地址不合法（需要一个 http 或 https 网址）',
      advice: '粘贴网站首页地址，例如 https://sspai.com',
      elapsedMs: 0,
    };
  }

  const started = Date.now();
  const candidates = [];
  const pushCandidate = function (c) {
    if (!c || !c.url) return;
    if (candidates.some(function (x) { return x.url === c.url; })) return;
    candidates.push(c);
  };

  // ---- 第 1 步：拉目标地址 ----
  let body = '';
  let fetchError = null;
  try {
    body = await fetchText(target, { timeout: Math.max(1200, Math.min(7000, remaining())), retries: 0 });
  } catch (e) {
    fetchError = e;
  }

  // ---- 第 4 步（先判断）：URL 本身就是 feed ----
  if (!fetchError && looksLikeFeed(body)) {
    const meta = feedMetaOf(body, hostOf(target));
    const parsed = parseFeed(body, { name: meta.title || hostOf(target) });
    return {
      ok: true,
      input: str(inputUrl, 2000),
      url: target,
      candidates: [{
        url: target, title: meta.title || hostOf(target), type: meta.type,
        itemCount: parsed.length, from: 'self',
      }],
      note: '这个地址本身就是订阅源，直接添加即可。',
      reason: '', advice: '',
      elapsedMs: Date.now() - started,
    };
  }

  // ---- 第 2 步：从 HTML 里找 <link rel=alternate> ----
  let pageTitle = '';
  if (!fetchError && body) {
    const t = String(body).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (t && t[1]) pageTitle = decodeEntities(t[1]).replace(/\s+/g, ' ').trim().slice(0, 120);
    for (const c of extractFeedLinks(body, target)) {
      pushCandidate({ ...c, title: c.title || pageTitle || hostOf(target) });
    }
  }

  // ---- 第 3 步：常见路径探测（只在还没找到候选时做，省时间也省对方的流量）----
  let probed = 0;
  if (!candidates.length && remaining() > 800) {
    const probes = commonPathCandidates(target);
    const perProbe = Math.max(900, Math.min(3000, Math.floor(remaining() / Math.min(probes.length, 4))));
    const results = await Promise.all(probes.map(async function (c) {
      if (remaining() < 500) return null;
      try {
        const xml = await fetchText(c.url, { timeout: Math.min(perProbe, remaining()), retries: 0 });
        if (!looksLikeFeed(xml)) return null;
        const meta = feedMetaOf(xml, pageTitle || hostOf(c.url));
        const parsed = parseFeed(xml, { name: meta.title || hostOf(c.url) });
        probed++;
        return {
          url: c.url,
          title: meta.title || pageTitle || hostOf(c.url),
          type: meta.type,
          itemCount: parsed.length,
          from: 'probe',
        };
      } catch {
        return null;
      }
    }));
    for (const r of results) if (r) pushCandidate(r);
  }

  // ---- 补充：给没有条数的候选做一次轻量校验（有剩余时间才做）----
  if (candidates.length && remaining() > 1200) {
    const need = candidates.filter(function (c) { return c.itemCount == null; }).slice(0, 5);
    await Promise.all(need.map(async function (c) {
      if (remaining() < 600) return;
      try {
        const xml = await fetchText(c.url, { timeout: Math.min(2500, remaining()), retries: 0 });
        if (!looksLikeFeed(xml)) {
          c.itemCount = 0;
          c.verified = false;
          c.note = '这个地址能打开，但内容不像订阅源';
          return;
        }
        const parsed = parseFeed(xml, { name: c.title });
        c.itemCount = parsed.length;
        c.verified = true;
        if (!c.title) {
          const meta = feedMetaOf(xml, '');
          if (meta.title) c.title = meta.title;
          if (meta.type) c.type = meta.type;
        }
      } catch {
        c.itemCount = 0;
        c.verified = false;
        c.note = '这个地址打不开，可能已失效';
      }
    }));
  }

  // ---- 组装结果 ----
  if (!candidates.length) {
    if (fetchError) {
      const ex = explainFetchError(fetchError);
      return {
        ok: false, input: str(inputUrl, 2000), url: target, candidates: [],
        note: '',
        reason: ex.reason, advice: ex.advice + '（也可以直接把这个网站的订阅地址填进来）',
        elapsedMs: Date.now() - started,
      };
    }
    return {
      ok: false, input: str(inputUrl, 2000), url: target, candidates: [],
      note: '',
      reason: '这个网站没有暴露 RSS/Atom 订阅地址',
      advice: '常见路径（/feed、/rss、/feed.xml 等）都没有找到。'
        + '如果知道订阅地址，可以直接填；也可以换一个提供 RSS 的站点。',
      elapsedMs: Date.now() - started,
    };
  }

  const note = probed > 0
    ? '页面上没有声明订阅地址，下面的候选是从常见路径探测出来的。'
    : (candidates.length > 1
      ? '找到 ' + candidates.length + ' 个订阅地址，选一个添加即可。'
      : '找到 1 个订阅地址，确认后即可添加。');

  return {
    ok: true,
    input: str(inputUrl, 2000),
    url: target,
    pageTitle: pageTitle,
    candidates: candidates,
    note: note,
    reason: '', advice: '',
    elapsedMs: Date.now() - started,
  };
}

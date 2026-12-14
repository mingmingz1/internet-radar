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
    // 失败分类（Round 5）：blocked / ratelimit / notfound / server / timeout /
    // dns / network / tls / nofeed / other。老数据没有这个字段 → 空串，前端自动退回正则。
    lastErrorKind: str(h.lastErrorKind, 20),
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
  // 多领域归属（Round 4 C2）：同一个 URL 可能同时对口多个领域
  // （ScienceDaily 地球科学被 earth / water / gis 三家共享）。
  // 用数组存，而不是复制多份源——复制会让同一条内容被抓两次、进两个领域各一遍。
  // domain 是「主归属」，domains 是完整归属集合；domains 为空时等价于 [domain]。
  const domainList = [];
  for (const d of (Array.isArray(f.domains) ? f.domains : [])) {
    const s = str(d, 40);
    if (s && domainList.indexOf(s) === -1) domainList.push(s);
  }
  const primary = str(f.domain, 40);
  if (primary && domainList.indexOf(primary) === -1) domainList.unshift(primary);
  return {
    id: str(f.id, 40) || makeFeedId(url),
    name: str(f.name, 60) || hostOf(url),
    url: url,
    // 归属领域：空串表示「按内容分类」，不写死成某个领域
    domain: primary || (domainList[0] || ''),
    domains: domainList,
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

/** 一个源归属的全部领域 id（永远返回数组，不会 undefined） */
export function domainsOfFeed(feed) {
  const f = feed && typeof feed === 'object' ? feed : {};
  const list = Array.isArray(f.domains) ? f.domains.filter(Boolean) : [];
  if (f.domain && list.indexOf(f.domain) === -1) return [f.domain].concat(list);
  return list.length ? list : (f.domain ? [f.domain] : []);
}

/** 这个源是否归属于某领域 */
export function feedBelongsTo(feed, domainId) {
  const id = str(domainId, 40);
  if (!id) return false;
  return domainsOfFeed(feed).indexOf(id) !== -1;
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

/**
 * 读配置：永不抛异常，文件缺失时自动迁移并落盘。
 *
 * 返回的对象额外带两个状态字段（下划线前缀表示「元信息，不是配置内容」）：
 *   _source        'file'   = 读到了有效配置文件（哪怕 feeds 是空数组）
 *                  'legacy' = 文件缺失 / 损坏，从 sources.json 推导出来的
 *   _configExists  feeds.json 是否存在且结构可解析
 *
 * 为什么需要区分：`feeds: []`（用户把源全删了）和「文件不存在」是两件完全不同的事。
 * 前者是用户的明确意图，必须尊重；后者才该兜底。曾经因为不区分，
 * 用户把 14 个源全禁用后采集仍抓回全部 14 个，「禁用」开关在最需要它的场景下失效。
 */
export function loadFeedsDetailed() {
  let saved = null;
  let readable = false;
  try {
    saved = readJSON(FEEDS_FILE, null);
    // readJSON 失败返回 null；结构合法（有 feeds 数组）才算「读到了配置」
    readable = !!(saved && Array.isArray(saved.feeds));
  } catch {
    readable = false;
  }
  const cfg = sanitizeFeeds(saved);
  if (cfg) {
    return { ...cfg, _source: 'file', _configExists: readable };
  }

  // 文件不存在 / 损坏 / 结构非法：从 sources.json 推导，并尝试落盘
  const migrated = migrateFromSources();
  try {
    writeJSON(FEEDS_FILE, migrated);
  } catch {
    /* 落盘失败就用内存里的结果，采集照跑 */
  }
  return { ...migrated, _source: 'legacy', _configExists: false };
}

/** 读配置（不带元信息，供 API 层直接用） */
export function loadFeeds() {
  const d = loadFeedsDetailed();
  return { version: d.version, feeds: d.feeds };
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
    domains: p.domains,
    enabled: p.enabled,
    limit: p.limit,
    weight: p.weight,
    builtin: false,
  });
  if (!base) throw new Error('资讯源地址不合法：需要一个 http(s) 网址');

  // 同一个 URL 已经存在（Round 4 C2 修正）。
  //
  // 原来的行为是直接抛「这个地址已经添加过了」，后果：
  //   「岩土工程」订阅了 ScienceDaily 地球科学 →「边坡监测」再订阅同一个 URL
  //   → 抛错 → apply 归到 skipped → 但 B 领域名下其实一个源都没有，
  //   前端还把三个源显示成「已订阅」。用户以为订上了，日报里一条都收不到。
  //
  // 现在分三种情况：
  //   ① 已存在且已归属该领域 → 抛「本领域已订阅」，由 apply 归到 skipped（合理跳过）
  //   ② 已存在但归属别的领域 → **把目标领域追加进 domains**（多领域归属），
  //      不复制源、不重复抓取，两个领域都能收到同一批条目
  //   ③ 已存在且没有归属（domain 为空，按内容分类）→ 同样追加，让用户的选择生效
  const existing = cfg.feeds.find(function (f) {
    return f.url.toLowerCase() === base.url.toLowerCase();
  });
  if (existing) {
    const want = base.domain || (base.domains[0] || '');
    const owned = domainsOfFeed(existing);
    if (want && owned.indexOf(want) !== -1) {
      throw new Error('这个地址已经添加过了：' + base.url);
    }
    if (want) {
      existing.domains = owned.concat([want]);
      // 原本没有主归属时，把新领域设为主归属，卡片计数才能对上
      if (!existing.domain) existing.domain = want;
      saveFeeds(cfg);
      return { ...existing, sharedWith: owned.slice() };
    }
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

/**
 * 把某个源「共享」给另一个领域（不复制、不重复抓取）。
 * 用于领域推荐源：同一个 URL 被多个映射引用时，两个领域都该收到它的内容。
 * 返回 { shared: boolean, feed, alreadyOwned: boolean }
 */
export function shareFeedWithDomain(url, domainId) {
  const key = str(domainId, 40);
  const u = normalizeFeedUrl(url);
  if (!key) throw new Error('领域 id 不能为空');
  if (!u) throw new Error('资讯源地址不合法：需要一个 http(s) 网址');
  const cfg = loadFeeds();
  const feed = cfg.feeds.find(function (f) { return f.url.toLowerCase() === u.toLowerCase(); });
  if (!feed) throw new Error('资讯源不存在：' + u);
  const owned = domainsOfFeed(feed);
  if (owned.indexOf(key) !== -1) return { shared: false, alreadyOwned: true, feed: feed };
  feed.domains = owned.concat([key]);
  if (!feed.domain) feed.domain = key;
  saveFeeds(cfg);
  return { shared: true, alreadyOwned: false, feed: feed };
}

export function updateFeed(id, patch) {
  const cfg = loadFeeds();
  const key = str(id, 40);
  const idx = cfg.feeds.findIndex(function (f) { return f.id === key; });
  if (idx === -1) throw new Error('资讯源不存在：' + key);
  const cur = cfg.feeds[idx];
  const p = patch && typeof patch === 'object' ? patch : {};

  // 内置源锁 URL：内置源「只能禁用不能删除」的保护，如果 URL 能被改掉就形同虚设——
  // 用户一旦把地址改成别的，原始地址就永久丢失，而且没有任何恢复路径。
  // 所以 builtin 源只允许改 name / enabled / limit / weight / domain。
  if (cur.builtin && p.url != null && normalizeFeedUrl(p.url) !== cur.url) {
    throw new Error('内置资讯源不能修改地址（只能改名或禁用）。如需换源，请新增一个自定义源。');
  }

  // id / builtin / health 不允许通过 PATCH 改（health 只由采集回写）
  const merged = {
    ...cur,
    ...(p.name != null ? { name: p.name } : {}),
    ...(p.url != null ? { url: p.url } : {}),
    // 改主归属 domain 时，domains 集合要跟着重置——否则旧的共享归属会残留，
    // 用户把源从 A 改到 B，A 却依然在「N 个资讯源」里（数据与界面不一致）。
    // 显式传 domains 时以调用方为准（用于手工维护多领域归属）。
    ...(p.domains != null
      ? { domains: p.domains }
      : (p.domain != null ? { domains: p.domain ? [str(p.domain, 40)] : [] } : {})),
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
 * 恢复内置源的出厂默认值（方案 B）。
 *
 * 用途：内置源被改名 / 改了归属领域 / 抓取上限之后，用户需要一个回到原状的路径。
 * 与 migrateFromSources 的区别：
 *   - 只动 builtin 源，用户自建源原样保留
 *   - 保留用户的「启用/禁用」选择（禁用是用户的明确意图，不该被恢复默认冲掉）
 *   - 按 URL 匹配旧记录，把 id 和 health 续上，避免健康度历史被清空
 *
 * @returns {{ restored: number, added: number, removed: number, feeds: object[] }}
 */
export function restoreBuiltinFeeds() {
  const cfg = loadFeeds();
  const pristine = migrateFromSources();
  const byUrl = new Map();
  for (const f of cfg.feeds) byUrl.set(f.url.toLowerCase(), f);

  const kept = [];
  let restored = 0;
  let added = 0;

  // 1) 内置源：用出厂值覆盖可变字段，但保留 enabled（用户意图）与 health（历史）
  const seenUrls = new Set();
  for (const p of pristine.feeds) {
    const key = p.url.toLowerCase();
    seenUrls.add(key);
    const old = byUrl.get(key);
    if (old) {
      const changed = old.name !== p.name
        || old.domain !== p.domain
        || old.limit !== p.limit
        || old.weight !== p.weight
        || old.id !== p.id;
      if (changed) restored++;
      kept.push({
        ...p,
        id: p.id,
        builtin: true,
        // 用户之前显式禁用过就保持禁用
        enabled: old.enabled !== false,
        addedAt: old.addedAt || p.addedAt,
        health: old.health || p.health,
      });
    } else {
      // 用户删掉的（理论上 builtin 删不掉，但历史上可能被改过 URL）→ 补回来
      added++;
      kept.push(p);
    }
  }

  // 2) 用户自建源：原样保留（包括那些把内置源 URL 改走的记录，它们已是 builtin:false 之外的独立条目）
  for (const f of cfg.feeds) {
    if (f.builtin && !seenUrls.has(f.url.toLowerCase())) continue; // 被替换掉的旧内置条目
    if (!f.builtin) kept.push(f);
  }

  const next = sanitizeFeeds({ feeds: kept }) || { version: FEEDS_VERSION, feeds: [] };
  saveFeeds(next);
  return { restored: restored, added: added, feeds: next.feeds };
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
        // Round 5：把失败分类也存下来。前端「重新验证全部」的报告和单源建议
        // 都要按 kind 给不同的下一步，光有中文 reason 得靠正则猜，文案一改就静默失效。
        health.lastErrorKind = str(r.kind, 20);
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

/**
 * 把底层异常翻译成「用户能看懂 + 知道下一步做什么」的原因。
 *
 * Round 5 补强（契约 4.5）：每种失败都必须有**下一步**，不能停在「失败了」。
 * 返回的 `kind` 是稳定的机器可读分类，前端据此选图标/文案，不用正则猜中文。
 *   blocked   反爬（403/401）
 *   ratelimit 限流（429）
 *   notfound  地址不存在（404）
 *   server    对方服务器出错（5xx）
 *   timeout   超时
 *   dns       域名解析失败
 *   network   连不上（含连接被拒 / 被重置 / 网络不可达）
 *   tls       证书问题
 *   other     其它
 *
 * ⚠️ reason 的措辞被 Round 3 回归断言锁定（/拒绝|403/、/不存在|404/、
 * /限流|429/、/服务器|500/、/超时/、/域名解析|找不到/、/连不上|网络/），
 * 改文案时必须同步跑 verify-round3.mjs。
 */
export function explainFetchError(input) {
  const m = typeof input === 'string' ? input : flattenError(input);
  if (/abort|timeout|timed out|ETIMEDOUT/i.test(m)) {
    return {
      kind: 'timeout',
      reason: '请求超时（服务器在限定时间内没有响应）',
      advice: '换个网络环境再试，或者确认这个地址在浏览器里能打开。'
        + '如果浏览器能打开而这里超时，多半是对方限制了自动抓取，可以手动找到订阅地址直接填。',
    };
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) {
    return {
      kind: 'dns',
      reason: '域名解析失败（找不到这个网站）',
      advice: '检查网址是否拼错，或者这个站点在当前网络下不可访问。'
        + '先确认域名本身存在——拼错的域名和已下线的站点，表现是一样的。',
    };
  }
  if (/ECONNREFUSED/i.test(m)) {
    return {
      kind: 'network',
      reason: '连接被拒绝（服务器没有响应这个端口）',
      advice: '确认地址和端口是否正确，网站是否还在运行。'
        + '如果这是 http 地址，试试改成 https（或反过来）。',
    };
  }
  if (/ECONNRESET|socket hang up|UND_ERR_SOCKET/i.test(m)) {
    return {
      kind: 'network',
      reason: '连接被服务器中断',
      advice: '这个站点可能屏蔽了自动抓取，或者需要更长时间，稍后再试。'
        + '也可以直接在浏览器里打开它的「新闻」或「博客」页面，从页面上找订阅入口。',
    };
  }
  if (/CERT|certificate|SSL|TLS|self.signed/i.test(m)) {
    return {
      kind: 'tls',
      reason: 'HTTPS 证书有问题',
      advice: '确认网站证书是否过期；如果站点只支持 http，把地址改成 http:// 再试。',
    };
  }
  if (/ENETUNREACH|EHOSTUNREACH/i.test(m)) {
    return {
      kind: 'network',
      reason: '网络不可达（连不上这个地址）',
      advice: '检查当前网络，或者这个站点是否屏蔽了你的网络。'
        + '换一个同类站点通常比继续排查更快。',
    };
  }
  const http = m.match(/HTTP\s+(\d{3})/i);
  if (http) {
    const code = Number(http[1]);
    if (code === 401 || code === 403) {
      return {
        kind: 'blocked',
        reason: '服务器拒绝访问（HTTP ' + code + '）',
        // 契约 4.5 明确要求：反爬必须给出「手动搜索 RSS」这条出路，
        // 而不是让用户反复重试一个永远不会成功的地址。
        advice: '这个网站拒绝自动访问（反爬），不是你的配置错了。'
          + '可以手动搜索「网站名 + RSS」找到它的订阅地址，粘贴进来直接添加；'
          + '或者换一个同类站点。',
      };
    }
    if (code === 404) {
      return {
        kind: 'notfound',
        reason: '这个地址不存在（HTTP 404）',
        advice: '网址可能拼错了，或者这个页面已经搬家。'
          + '检查一下拼写；如果域名本身是对的，试试它的首页地址，让系统重新找订阅入口。',
      };
    }
    if (code === 429) {
      return {
        kind: 'ratelimit',
        reason: '请求太频繁被限流（HTTP 429）',
        advice: '对方在限流，不是地址错了。过几分钟再试；'
          + '如果反复被限流，可以手动搜索「网站名 + RSS」拿到订阅地址直接填，减少探测请求。',
      };
    }
    if (code >= 500) {
      return {
        kind: 'server',
        reason: '对方服务器出错（HTTP ' + code + '）',
        advice: '这是对方站点的问题，不是你的配置。稍后再试，或者先换一个同类站点。',
      };
    }
    return {
      kind: 'other',
      reason: '服务器返回 HTTP ' + code,
      advice: '确认这个地址是不是一个 RSS/Atom 地址。'
        + '不确定的话，粘网站首页地址让系统自动找订阅入口。',
    };
  }
  if (/fetch failed/i.test(m)) {
    return {
      kind: 'network',
      reason: '连不上这个地址（网络层失败）',
      advice: '确认网址能在浏览器里打开；如果网站正常，可能是当前网络限制了访问。'
        + '也可以手动搜索「网站名 + RSS」找到订阅地址直接填。',
    };
  }
  return {
    kind: 'other',
    reason: m || '未知错误',
    advice: '确认地址能在浏览器里打开，并且返回的是 RSS/Atom 内容。'
      + '不确定订阅地址时，粘网站首页让系统自动找。',
  };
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
      kind: 'invalid',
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
        kind: 'nofeed',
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
      reason: '', advice: '', kind: '',
    };
  } catch (e) {
    const ex = explainFetchError(e);
    return {
      ok: false, url: target, ms: Date.now() - started, itemCount: 0, sample: [],
      kind: ex.kind || 'other',
      reason: ex.reason, advice: ex.advice,
    };
  }
}

/** 测试已保存的源，并把结果回写健康度（用户点「立即测试」时看到的就是最新状态） */
export async function testFeed(id) {
  const feed = getFeed(id);
  if (!feed) throw new Error('资讯源不存在：' + str(id, 40));
  const r = await testFeedUrl(feed.url, { name: feed.name });
  recordFeedHealth([{ id: feed.id, ok: r.ok, error: r.reason, kind: r.kind, itemCount: r.itemCount }]);
  return { ...r, id: feed.id, name: feed.name };
}

/* ------------------------------------------------------------------ */
/* 源健康度总览（Round 5）                                              */
/* ------------------------------------------------------------------ */

/**
 * 把一堆源聚合成「N 个源 · X 正常 · Y 失败 · Z 未知」。
 *
 * 口径必须写死在代码里、并由测试锁定，否则前端和后端各算一套，
 * 用户看到的总数与点进去筛选出的行数对不上（Round 4 的 feedCount 就踩过）。
 *
 * 分类规则（互斥，且只统计启用中的源——禁用是用户的明确意图，不算「坏」）：
 *   failing   consecutiveFailures > 0 或 lastStatus === 'error'
 *   ok        lastStatus === 'ok'
 *   unknown   其余（还没抓过 / 从没测试过）
 *   disabled  用户显式禁用（单独计数，不参与「好/坏」判定）
 *
 * @returns {{ total, enabled, ok, failing, unknown, disabled, statusOf }}
 */
export function healthOverview(feeds) {
  const list = Array.isArray(feeds) ? feeds : loadFeeds().feeds;
  let ok = 0;
  let failing = 0;
  let unknown = 0;
  let disabled = 0;
  // id → 'ok' | 'failing' | 'unknown' | 'disabled'，前端筛选用，避免两端各写一套规则
  const statusOf = {};
  for (const f of list) {
    const h = f.health && typeof f.health === 'object' ? f.health : {};
    let state;
    if (f.enabled === false) {
      state = 'disabled';
      disabled++;
    } else if ((Number(h.consecutiveFailures) || 0) > 0 || h.lastStatus === 'error') {
      state = 'failing';
      failing++;
    } else if (h.lastStatus === 'ok') {
      state = 'ok';
      ok++;
    } else {
      state = 'unknown';
      unknown++;
    }
    if (f.id) statusOf[f.id] = state;
  }
  return {
    total: list.length,
    // 启用中的源数：好 + 坏 + 未知，就是用户点「重新验证全部」会验的那批
    enabled: ok + failing + unknown,
    ok: ok,
    failing: failing,
    unknown: unknown,
    disabled: disabled,
    statusOf: statusOf,
  };
}

/**
 * 批量重新验证一批源（「重新验证全部」按钮）。
 *
 * 与 testFeed 的区别：不抛异常、限并发、超时更短，并且**一次写盘**。
 * 15 个源串行测试要 15×18 秒，用户会以为卡死；这里用并发池压到 4-6 秒。
 *
 * @param {object} opts { ids: string[]（缺省=全部启用中的源）, concurrency, timeoutMs, max }
 * @returns {{ checkedAt, total, ok, failing, results:[{id,name,url,ok,itemCount,ms,reason,kind}] }}
 */
export async function verifyAllFeeds(opts) {
  const o = opts || {};
  const cfg = loadFeeds();
  const wanted = Array.isArray(o.ids) && o.ids.length
    ? new Set(o.ids.map(function (x) { return str(x, 40); }))
    : null;
  // 上限 60：再多就是配置出问题了，不能因为按钮点一下就把用户网络打满
  const max = Math.min(Math.max(Number(o.max) || 60, 1), 60);
  const timeout = Math.min(Math.max(Number(o.timeoutMs) || FEED_FETCH_TIMEOUT_MS, 3000), FEED_FETCH_TIMEOUT_MS);
  const concurrency = Math.min(Math.max(Number(o.concurrency) || 6, 1), 8);

  const targets = cfg.feeds
    .filter(function (f) { return f.enabled !== false; })
    .filter(function (f) { return !wanted || wanted.has(f.id); })
    .slice(0, max);

  const results = [];
  let cursor = 0;
  const worker = async function () {
    while (cursor < targets.length) {
      const f = targets[cursor++];
      const started = Date.now();
      // 单源失败绝不能中断整批：一个 403 不该让后面的源都显示「未知」
      try {
        const r = await testFeedUrl(f.url, { name: f.name, timeoutMs: timeout });
        results.push({
          id: f.id, name: f.name, url: f.url,
          ok: r.ok, itemCount: r.itemCount, ms: r.ms,
          reason: r.reason || '',
          kind: r.ok ? '' : (r.kind || 'other'),
        });
      } catch (e) {
        const ex = explainFetchError(e);
        results.push({
          id: f.id, name: f.name, url: f.url,
          ok: false, itemCount: 0, ms: Date.now() - started,
          reason: ex.reason, kind: ex.kind || 'other',
        });
      }
    }
  };
  const runners = [];
  for (let i = 0; i < Math.min(concurrency, targets.length); i++) runners.push(worker());
  await Promise.all(runners);

  // 顺序与列表一致，前端不用二次排序
  const order = new Map(cfg.feeds.map(function (f, i) { return [f.id, i]; }));
  results.sort(function (a, b) { return (order.get(a.id) || 0) - (order.get(b.id) || 0); });

  recordFeedHealth(results.map(function (r) {
    return { id: r.id, ok: r.ok, error: r.reason, kind: r.kind, itemCount: r.itemCount };
  }));

  const okCount = results.filter(function (r) { return r.ok; }).length;
  return {
    checkedAt: new Date().toISOString(),
    total: results.length,
    ok: okCount,
    failing: results.length - okCount,
    results: results,
  };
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
 * 从首页 HTML 里提取「频道页前缀」（D2）。
 *
 * 背景：oschina.net 首页没有订阅源，但 oschina.net/news 有（/news/rss 有 50 条）。
 * 门户型站点普遍如此——首页是导航，真内容在频道页。
 *
 * 做法：扫所有内链，取第一段路径（/news/xxx → /news），过滤掉明显不是频道的
 * （文章详情、静态资源、太长的、带 id 的），按出现次数排序——首页链接最多的频道
 * 通常就是主频道。
 */
export function channelPrefixesOf(html, baseUrl) {
  const s = String(html || '');
  if (!s) return [];
  let origin = '';
  try { origin = new URL(baseUrl).origin; } catch { return []; }

  const counts = new Map();
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
  let m;
  let guard = 0;
  while ((m = re.exec(s)) !== null && guard++ < 4000) {
    const raw = m[1];
    if (!raw || /^(#|javascript:|mailto:|tel:)/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, origin); } catch { continue; }
    if (u.origin !== origin) continue;                    // 只探本站
    const seg = u.pathname.split('/').filter(Boolean)[0];
    if (!seg) continue;                                   // 根路径不算频道
    if (seg.length < 2 || seg.length > 24) continue;      // 太长的是文章 slug
    if (/^\d+$/.test(seg)) continue;                      // 纯数字是 id
    if (/\.(html?|php|xml|json|png|jpe?g|gif|svg|css|js|ico|pdf|zip)$/i.test(seg)) continue;
    if (/^(login|logout|signup|register|signin|search|user|users|account|about|contact|privacy|terms|help|faq|download|downloads|static|assets|images|img|css|js|api|rss|feed)$/i.test(seg)) continue;
    if (seg.length > 3 && /[-_]\d{3,}$/.test(seg)) continue; // 带长 id 后缀
    const key = origin + '/' + seg;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  return [...counts.entries()]
    .filter(function (e) { return e[1] >= 2; })   // 至少出现 2 次才算「频道」
    .sort(function (a, b) { return b[1] - a[1]; })
    .slice(0, 6)
    .map(function (e) { return e[0]; });
}

/**
 * SPA 首页兜底：试一小批最常见的频道名（D2）。
 *
 * 为什么不用 robots.txt 的 Sitemap：实测 oschina 的 robots.txt 有数千行
 * `keywords_*.xml`，从文件名反推只会得到 "comment" 这种无意义的词，反而更糟。
 * 固定频道名简单、有界、可预测——对「首页是 SPA、真内容在频道页」的站点够用。
 */
const COMMON_CHANNEL_PREFIXES = ['/news', '/blog', '/articles'];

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

  // ---- 第 4 步：频道页二次探测（D2）----
  // 有些站点首页是门户页、没有订阅源，但 /news、/blog 这类频道页有。
  // 做法：从首页 HTML 里提取真实存在的内链前缀，去探 <前缀>/rss、<前缀>/feed 等。
  // 仍然受同一个 10 秒硬超时约束（remaining() 不够就直接放弃）。
  //
  // 注意：SPA 首页（如 oschina.net）HTML 里一个 <a> 都没有，前缀提取会拿到空数组。
  // 这种情况退到一小批最常见的频道名（/news /blog /articles）碰运气。
  let sawSpaShell = false;
  if (!candidates.length && body && remaining() > 1200) {
    let prefixes = channelPrefixesOf(body, target);
    if (!prefixes.length) {
      // 首页没有任何可用的内链 → 大概率是 SPA 外壳，试固定频道名
      sawSpaShell = true;
      let origin = '';
      try { origin = new URL(target).origin; } catch { origin = ''; }
      prefixes = origin
        ? COMMON_CHANNEL_PREFIXES.map(function (p) { return origin + p; })
        : [];
    }
    if (prefixes.length) {
      const chanProbes = [];
      for (const pre of prefixes.slice(0, 4)) {
        for (const suffix of ['/rss', '/feed', '/feed.xml', '/atom.xml']) {
          chanProbes.push({ url: pre + suffix, prefix: pre });
        }
      }
      const per = Math.max(700, Math.min(2200, Math.floor(remaining() / 4)));
      const chanResults = await Promise.all(chanProbes.map(async function (c) {
        if (remaining() < 500) return null;
        try {
          const xml = await fetchText(c.url, { timeout: Math.min(per, remaining()), retries: 0 });
          if (!looksLikeFeed(xml)) return null;
          const meta = feedMetaOf(xml, pageTitle || hostOf(c.url));
          const parsed = parseFeed(xml, { name: meta.title || hostOf(c.url) });
          probed++;
          return {
            url: c.url,
            title: meta.title || pageTitle || hostOf(c.url),
            type: meta.type,
            itemCount: parsed.length,
            from: 'channel',
            note: '来自频道页 ' + c.prefix.replace(/^https?:\/\/[^/]+/, ''),
          };
        } catch {
          return null;
        }
      }));
      for (const r of chanResults) if (r) pushCandidate(r);
    }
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
  // 候选排序（D3）：能验证到条目数的排前面，其次「打不开」的排最后。
  // oschina 这类站点会探测出 49 个候选，不排序的话用户要在噪声里挑。
  candidates.sort(function (a, b) {
    const scoreOf = function (c) {
      if (c.verified === true && (c.itemCount || 0) > 0) return 0; // 已验证有内容
      if (c.from === 'self') return 0;                             // URL 本身就是 feed
      if (c.itemCount == null) return 1;                           // 还没验证
      if ((c.itemCount || 0) > 0) return 1;
      return 2;                                                    // 验证了但没内容
    };
    const sa = scoreOf(a);
    const sb = scoreOf(b);
    if (sa !== sb) return sa - sb;
    return (b.itemCount || 0) - (a.itemCount || 0);
  });
  // 上限 12 个：再多用户也选不过来，前端还要折叠（D3）
  const total = candidates.length;
  const capped = candidates.slice(0, 12);

  if (!capped.length) {
    if (fetchError) {
      const ex = explainFetchError(fetchError);
      return {
        ok: false, input: str(inputUrl, 2000), url: target, candidates: [],
        note: '',
        // kind 是稳定的机器可读分类（blocked / notfound / server / timeout / dns /
        // network / tls / other），前端据此选「下一步」的呈现，不用正则猜中文
        kind: ex.kind || 'other',
        reason: ex.reason,
        advice: ex.advice,
        elapsedMs: Date.now() - started,
      };
    }
    return {
      ok: false, input: str(inputUrl, 2000), url: target, candidates: [],
      note: '',
      kind: 'nofeed',
      reason: '这个网站没有暴露 RSS/Atom 订阅地址',
      advice: sawSpaShell
        // SPA 站点要单独说明：不是我们没找，是这个页面的内容根本不在 HTML 里
        ? '这个网站的首页内容是用 JavaScript 动态加载的，我们读不到它的页面结构，'
          + '所以找不到订阅入口。试试它的「新闻」或「博客」子页面（地址后面加 /news、/blog），'
          + '把那个页面的地址粘进来；也可以手动搜索「网站名 + RSS」。'
        : '常见路径（/feed、/rss、/feed.xml 等）都没有找到。'
          + '试试它的「新闻」或「博客」子页面——很多站点只在频道页挂订阅入口，'
          + '把子页面地址粘进来重新找一次；也可以手动搜索「网站名 + RSS」拿到地址直接填。',
      elapsedMs: Date.now() - started,
    };
  }

  const note = probed > 0
    ? '页面上没有声明订阅地址，下面的候选是从常见路径探测出来的。'
    : (total > 1
      ? '找到 ' + total + ' 个订阅地址，选一个添加即可。'
      : '找到 1 个订阅地址，确认后即可添加。');

  return {
    ok: true,
    input: str(inputUrl, 2000),
    url: target,
    pageTitle: pageTitle,
    candidates: capped,
    // 被截掉的候选数：前端据此显示「还有 N 个候选」而不是假装只有这些
    hiddenCount: Math.max(0, total - capped.length),
    note: note,
    reason: '', advice: '',
    elapsedMs: Date.now() - started,
  };
}

// 本地用户数据：收藏、搜索历史、关注词、功能心愿、已读记录
// 全部存在 data/user.json，纯本地、不上传
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir, readJSON, writeJSON } from './util.js';

const FILE = path.join(DATA_DIR, 'user.json');
const DEFAULT = { favorites: [], searches: [], watches: [], wishes: [], reads: {} };
const MAX_SEARCHES = 60;
const MAX_WATCHES = 30;
const MAX_WISHES = 20;
/**
 * 已读记录的上限（按条目数算，不是按天）。
 *
 * 为什么要上限：这是每天 100+ 条的工具，不设上限一年就是 3 万多条。
 * 已读状态的实际用途是「今天这期里哪些我看过了」，超过两周的没有意义。
 * 800 条约等于 8 天的量，足够覆盖「上周五看过的那期」，也不会让文件无限膨胀。
 */
const MAX_READS = 800;

export function readUser() {
  const u = readJSON(FILE, null);
  if (!u || typeof u !== 'object') return Object.assign({}, DEFAULT);
  return {
    favorites: Array.isArray(u.favorites) ? u.favorites : [],
    searches: Array.isArray(u.searches) ? u.searches : [],
    watches: Array.isArray(u.watches) ? u.watches : [],
    wishes: Array.isArray(u.wishes) ? u.wishes : [],
    reads: (u.reads && typeof u.reads === 'object' && !Array.isArray(u.reads)) ? u.reads : {}
  };
}

function writeUser(u) {
  ensureDir(DATA_DIR);
  writeJSON(FILE, u);
  return u;
}

/* ---------- 收藏 ---------- */

/** 收藏项：{ key, title, url, fullName, module, kind, note, at } */
export function listFavorites() {
  return readUser().favorites;
}

export function addFavorite(item) {
  const u = readUser();
  const key = String((item && (item.fullName || item.url || item.title)) || '').trim();
  if (!key) throw new Error('收藏项缺少标识（fullName / url / title 至少一个）');
  const exists = u.favorites.find(function (f) { return f.key === key; });
  if (exists) return { added: false, favorites: u.favorites };
  u.favorites.unshift({
    key: key,
    title: String(item.title || '').slice(0, 200),
    url: String(item.url || '').slice(0, 500),
    fullName: String(item.fullName || '').slice(0, 200),
    module: String(item.module || ''),
    kind: String(item.kind || 'repo'),
    note: String(item.note || '').slice(0, 300),
    at: Date.now()
  });
  writeUser(u);
  return { added: true, favorites: u.favorites };
}

export function removeFavorite(key) {
  const u = readUser();
  const k = String(key || '');
  const before = u.favorites.length;
  u.favorites = u.favorites.filter(function (f) { return f.key !== k; });
  writeUser(u);
  return { removed: before !== u.favorites.length, favorites: u.favorites };
}

/* ---------- 搜索历史 ---------- */

export function listSearches() {
  return readUser().searches;
}

/** 记录一次搜索（去重、按最近排序、总量受限） */
export function recordSearch(q) {
  const term = String(q || '').trim().slice(0, 100);
  if (!term) return { searches: readUser().searches };
  const u = readUser();
  u.searches = u.searches.filter(function (s) { return s.q !== term; });
  u.searches.unshift({ q: term, at: Date.now() });
  u.searches = u.searches.slice(0, MAX_SEARCHES);
  writeUser(u);
  return { searches: u.searches };
}

export function clearSearches() {
  const u = readUser();
  u.searches = [];
  writeUser(u);
  return { searches: [] };
}

/** 统计热门搜索词（出现次数最多的前 N 个） */
export function topSearches(n) {
  const u = readUser();
  const count = new Map();
  for (const s of u.searches) count.set(s.q, (count.get(s.q) || 0) + 1);
  return [...count.entries()]
    .sort(function (a, b) { return b[1] - a[1]; })
    .slice(0, n || 10)
    .map(function (e) { return { q: e[0], count: e[1] }; });
}

/* ---------- 关注词 ---------- */

export function listWatches() {
  return readUser().watches;
}

export function addWatch(word) {
  const w = String(word || '').trim().slice(0, 60);
  if (!w) throw new Error('关注词不能为空');
  const u = readUser();
  if (u.watches.indexOf(w) !== -1) return { added: false, watches: u.watches };
  if (u.watches.length >= MAX_WATCHES) throw new Error('关注词最多 ' + MAX_WATCHES + ' 个');
  u.watches.push(w);
  writeUser(u);
  return { added: true, watches: u.watches };
}

export function removeWatch(word) {
  const u = readUser();
  const w = String(word || '');
  u.watches = u.watches.filter(function (x) { return x !== w; });
  writeUser(u);
  return { watches: u.watches };
}

/** 检查某期里命中关注词的条目 */
export function matchWatches(items) {
  const words = readUser().watches;
  if (!words.length) return [];
  const hits = [];
  for (const it of items || []) {
    const hay = [it.title, it.titleZh, it.summary, it.summaryZh, it.description, it.fullName, (it.topics || []).join(' ')]
      .filter(Boolean).join(' ').toLowerCase();
    for (const w of words) {
      if (hay.indexOf(String(w).toLowerCase()) !== -1) {
        hits.push({ word: w, item: it });
        break;
      }
    }
  }
  return hits;
}

/* ---------- 功能心愿 ---------- */

/**
 * 「我想要 RSS / 论文源」这类诉求，纯本地记录。
 *
 * 为什么要有：领域向导里数据源那一栏目前只有 GitHub 真的能用。
 * 与其放一个永远勾上、永远点不动的假勾选框（用户第一反应是「这软件坏了」），
 * 不如老实说明「现在只有 GitHub」，并给一个能表达诉求的按钮。
 * 不做后端埋点服务，就写进 data/user.json，和收藏夹同一个文件。
 */
export function listWishes() {
  return readUser().wishes;
}

export function addWish(kind, note) {
  const k = String(kind || '').trim().slice(0, 40);
  if (!k) throw new Error('心愿类型不能为空');
  const u = readUser();
  const exists = u.wishes.find(function (w) { return w.kind === k; });
  if (exists) return { added: false, wishes: u.wishes };
  if (u.wishes.length >= MAX_WISHES) throw new Error('最多记录 ' + MAX_WISHES + ' 条');
  u.wishes.unshift({ kind: k, note: String(note || '').slice(0, 200), at: Date.now() });
  writeUser(u);
  return { added: true, wishes: u.wishes };
}

export function removeWish(kind) {
  const u = readUser();
  const k = String(kind || '');
  const before = u.wishes.length;
  u.wishes = u.wishes.filter(function (w) { return w.kind !== k; });
  writeUser(u);
  return { removed: before !== u.wishes.length, wishes: u.wishes };
}

/* ---------- 已读记录 ---------- */

/**
 * 条目标识。
 *
 * 用 URL 优先、其次 fullName、最后 title——和收藏的 key 规则保持一致，
 * 这样「收藏过的」和「读过的」指的是同一个东西，不会出现
 * 收藏了但点开不算已读这种割裂。
 */
function readKeyOf(item) {
  if (!item) return '';
  return String(item.url || item.fullName || item.title || '').trim();
}

/** 全部已读记录：{ [key]: 时间戳 } */
export function listReads() {
  return readUser().reads;
}

/**
 * 标记一批条目为已读。
 *
 * 为什么支持批量：用户点「全部标为已读」时不该发 100 个请求。
 * 为什么返回 reads 全量：前端要立刻重算未读数，不想再发一次 GET。
 */
export function markRead(items) {
  const list = Array.isArray(items) ? items : [items];
  const u = readUser();
  const now = Date.now();
  let added = 0;
  for (const it of list) {
    const key = readKeyOf(it);
    if (!key) continue;
    if (!u.reads[key]) added++;
    u.reads[key] = now;
  }
  // 超上限时按时间淘汰最旧的
  const keys = Object.keys(u.reads);
  if (keys.length > MAX_READS) {
    keys.sort(function (a, b) { return u.reads[a] - u.reads[b]; });
    for (const k of keys.slice(0, keys.length - MAX_READS)) delete u.reads[k];
  }
  writeUser(u);
  return { added: added, total: Object.keys(u.reads).length, reads: u.reads };
}

/** 取消已读（误标时用） */
export function unmarkRead(items) {
  const list = Array.isArray(items) ? items : [items];
  const u = readUser();
  let removed = 0;
  for (const it of list) {
    const key = readKeyOf(it);
    if (!key) continue;
    if (u.reads[key]) { delete u.reads[key]; removed++; }
  }
  writeUser(u);
  return { removed: removed, total: Object.keys(u.reads).length, reads: u.reads };
}

/** 清空全部已读记录 */
export function clearReads() {
  const u = readUser();
  u.reads = {};
  writeUser(u);
  return { total: 0, reads: {} };
}

/**
 * 统计某一期里已读/未读各多少条。
 *
 * 前端拿到 items 后自己也能算，但让后端算有个好处：
 * 口径只有一处，前端不用重复实现「什么算同一个条目」。
 */
export function readStatsOf(items) {
  const reads = readUser().reads;
  const list = Array.isArray(items) ? items : [];
  let read = 0;
  for (const it of list) {
    const key = readKeyOf(it);
    if (key && reads[key]) read++;
  }
  return { total: list.length, read: read, unread: list.length - read };
}

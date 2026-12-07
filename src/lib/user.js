// 本地用户数据：收藏、搜索历史、关注词
// 全部存在 data/user.json，纯本地、不上传
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDir, readJSON, writeJSON } from './util.js';

const FILE = path.join(DATA_DIR, 'user.json');
const DEFAULT = { favorites: [], searches: [], watches: [] };
const MAX_SEARCHES = 60;
const MAX_WATCHES = 30;

export function readUser() {
  const u = readJSON(FILE, null);
  if (!u || typeof u !== 'object') return Object.assign({}, DEFAULT);
  return {
    favorites: Array.isArray(u.favorites) ? u.favorites : [],
    searches: Array.isArray(u.searches) ? u.searches : [],
    watches: Array.isArray(u.watches) ? u.watches : []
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

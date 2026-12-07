import { ref, watch } from 'vue';
import { api } from '../api.js';

const KEY = 'radar.favorites.v1';   // 旧版 localStorage 缓存，用于首次迁移
const set = ref(new Set());
let loaded = false;

/** 读旧版 localStorage（仅用于迁移一次） */
function readLegacy() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) { return []; }
}

/** 从后端加载收藏 */
async function load() {
  try {
    const r = await api.getFavorites();
    const keys = (r.favorites || []).map(function (f) { return f.key; });
    // 首次加载时把 localStorage 里的旧收藏补传上去
    if (!loaded) {
      loaded = true;
      const legacy = readLegacy();
      for (const k of legacy) {
        if (keys.indexOf(k) === -1) {
          try { await api.addFavorite({ key: k, title: k, url: k, kind: 'repo' }); keys.push(k); } catch (e) {}
        }
      }
      if (legacy.length) { try { localStorage.removeItem(KEY); } catch (e) {} }
    }
    set.value = new Set(keys);
  } catch (e) { /* 后端不可用时保留内存态 */ }
}

// 首次引入时加载
load();

export function useFavorites() {
  function has(key) { return set.value.has(key); }

  async function toggle(key, meta) {
    const on = set.value.has(key);
    const next = new Set(set.value);
    if (on) {
      next.delete(key);
      set.value = next;
      try { await api.removeFavorite(key); } catch (e) { /* 忽略 */ }
      return false;
    }
    next.add(key);
    set.value = next;
    try {
      const m = meta || {};
      await api.addFavorite({
        key: key,
        fullName: m.fullName || key,
        title: m.title || key,
        url: m.url || '',
        module: m.module || '',
        kind: m.kind || 'repo'
      });
    } catch (e) { /* 忽略 */ }
    return true;
  }

  function count() { return set.value.size; }
  function list() { return Array.from(set.value); }
  function reload() { return load(); }

  return { favSet: set, has: has, toggle: toggle, count: count, list: list, reload: reload };
}

import { ref, watch } from 'vue';

const KEY = 'radar.favorites.v1';

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch (e) { return new Set(); }
}

const set = ref(load());

watch(set, function (v) {
  try { localStorage.setItem(KEY, JSON.stringify(Array.from(v))); } catch (e) { /* 忽略配额错误 */ }
}, { deep: true });

export function useFavorites() {
  function has(key) { return set.value.has(key); }
  function toggle(key) {
    const next = new Set(set.value);
    if (next.has(key)) next.delete(key); else next.add(key);
    set.value = next;
    return next.has(key);
  }
  function count() { return set.value.size; }
  function list() { return Array.from(set.value); }
  return { favSet: set, has: has, toggle: toggle, count: count, list: list };
}

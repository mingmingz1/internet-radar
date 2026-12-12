// 模块主题色：由 config/domains.json 动态生成，另加渐变
//
// 兜底策略（设计契约 原则 1）：
//   1. 服务端 /api/domains 可用 → 用用户配置的颜色（新领域也能显示自己的颜色）
//   2. 接口不可用 / 尚未加载 → 用下面的 BUILTIN_THEME 硬编码副本（原 8 个模块）
//   3. 都拿不到 → #8b93a7 灰色（最后一道防线）
//
// 用法：
//   setModuleTheme(domains)  // App 启动时灌一次配置
//   moduleColor(key)         // 之后各处照旧调用
import { reactive } from 'vue';

/**
 * 内置主题色兜底副本：与 config/domains.json 的 color 对齐。
 * Round 1 P2 修正：原来这里是「调暗过的展示色」，与 domains.json 的原始色不一致，
 * 导致「接口没回来」和「接口回来了」两种状态视觉跳变。现在两处用同一套色值。
 */
export const BUILTIN_THEME = {
  hot:      { color: '#e8590c', grad: '#b3402a' },
  ai:       { color: '#7048e8', grad: '#6d5aa8' },
  dsh:      { color: '#0b7285', grad: '#176b75' },
  devtools: { color: '#1c7ed6', grad: '#3f6f9e' },
  ppt:      { color: '#e64980', grad: '#a5556f' },
  office:   { color: '#0ca678', grad: '#2f7d5c' },
  javaweb:  { color: '#c92a2a', grad: '#a34a4a' },
  tech:     { color: '#5c7cfa', grad: '#5a678f' }
};

const FALLBACK_COLOR = '#8b93a7';

/**
 * 当前生效的主题表。
 * Round 1 P2 修正：用 reactive() 包裹，setModuleTheme 之后 Vue 会自动重算所有
 * 依赖 moduleColor() 的 computed / 模板，不再依赖 bump() 副作用强制刷新。
 */
export const MODULE_THEME = reactive(JSON.parse(JSON.stringify(BUILTIN_THEME)));

/** 展开 3 位 / 6 位 hex 为 6 位小写；无法识别返回 '' */
function normalizeHex(hex) {
  const s = String(hex || '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    // #abc → #aabbcc
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (/^#[0-9a-f]{8}$/.test(s)) return s.slice(0, 7); // 忽略 alpha
  return '';
}

/**
 * 把颜色调暗，用作渐变终点。
 * Round 1 P2 修正：原实现只认 6 位色，3 位色（#abc）会原样返回导致渐变退化成纯色。
 * 现在先归一化再计算，两种写法都能出正常渐变。
 */
function darken(hex, ratio) {
  const n6 = normalizeHex(hex);
  if (!n6) return hex;
  const n = parseInt(n6.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * ratio);
  const g = Math.round(((n >> 8) & 255) * ratio);
  const b = Math.round((n & 255) * ratio);
  return '#' + [r, g, b].map(function (v) {
    return Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
  }).join('');
}

/**
 * 用服务端返回的领域列表刷新主题表。
 * 入参接受 /api/domains 的响应（{ domains: [...] }）或直接的数组。
 * 返回 true 表示成功应用了配置，false 表示保持兜底。
 */
export function setModuleTheme(input) {
  const list = Array.isArray(input) ? input : (input && Array.isArray(input.domains) ? input.domains : null);
  if (!list || !list.length) return false;
  for (const d of list) {
    if (!d || !d.id) continue;
    const color = normalizeHex(d.color) || FALLBACK_COLOR;
    // 直接改 reactive 对象：依赖它的 computed 会自动失效重算
    MODULE_THEME[d.id] = { color: color, grad: darken(color, 0.82) || color };
  }
  return true;
}

export function moduleColor(key) {
  const t = MODULE_THEME[key];
  return (t && t.color) || FALLBACK_COLOR;
}

export function moduleGrad(key) {
  const t = MODULE_THEME[key];
  if (!t) return 'linear-gradient(135deg,' + FALLBACK_COLOR + ',#a8b0c2)';
  return 'linear-gradient(135deg,' + t.color + ',' + (t.grad || t.color) + ')';
}

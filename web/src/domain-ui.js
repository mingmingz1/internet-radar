// 领域展示用的小工具：图标 / 色板 / 状态文案。
//
// 契约 4.1：图标从预设里点选，颜色从色板里点选，**不要让用户手填 hex 或 unicode 字符**。
// 这里集中定义预设，SettingsView 只管渲染。
import { moduleColor, moduleGrad } from '../theme.js';

/** 12 个预设图标：都是常见 emoji，跨平台渲染一致，且与「领域」语义贴得上 */
export const ICON_PRESETS = [
  '📌', '🔬', '🏗️', '🌍', '💡', '📊',
  '🛠️', '🎨', '📚', '⚙️', '🧪', '🚀'
];

/** 8 色板：与 style.css 的 CSS 变量同色系，保证与现有界面协调 */
export const COLOR_PRESETS = [
  { hex: '#176b75', name: '墨青' },
  { hex: '#1c7ed6', name: '湖蓝' },
  { hex: '#7048e8', name: '紫罗兰' },
  { hex: '#e64980', name: '玫红' },
  { hex: '#c92a2a', name: '砖红' },
  { hex: '#e8590c', name: '赤橙' },
  { hex: '#0ca678', name: '松绿' },
  { hex: '#5c7cfa', name: '雾蓝' }
];

/** 状态 → 中文标签 + 颜色类。绝不把内部标识符露给用户 */
const STATUS_MAP = {
  ok: { label: '正常', cls: 'ok' },
  warn: { label: '需要注意', cls: 'warn' },
  bad: { label: '采不到内容', cls: 'err' },
  idle: { label: '还没采集过', cls: 'muted' }
};

export function statusOf(status) {
  return STATUS_MAP[status] || STATUS_MAP.idle;
}

/** 关键词 verdict → 中文标签。dead 才是要标黄的 */
export function verdictOf(verdict) {
  switch (verdict) {
    case 'good': return { label: '效果好', cls: 'ok' };
    case 'ok': return { label: '一般', cls: 'accent' };
    case 'weak': return { label: '偏弱', cls: 'warn' };
    case 'dead': return { label: '没采到内容', cls: 'warn' };
    default: return { label: '还没跑过', cls: 'muted' };
  }
}

export function colorOf(domain) {
  return (domain && domain.color) || moduleColor(domain && domain.id) || '#888888';
}

export function gradOf(domain) {
  return moduleGrad(domain && domain.id);
}

/**
 * 从标题里猜几个「不像这个领域」的词，用于「勾掉不相关的 → 变成 exclude 词」。
 *
 * 做法：把标题按空格/标点切开，取长度 ≥2 的英文词与中文片段，
 * 去掉在领域自己的词表 / 关键词里出现过的，剩下的按出现频次排序。
 * 这是纯本地启发式——目的是**给用户一个可编辑的初值**，不是精确判定。
 */
export function guessExcludeWords(items, domain) {
  const own = new Set();
  const pushOwn = function (w) {
    const s = String(w || '').trim().toLowerCase();
    if (s) own.add(s);
  };
  for (const k of ((domain && domain.keywords) || [])) pushOwn(k.q);
  const cls = (domain && domain.classify) || {};
  for (const w of (cls.strong || [])) pushOwn(w);
  for (const w of (cls.weak || [])) pushOwn(w);
  for (const w of String((domain && domain.name) || '').split(/\s+/)) pushOwn(w);

  const freq = new Map();
  for (const it of items) {
    const text = [it.title, it.description].filter(Boolean).join(' ');
    // 英文词
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9+#.-]{2,18}/g)) {
      const w = m[0].toLowerCase();
      if (own.has(w)) continue;
      if (/^(the|and|for|with|from|this|that|your|you|are|was|has|have|can|will|all|any|use|using|based|built|tool|tools|project|library|simple|fast|easy)$/.test(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
    }
  }
  return [...freq.entries()]
    .filter(function (e) { return e[1] >= 1; })
    .sort(function (a, b) { return b[1] - a[1]; })
    .slice(0, 8)
    .map(function (e) { return e[0]; });
}

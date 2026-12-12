// 领域展示用的小工具：图标 / 色板 / 状态文案。
//
// 契约 4.1：图标从预设里点选，颜色从色板里点选，**不要让用户手填 hex 或 unicode 字符**。
// 这里集中定义预设，SettingsView 只管渲染。
import { moduleColor, moduleGrad } from './theme.js';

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

/**
 * 把分类理由的内部标识符翻成人话。
 * curate.js 写进历史数据的 classifyReason 形如：
 *   "user-keyword:geotechnical,slope stability"
 *   "strong:ppt,幻灯片"
 *   "language:python"
 *   "lifestyle" / "hot-pattern" / "fallback"
 * 契约要求「不要暴露内部标识符」，所以这里必须翻译。
 */
export function explainReason(raw, domainName) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = /^([a-z-]+):(.*)$/i.exec(s);
  if (!m) {
    // 没有前缀的几种：lifestyle / hot-pattern / fallback
    if (/lifestyle/i.test(s)) return '属于生活消费类内容，归到热点';
    if (/hot-?pattern/i.test(s)) return '命中热点特征词，归到热点';
    if (/fallback/i.test(s)) return '没有命中任何领域词表，归到兜底领域';
    return '';
  }
  // "no-rules:fallback" 这类：前缀是 no-rules，值是 fallback，也要说人话
  if (/fallback/i.test(m[2])) return '没有命中任何领域词表，归到兜底领域';
  const kind = m[1].toLowerCase();
  const words = m[2].split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  const list = words.slice(0, 3).join('、');
  const name = domainName || '本领域';
  switch (kind) {
    case 'user-keyword': return '关键词「' + list + '」匹配到';
    case 'strong': return '命中「' + name + '」的分类词：' + list;
    case 'weak': return '弱匹配「' + name + '」的分类词：' + list;
    case 'language': return '主语言是 ' + list + '，按语言规则归入';
    case 'topic': return 'GitHub topic 是 ' + list;
    default: return list ? '命中：' + list : '';
  }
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
    // 英文词。注意要按「词边界」切，否则 awesome-geotech-review 会被切出
    // "awesome-geotech-rev" + "iew" 这种碎片，作为排除词毫无意义还会误伤。
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9+#.]{2,18}/g)) {
      const w = m[0].toLowerCase();
      if (own.has(w)) continue;
      if (/^(the|and|for|with|from|this|that|your|you|are|was|has|have|can|will|all|any|use|using|based|built|tool|tools|project|library|simple|fast|easy)$/.test(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
    }
  }
  // 只要出现 ≥2 次的词：只出现一次的多半是专有名词或偶然片段，
  // 拿来当排除词容易误伤（用户勾掉一条，不该因此屏蔽一类词）
  const picked = [...freq.entries()].filter(function (e) { return e[1] >= 2; });
  const list = picked.length ? picked : [...freq.entries()];
  return list
    .sort(function (a, b) { return b[1] - a[1]; })
    .slice(0, 8)
    .map(function (e) { return e[0]; });
}

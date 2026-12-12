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

/**
 * dead 的细分（D5）：同样是 dead，原因完全不同，给用户的建议也完全不同。
 *   raw === 0              → 搜索词本身没结果：该换词
 *   raw > 0, adopted === 0 → 搜到了但一条都没入选：该调分类词或阈值
 * 原实现把两种都叫「没采到内容」，会让用户去改一个本来没问题的搜索词。
 */
export function deadKindOf(stats) {
  const s = stats || {};
  const raw = Number(s.raw) || 0;
  const adopted = Number(s.adopted) || 0;
  const streak = Number(s.zeroStreak) || 0;
  if (raw === 0) {
    return {
      kind: 'no-result',
      label: '这个词搜不到东西',
      hint: '换成更常见的英文词试试，比如把中文换成对应的英文术语。'
    };
  }
  if (adopted === 0) {
    return {
      kind: 'no-adopt',
      label: '采到了但一条都没入选',
      hint: streak >= 3
        ? '连续 ' + streak + ' 次都没入选（贡献了 ' + raw + ' 条候选）。搜到的内容大概都不属于本领域，建议放宽分类词，或者调低分类阈值。'
        : '贡献了 ' + raw + ' 条候选，但都被分类规则或阈值挡掉了。建议放宽分类词，或者调低分类阈值。'
    };
  }
  return { kind: 'ok', label: '没采到内容', hint: '' };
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
 *   "below-min-score:1.2<1.5"
 *   "excluded:d-1ccms6:geotechnical"
 *   "feed-prior:ai,llm"
 *   "keyword:岩土"
 *   "lifestyle" / "hot-pattern" / "no-rules:fallback"
 * 契约要求「不要暴露内部标识符」，所以这里必须逐类翻译；
 * 未知类型一律返回空串——宁可不显示，也不能把 id 漏到界面上。
 */
export function explainReason(raw, domainName) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const name = domainName || '本领域';

  const m = /^([a-z-]+):(.*)$/i.exec(s);
  if (!m) {
    // 没有前缀的几种：lifestyle / hot-pattern / fallback
    if (/lifestyle/i.test(s)) return '属于生活消费类内容，归到热点';
    if (/hot-?pattern/i.test(s)) return '命中热点特征词，归到热点';
    if (/fallback/i.test(s)) return '没有命中任何领域词表，归到兜底领域';
    return '';
  }

  const kind = m[1].toLowerCase();
  const val = m[2];

  // "no-rules:fallback" 这类：前缀是 no-rules，值是 fallback
  if (/fallback/i.test(val)) return '没有命中任何领域词表，归到兜底领域';

  const words = val.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  const list = words.slice(0, 3).join('、');

  switch (kind) {
    case 'user-keyword':
      return '关键词「' + list + '」匹配到';
    case 'strong':
      return '命中「' + name + '」的分类词：' + list;
    case 'weak':
      return '弱匹配「' + name + '」的分类词：' + list;
    case 'keyword':
      // 没有领域上下文的 keyword:xxx，要补上领域名
      return '命中「' + name + '」的关键词：' + list;
    case 'language':
      return '主语言是 ' + list + '，按语言规则归入';
    case 'topic':
      return 'GitHub topic 是 ' + list;
    case 'feed-prior':
      return '订阅源的定位与「' + name + '」一致，按来源归入';
    case 'below-min-score': {
      // 形如 "1.2<1.5"，翻译成「命中分数 1.2，低于本领域阈值 1.5」
      const mm = /^([\d.]+)\s*<\s*([\d.]+)$/.exec(val);
      if (mm) return '命中分数 ' + mm[1] + '，低于本领域阈值 ' + mm[2];
      return '命中分数低于本领域阈值';
    }
    case 'excluded': {
      // 格式是「领域id列表:词列表」，例如 "tech:fem,finite element"
      // 排除现在是全局丢弃（命中任一领域的排除词就整条丢掉），所以说明里
      // 只讲「命中了哪些排除词」，不硬说是「本领域」——
      // 用户看到的内容可能根本不属于设了排除词的那个领域。
      //
      // 没有冒号时（"excluded:tech"）整段是领域 id，没有词可显示——
      // 直接把领域 id 当词显示会漏内部标识，所以返回通用文案。
      const idx = val.indexOf(':');
      if (idx === -1) return '命中了排除词，已整条过滤';
      const wordPart = val.slice(idx + 1);
      const wl = wordPart.split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3).join('、');
      return wl ? '命中了排除词「' + wl + '」，已整条过滤' : '命中了排除词，已整条过滤';
    }
    case 'no-match':
      return '没有命中任何领域词表，归到兜底领域';
    default:
      // 未知 reason：宁可不显示，也不能把内部标识漏到界面上
      return '';
  }
}

export function gradOf(domain) {
  return moduleGrad(domain && domain.id);
}

/**
 * 通用词黑名单（D1）：这些词在任何领域都不该被当成排除词。
 * 之前只挡了 the/and/tool 这类虚词，结果用户勾掉两条内容后，
 * 系统给出 ["openfresco","framework","control"] —— framework/control
 * 填进排除词会把大量正常内容一起排掉，这是实实在在的误伤。
 */
const GENERIC_WORDS = new Set([
  // 虚词 / 代词 / 助动词
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'your', 'you', 'are', 'was', 'were',
  'has', 'have', 'had', 'can', 'will', 'would', 'should', 'could', 'all', 'any', 'but', 'not',
  'its', 'our', 'their', 'his', 'her', 'they', 'them', 'what', 'when', 'where', 'which', 'who',
  'how', 'why', 'into', 'over', 'under', 'more', 'most', 'less', 'than', 'then', 'also', 'just',
  'very', 'much', 'many', 'some', 'such', 'only', 'own', 'same', 'other', 'each', 'both', 'via',
  // 泛技术名词：几乎所有仓库描述里都有
  'framework', 'control', 'system', 'systems', 'tool', 'tools', 'project', 'projects',
  'library', 'libraries', 'application', 'applications', 'platform', 'solution', 'solutions',
  'service', 'services', 'software', 'package', 'packages', 'module', 'modules', 'plugin',
  'plugins', 'support', 'supports', 'based', 'using', 'used', 'use', 'build', 'built',
  'simple', 'fast', 'easy', 'light', 'lightweight', 'powerful', 'modern', 'small', 'large',
  'new', 'old', 'free', 'open', 'source', 'code', 'data', 'file', 'files', 'test', 'tests',
  'testing', 'example', 'examples', 'demo', 'docs', 'documentation', 'guide', 'tutorial',
  'awesome', 'list', 'collection', 'curated', 'resources', 'resource', 'notes', 'course',
  'courses', 'learning', 'study', 'research', 'paper', 'papers', 'analysis', 'analytics',
  'design', 'development', 'developer', 'developers', 'engineer', 'engineering', 'engineers',
  'management', 'manager', 'processing', 'process', 'visualization', 'visualisation',
  'interface', 'integration', 'implementation', 'configuration', 'config', 'setting', 'settings',
  'github', 'http', 'https', 'www', 'com', 'org', 'io', 'api', 'sdk', 'cli', 'gui', 'ui',
  'python', 'javascript', 'typescript', 'java', 'rust', 'golang', 'node', 'react', 'vue',
  'version', 'release', 'update', 'updates', 'install', 'installation', 'setup', 'run',
  'running', 'work', 'works', 'working', 'help', 'helps', 'helpful', 'good', 'best', 'better',
  'full', 'fullstack', 'stack', 'main', 'core', 'base', 'basic', 'advanced', 'high', 'low',
  'real', 'time', 'realtime', 'online', 'offline', 'cloud', 'local', 'global', 'public',
  'private', 'custom', 'standard', 'official', 'unofficial', 'experimental', 'beta', 'alpha',
]);

/**
 * 从标题里猜几个「不像这个领域」的词，用于「勾掉不相关的 → 变成 exclude 词」。
 *
 * 做法：把标题按词边界切开，取长度 ≥3 的英文词，
 * 去掉在领域自己的词表 / 关键词里出现过的、以及通用词黑名单里的，
 * 剩下的按出现频次排序，只保留**出现在 ≥2 条被勾掉条目里**的词。
 * 这是纯本地启发式——目的是给用户一个可编辑的初值，不是精确判定。
 * 宁可少给几个（专有名词），也不要给通用词造成误伤。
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

  // 逐条统计：一个词必须出现在 ≥2 条被勾掉的条目里才算候选。
  // 用「出现在几条里」而不是「出现几次」，避免一条描述里刷了 5 次就胜出。
  const docCount = new Map();
  const list = Array.isArray(items) ? items : [];
  for (const it of list) {
    const text = [it && it.title, it && it.description].filter(Boolean).join(' ');
    const seenInThis = new Set();
    // 按词边界切：awesome-geotech-review 会切成 awesome / geotech / review，
    // 不会切出 "rev" + "iew" 这种碎片。
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9+#.]{2,18}/g)) {
      const w = m[0].toLowerCase();
      if (own.has(w)) continue;
      if (GENERIC_WORDS.has(w)) continue;
      if (/^\d+$/.test(w)) continue;
      if (seenInThis.has(w)) continue;
      seenInThis.add(w);
      docCount.set(w, (docCount.get(w) || 0) + 1);
    }
  }

  // 候选分两档：
  //   ① 出现在 ≥2 条被勾掉条目里 → 强候选（跨条目复现，说明不是偶然）
  //   ② 只出现在 1 条里、但「看起来像专有名词」→ 弱候选
  // 为什么要 ②：像 openfresco 这种项目名只会出现在它自己那条里，
  // 但它恰恰是最好的排除词。判据是「不像普通英文词」：
  // 全小写但长度 ≥8 且不含常见词根，或含数字/连字符/大小写混合。
  const isProperNoun = function (w) {
    if (w.length < 6) return false;
    // 含数字、加号、点号：明显是项目名
    if (/[0-9+#.]/.test(w)) return true;
    // 很长的单词（≥9）通常是拼起来的专名
    if (w.length >= 9) return true;
    return false;
  };

  const strong = [];
  const weak = [];
  for (const [w, n] of docCount.entries()) {
    if (n >= 2) strong.push([w, n]);
    else if (isProperNoun(w)) weak.push([w, n]);
  }

  strong.sort(function (a, b) {
    if (b[1] !== a[1]) return b[1] - a[1];
    return b[0].length - a[0].length;
  });
  weak.sort(function (a, b) { return b[0].length - a[0].length; });

  // 强候选优先，弱候选补位；总数控制在 6 个以内，避免用户面对一屏词
  return strong.concat(weak)
    .slice(0, 6)
    .map(function (e) { return e[0]; });
}

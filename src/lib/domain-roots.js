// 中文 → 英文词根表：config/domain-roots.json
//
// 解决什么问题：用户建「岩土工程」这种中文领域时，GitHub 只认英文关键词，
// 而用户不一定知道该搜什么英文词。这张表把常见中文领域映射到英文检索词根，
// 让「只填中文名」也能采到内容（设计契约 4.2）。
//
// 兜底：文件缺失 / 损坏 / 结构非法 → BUILTIN_ROOTS 常量，功能不中断。
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJSON, writeJSON } from './util.js';

export const DOMAIN_ROOTS_FILE = path.join(CONFIG_DIR, 'domain-roots.json');
export const DOMAIN_ROOTS_VERSION = 1;

/**
 * 内置词根表：覆盖 20 个常见领域。
 * zh 是中文触发词（命中即认为是这个领域），en 是 GitHub 上真正能搜出东西的英文词根。
 */
export const BUILTIN_ROOTS = [
  { id: 'geotech', zh: ['岩土', '边坡', '基坑', '土工', '地基', '勘察', '隧道', '地质'], en: ['geotech', 'geotechnical', 'slope stability', 'soil mechanics', 'foundation engineering', 'landslide'] },
  { id: 'ecommerce', zh: ['跨境电商', '独立站', '选品', '电商', '店铺'], en: ['cross-border ecommerce', 'dropshipping', 'shopify', 'ecommerce platform', 'product research'] },
  { id: 'dataviz', zh: ['数据可视化', '图表', '仪表盘', '大屏'], en: ['data visualization', 'chart', 'dashboard', 'd3', 'plotting library'] },
  { id: 'ml', zh: ['机器学习', '深度学习', '神经网络', '模型训练'], en: ['machine learning', 'deep learning', 'neural network', 'pytorch', 'tensorflow'] },
  { id: 'llm', zh: ['大模型', '大语言模型', '提示词', '智能体'], en: ['large language model', 'llm', 'prompt engineering', 'ai agent', 'rag'] },
  { id: 'pdf', zh: ['PDF', '文档转换', '电子书'], en: ['pdf converter', 'pdf editor', 'pdf parser', 'document conversion'] },
  { id: 'slides', zh: ['PPT', '幻灯片', '演示', '汇报'], en: ['presentation', 'slide deck', 'markdown slides', 'marp', 'reveal.js'] },
  { id: 'office', zh: ['办公', '表格', '文档', '笔记'], en: ['office suite', 'spreadsheet', 'markdown notes', 'note taking', 'productivity'] },
  { id: 'devtools', zh: ['开发工具', '命令行', '编辑器', '终端'], en: ['developer tools', 'cli', 'terminal', 'code editor', 'tui'] },
  { id: 'javaweb', zh: ['Java', '后端', '微服务', 'Spring'], en: ['java', 'spring boot', 'microservice', 'jvm', 'backend framework'] },
  { id: 'database', zh: ['数据库', '向量数据库', '存储引擎'], en: ['database', 'vector database', 'storage engine', 'sql', 'key value store'] },
  { id: 'cloudnative', zh: ['云原生', '容器', 'K8s', '运维'], en: ['kubernetes', 'cloud native', 'container', 'devops', 'docker'] },
  { id: 'security', zh: ['安全', '加密', '隐私', '渗透'], en: ['security', 'encryption', 'privacy', 'penetration testing', 'vulnerability'] },
  { id: 'frontend', zh: ['前端', '组件库', '网页'], en: ['frontend', 'component library', 'react', 'vue', 'css framework'] },
  { id: 'mobile', zh: ['移动端', '安卓', 'iOS', '小程序'], en: ['android', 'ios', 'mobile app', 'flutter', 'react native'] },
  { id: 'game', zh: ['游戏', '游戏引擎', '独立游戏'], en: ['game engine', 'game development', 'indie game', 'godot', 'unity'] },
  { id: 'aiimage', zh: ['文生图', '图像生成', '绘图'], en: ['text to image', 'image generation', 'diffusion model', 'stable diffusion'] },
  { id: 'video', zh: ['视频', '剪辑', '播放器'], en: ['video editor', 'video player', 'ffmpeg', 'video processing'] },
  { id: 'audio', zh: ['音频', '音乐', '语音'], en: ['audio', 'music', 'speech recognition', 'text to speech', 'tts'] },
  { id: 'hardware', zh: ['嵌入式', '单片机', '物联网', '硬件'], en: ['embedded', 'iot', 'microcontroller', 'firmware', 'arduino'] },
  { id: 'scraping', zh: ['爬虫', '数据采集', '抓取'], en: ['web scraping', 'crawler', 'spider', 'data extraction'] },
  { id: 'monitor', zh: ['监控', '可观测性', '日志'], en: ['monitoring', 'observability', 'logging', 'metrics', 'tracing'] },
];

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

function toList(input, max) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const w of input) {
    const s = str(w, 60);
    if (!s) continue;
    if (out.indexOf(s) === -1) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** 整理成 { version, roots: [{id, zh[], en[]}] }；一个有效词根都没有时返回 null */
export function sanitizeRoots(input) {
  const src = Array.isArray(input) ? input : (input && Array.isArray(input.roots) ? input.roots : null);
  if (!src) return null;
  const roots = [];
  for (const raw of src) {
    if (!raw || typeof raw !== 'object') continue;
    const zh = toList(raw.zh, 30);
    const en = toList(raw.en, 30);
    if (!zh.length || !en.length) continue; // 只有一边没法用
    const id = str(raw.id, 32).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || ('r' + roots.length);
    roots.push({ id: id, zh: zh, en: en });
    if (roots.length >= 200) break;
  }
  if (!roots.length) return null;
  return { version: DOMAIN_ROOTS_VERSION, roots: roots };
}

let cache = { mtimeMs: -1, cfg: null };

/** 读词根表：永不抛异常，任何异常都退回内置表 */
export function loadDomainRoots() {
  try {
    if (!fs.existsSync(DOMAIN_ROOTS_FILE)) {
      writeJSON(DOMAIN_ROOTS_FILE, { version: DOMAIN_ROOTS_VERSION, roots: BUILTIN_ROOTS });
    }
  } catch { /* 没写权限也不影响检索：下面走兜底 */ }
  try {
    const st = fs.statSync(DOMAIN_ROOTS_FILE);
    if (cache.cfg && cache.mtimeMs === st.mtimeMs) return cache.cfg;
    const cfg = sanitizeRoots(readJSON(DOMAIN_ROOTS_FILE, null));
    if (cfg) {
      cache = { mtimeMs: st.mtimeMs, cfg: cfg };
      return cfg;
    }
  } catch { /* 走兜底 */ }
  return { version: DOMAIN_ROOTS_VERSION, roots: BUILTIN_ROOTS };
}

export function saveDomainRoots(input) {
  const cfg = sanitizeRoots(input);
  if (!cfg) throw new Error('词根表格式不合法：需要 { roots: [{ zh: [...], en: [...] }] }');
  writeJSON(DOMAIN_ROOTS_FILE, cfg);
  try {
    cache = { mtimeMs: fs.statSync(DOMAIN_ROOTS_FILE).mtimeMs, cfg: cfg };
  } catch {
    cache = { mtimeMs: -1, cfg: cfg };
  }
  return cfg;
}

/**
 * 根据一段中文（领域名 / 分类词 / 用户输入）查英文词根。
 * 返回 { matched: [{id, zh, en}], en: [去重后的英文词] }。
 * 命中规则：中文触发词是输入的子串，或输入是触发词的子串。
 */
export function expandChineseRoots(input) {
  const text = str(input, 200).toLowerCase();
  const cfg = loadDomainRoots();
  if (!text) return { matched: [], en: [] };
  const matched = [];
  const en = [];
  for (const r of cfg.roots) {
    let hit = false;
    for (const zh of r.zh) {
      const z = zh.toLowerCase();
      if (!z) continue;
      if (text.indexOf(z) !== -1 || z.indexOf(text) !== -1) { hit = true; break; }
    }
    if (!hit) continue;
    matched.push(r);
    for (const e of r.en) if (en.indexOf(e) === -1) en.push(e);
  }
  return { matched: matched, en: en.slice(0, 24) };
}

/** 由一个领域的 name + classify 词表，猜它该用哪些英文关键词（无 AI 时的本地兜底） */
export function suggestRootKeywords(domain, opts) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const o = opts || {};
  const since = o.since || '';
  // 用 ?? 而不是 ||：minStars: 0 是合法配置（「不设星数门槛」），|| 会把它吞成默认值。
  // 默认值统一到 sources.json 的 github.minStars（当前 120），
  // 原来这里写 100、ai.js 写 200，三个地方三个数字。
  const minStars = Number(o.minStars ?? 120);
  const perRoot = Math.max(1, Math.min(8, Number(o.perRoot || 4)));

  // 把所有中文线索拼起来一起查：领域名 + classify 的 strong / weak
  const clues = [d.name, d.en, d.desc]
    .concat((d.classify && d.classify.strong) || [])
    .concat((d.classify && d.classify.weak) || [])
    .filter(Boolean)
    .join(' ');

  const r = expandChineseRoots(clues);
  const queries = [];
  for (const en of r.en.slice(0, perRoot)) {
    const q = since
      ? '"' + en + '" created:>=' + since + ' stars:>=' + minStars
      : '"' + en + '" stars:>=' + minStars;
    queries.push({ q: q, module: d.id || 'tech', keyword: en, reason: '词根表匹配：' + en, source: 'root' });
  }
  return { queries: queries, matched: r.matched.map(function (m) { return m.id; }), source: r.en.length ? 'roots' : 'none' };
}

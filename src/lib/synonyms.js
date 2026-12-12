// 同义词表：config/synonyms.json（用户可编辑）+ 内置兜底副本
//
// 兜底策略（设计契约 原则 1 / 原则 3）：
//   - 文件不存在 / JSON 解析失败 / 结构不合法 → 用 BUILTIN_SYNONYMS，搜索扩展功能不中断
//   - 文件可读但个别组不合法（值不是字符串数组）→ 只丢弃该组，其余照常生效
//   - 结果按文件 mtime 缓存：界面 PUT /api/synonyms 之后无需重启服务即可生效
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJSON, writeJSON } from './util.js';

export const SYNONYMS_FILE = path.join(CONFIG_DIR, 'synonyms.json');
export const SYNONYMS_VERSION = 1;

/**
 * 内置同义词表（原 hub.js 的 SYNONYMS 全表）：文件不可用时的兜底副本。
 * 注意：原表里 `docker` 出现过两次，按 JS 对象字面量语义「后者覆盖前者」，
 * 这里只保留后一份（含 cloud），转成 JSON 时不会出现重复键。
 */
export const BUILTIN_SYNONYMS = {
  pdf: ['pdf', 'document', '电子书', 'reader'],
  word: ['word', 'docx', 'document'],
  excel: ['excel', 'xlsx', '表格', 'spreadsheet', '表单'],
  ppt: ['ppt', 'slide', 'presentation', '演示', '幻灯片', 'deck', 'keynote', 'marp'],
  slide: ['slide', 'ppt', '演示', '幻灯片', 'presentation'],
  office: ['office', '办公', '文档', 'word', 'excel', 'ppt', 'wps'],
  转换: ['转换', 'convert', '导出', 'export', 'format'],
  转成: ['转换', 'convert', '导出', 'export'],
  convert: ['convert', '转换', '导出', 'export'],
  截图: ['截图', 'screenshot', 'ocr', '剪贴板', 'clipboard'],
  screenshot: ['screenshot', '截图', 'ocr'],
  笔记: ['笔记', 'note', 'notion', 'obsidian', 'logseq'],
  note: ['note', '笔记', 'notion', 'obsidian'],
  下载: ['下载', 'download', 'aria2', 'idm', 'youtube-dl', 'yt-dlp'],
  download: ['download', '下载', 'aria2', 'yt-dlp'],
  ai: ['ai', 'llm', 'gpt', 'agent', '大模型', '智能体', '生成式', 'claude', 'deepseek'],
  llm: ['llm', 'ai', 'gpt', '大模型', '模型', 'model'],
  agent: ['agent', '智能体', 'ai', 'dsh', 'mcp', 'automation'],
  命令行: ['cli', 'terminal', '命令行', 'shell', 'tui', '终端'],
  cli: ['cli', 'terminal', '命令行', 'shell', 'tui'],
  编辑器: ['editor', 'ide', '编辑器', 'vim', 'neovim', 'vscode', 'code'],
  editor: ['editor', 'ide', '编辑器', 'vim', 'vscode', 'code'],
  数据库: ['database', '数据库', 'sql', 'postgres', 'mysql', 'sqlite', 'redis'],
  database: ['database', '数据库', 'sql', 'postgres', 'mysql'],
  前端: ['frontend', '前端', 'react', 'vue', 'svelte', 'css', 'tailwind'],
  react: ['react', 'vue', '前端', 'frontend', 'next', 'nuxt'],
  视频: ['video', '视频', 'ffmpeg', '剪辑', '播放器', 'player'],
  video: ['video', '视频', 'ffmpeg', 'player'],
  音频: ['audio', '音频', '音乐', 'music', 'ffmpeg', '录音'],
  图片: ['image', '图片', '照片', 'photo', '压缩', 'compress', '格式转换'],
  image: ['image', '图片', 'photo', 'compress'],
  压缩: ['压缩', 'zip', '7z', 'rar', 'compress', 'archive'],
  搜索: ['search', '搜索', '检索', 'find', 'grep', 'ripgrep'],
  search: ['search', '搜索', 'find', 'grep', 'ripgrep'],
  效率: ['productivity', '效率', '提效', 'automation', 'workflow', '自动化'],
  productivity: ['productivity', '效率', 'automation', 'workflow'],
  监控: ['monitor', '监控', '性能', 'performance', 'benchmark', 'top', 'htop'],
  monitor: ['monitor', '监控', 'performance', 'benchmark'],
  安全: ['security', '安全', '加密', 'encrypt', '密码', 'password', 'vault'],
  security: ['security', '安全', 'encrypt', 'vault'],
  网络: ['network', '网络', 'proxy', '代理', 'dns', '抓包', 'capture'],
  network: ['network', '网络', 'proxy', 'dns', 'capture'],
  云: ['cloud', '云', 'kubernetes', 'k8s', 'docker', '容器', 'container'],
  docker: ['docker', 'kubernetes', 'k8s', 'container', '容器', '云原生', 'cloud'],
  测试: ['test', '测试', 'testing', 'e2e', 'unit'],
  test: ['test', '测试', 'testing', 'e2e'],
  部署: ['deploy', '部署', 'ci', 'cd', 'devops', 'pipeline'],
  deploy: ['deploy', '部署', 'devops', 'ci'],
  mcp: ['mcp', 'model context protocol', 'agent', 'dsh'],
  dsh: ['deepseek', 'harness', 'dsh', 'deepseek harness', 'mcp'],
  java: ['java', 'spring', 'springboot', 'jvm', 'kotlin', 'javaweb'],
  spring: ['spring', 'springboot', 'java', 'javaweb', 'boot'],
  rust: ['rust', 'cargo', 'crates', 'rustlang'],
  go: ['go', 'golang'],
  python: ['python', 'pip', 'pypi'],
  git: ['git', 'github', '版本控制', 'version control', 'diff', 'commit'],
  markdown: ['markdown', 'md', 'mdx', '文档'],
  api: ['api', 'rest', 'graphql', '接口', 'sdk'],
};

/** 把任意输入整理成 { version, groups }；无有效组时返回 null */
export function sanitizeSynonyms(raw) {
  const src = raw && typeof raw === 'object' && raw.groups && typeof raw.groups === 'object'
    ? raw.groups
    : raw;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const groups = {};
  let count = 0;
  for (const [key, val] of Object.entries(src)) {
    const k = String(key == null ? '' : key).trim().toLowerCase();
    if (!k || k.length > 40) continue;
    const list = Array.isArray(val) ? val : [];
    const words = [];
    for (const w of list) {
      const s = String(w == null ? '' : w).trim();
      if (!s || s.length > 40) continue;
      if (words.indexOf(s) === -1) words.push(s);
      if (words.length >= 20) break;
    }
    if (!words.length) continue;
    groups[k] = words;
    count++;
  }
  if (!count) return null;
  return { version: SYNONYMS_VERSION, groups: groups };
}

let cache = { mtimeMs: -1, cfg: null };

/** 读同义词表：任何异常都退回内置表，绝不抛错 */
export function loadSynonyms() {
  // 首次运行：文件不存在时落盘一份内置表，方便用户在界面 / 编辑器里直接改
  try {
    if (!fs.existsSync(SYNONYMS_FILE)) {
      writeJSON(SYNONYMS_FILE, { version: SYNONYMS_VERSION, groups: BUILTIN_SYNONYMS });
    }
  } catch { /* 没有写权限也不影响搜索：下面照样走兜底 */ }
  try {
    const st = fs.statSync(SYNONYMS_FILE);
    if (cache.cfg && cache.mtimeMs === st.mtimeMs) return cache.cfg;
    const cfg = sanitizeSynonyms(readJSON(SYNONYMS_FILE, null));
    if (cfg) {
      cache = { mtimeMs: st.mtimeMs, cfg: cfg };
      return cfg;
    }
  } catch { /* 文件读不到：走兜底 */ }
  return { version: SYNONYMS_VERSION, groups: BUILTIN_SYNONYMS };
}

/** 搜索用的同义词映射（hub.expandQuery 用） */
export function getSynonymMap() {
  return loadSynonyms().groups;
}

/** 整体保存；格式不合法或写盘失败会抛错，由 API 层转成错误响应 */
export function saveSynonyms(input) {
  const cfg = sanitizeSynonyms(input);
  if (!cfg) throw new Error('同义词表格式不合法：需要 { groups: { 词: [同义词...] } }');
  writeJSON(SYNONYMS_FILE, cfg);
  try {
    cache = { mtimeMs: fs.statSync(SYNONYMS_FILE).mtimeMs, cfg: cfg };
  } catch {
    cache = { mtimeMs: -1, cfg: cfg };
  }
  return cfg;
}

// 领域配置：config/domains.json 的读写、派生与分类
//
// 设计契约 原则 2：领域不是写死的 8 个，而是用户可增删改的列表。
// 本文件把原来散在 curate.js（QUOTA / MODULE_KEYWORDS）、modules.json（展示信息）、
// sources.json（github.queries）里的东西统一收敛到 domains.json，并提供：
//   - 读写 + CRUD（领域 / 关键词）
//   - 派生：兼容旧代码的 { order, modules }、配额表、GitHub 查询列表
//   - 分类：用各领域的 classify 规则判定条目归属
//
// 兜底原则（违反即失败）：
//   1. loadDomains() 永不抛异常：文件缺失 / 损坏 / 结构非法 → 用 BUILTIN_DOMAINS
//   2. domains.json 不存在时，从旧 modules.json + sources.json 自动推导并落盘（首次运行）
//   3. 分类匹配不到任何领域时返回合理默认值，绝不返回 undefined
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJSON, writeJSON } from './util.js';
// domain-roots.js 不反向依赖 domains.js，静态导入安全（无循环）
import { expandChineseRoots } from './domain-roots.js';
// 删领域要联动处理名下资讯源（C6），否则源继续抓、内容全被丢弃。
// 依赖方向：domains → sources 单向，sources 不 import domains，不会成环。
import { loadFeeds, saveFeeds } from './sources.js';

export const DOMAINS_FILE = path.join(CONFIG_DIR, 'domains.json');
export const MODULES_FILE = path.join(CONFIG_DIR, 'modules.json');
export const SOURCES_FILE = path.join(CONFIG_DIR, 'sources.json');
export const DOMAINS_VERSION = 3;

/** 兜底领域：分类彻底失败时的落点 */
export const FALLBACK_DOMAIN = 'tech';
/** 兜底热点领域：文章没有任何技术特征时的落点（与原 classifyArticle 的语义一致） */
export const FALLBACK_HOT = 'hot';
/** 领域配额缺失时的默认值 */
export const DEFAULT_QUOTA = { article: 6, repo: 8 };
/** 领域分类阈值默认值：低于此分数视为「没有该领域特征」 */
export const DEFAULT_MIN_SCORE = 1.5;
/** 用户自建领域的默认分类优先级（数值越小越优先，100 < 内置的 200+） */
export const DEFAULT_PRIORITY = 100;

/**
 * 分类优先顺序：主题性（用途）领域优先于语言类领域。
 * 这与原 curate.js 里「先按 ppt/office/dsh/ai 主题规则判定，再看主语言」的顺序等价。
 * 内置领域按此顺序拿 200/201/... 的 priority，用户自建领域默认 100 → 天然压过内置。
 */
const CLASSIFY_PRIORITY = ['ppt', 'office', 'dsh', 'ai', 'devtools', 'javaweb', 'tech', 'hot'];

/* ------------------------------------------------------------------ */
/* 全局过滤词（原 curate.js 的 OFF_TOPIC / HOT_ONLY / LIFESTYLE）        */
/* ------------------------------------------------------------------ */

/** 内置全局排除词：明显不属于「互联网 / 技术」圈子的内容（原 OFF_TOPIC） */
export const BUILTIN_GLOBAL_EXCLUDE = [
  '明星', '绯闻', '离婚', '结婚', '综艺', '电视剧', '电影票房', '足球', '篮球', 'NBA',
  '世界杯', '彩票', '星座', '风水', '减肥', '养生', '房价', '楼盘', '招聘', '裁员补偿', '车祸',
];

/** 内置热点词：泛新闻 / 汽车 / 消费电子，属于热点而非技术模块（原 HOT_ONLY） */
export const BUILTIN_HOT_PATTERNS = [
  '早报', '晚报', '日报', '周报', '周刊', '盘点', '一览', '速览', '合集', 'roundup', 'weekly',
  '新车', '车型', '纯电', '混动', '续航', '座舱', '智驾', '自动驾驶', '车机', 'suv', '轿车',
  '手机发布', '新品发布', '开箱', '体验评测', '售价', '预售', '上市', '主板', '显卡', '处理器',
  '芯片', '设备数', '占比', '出货量', '亮相', '曝光', '官宣', '发布会', '鸿蒙', 'harmonyos',
  'ios', '安卓', 'windows 10', 'windows 11',
];

/** 内置生活方式词：消费电子 / 生活内容，只进热点（原 LIFESTYLE） */
export const BUILTIN_LIFESTYLE_PATTERNS = [
  '戒指', '手表', '手环', '耳机', '音箱', '相机', '镜头', '键盘', '鼠标', '充电宝', '穿搭',
  '咖啡', '旅行', '美食', '酒店', '家居', '桌搭', '好物', '开箱', '体验', '评测', '试玩',
  '买了啥', '新玩意', '一日一技', '派早报',
];

/**
 * 内置 8 个领域（默认预设）：modules.json 的展示信息 + QUOTA 配额 +
 * MODULE_KEYWORDS / classifyRepo 正则提炼出的关键词 + sources.json 的 github 查询。
 * 只在 domains.json 与旧配置都读不到时使用，保证功能不中断。
 */
export const BUILTIN_DOMAINS = [
  {
    id: 'hot',
    name: '互联网热点',
    en: 'Buzz',
    icon: '🔥',
    color: '#e8590c',
    desc: '今天全网在讨论什么：科技媒体头条、Hacker News 热榜、行业动态',
    enabled: true,
    builtin: true,
    keywords: [],
    classify: { strong: [], weak: [], languages: [] },
    quota: { article: 16, repo: 0 },
  },
  {
    id: 'ai',
    name: 'AI 前沿',
    en: 'AI Frontier',
    icon: '✦',
    color: '#7048e8',
    desc: '新模型、新产品、新玩法，以及值得动手试的开源 AI 项目',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'created:>=2026-11-04 stars:>800', enabled: true, source: 'builtin', sort: 'stars', perPage: 30 },
      { q: 'created:>=2026-09-05 stars:>3000', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
      { q: 'topic:ai-agents created:>=2026-09-05 stars:>400', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
    ],
    classify: {
      strong: [
        '大模型', '语言模型', '多模态', '智能体', 'agent', 'llm', 'gpt', 'claude', 'gemini', 'openai',
        'anthropic', 'deepseek', 'qwen', 'llama', '微调', '推理', '训练', '生成式', 'aigc', '提示词',
        'rag', 'embedding', 'diffusion', '文生图', '文生视频', 'ai', '人工智能',
      ],
      weak: [
        '模型', '算法', '神经网络', 'transformer', 'token', '算力', 'gpu', 'nvidia', '英伟达',
        '开放权重', '参数', 'benchmark', '评测基准', 'pytorch', 'machine learning',
      ],
      languages: ['python', 'jupyter notebook'],
    },
    quota: { article: 8, repo: 10 },
  },
  {
    id: 'dsh',
    name: 'DSH · Agent',
    en: 'DSH & Agents',
    icon: '◈',
    color: '#0b7285',
    desc: 'DeepSeek Harness、MCP、编码 Agent 与自动化工作流生态',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'created:>=2026-09-05 stars:>300', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
      { q: 'topic:mcp created:>=2026-06-07 stars:>300', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
      { q: 'deepseek harness', enabled: true, source: 'builtin', sort: 'stars', perPage: 15 },
    ],
    classify: {
      strong: ['deepseek harness', 'dsh', 'harness', 'mcp', 'model context protocol', 'deepseek', '编码 agent', 'coding agent', 'claude code', 'codex', 'cursor', '智能体框架'],
      weak: ['agent 框架', 'agent framework', 'agentic', '自动化工作流', 'workflow automation'],
      languages: [],
    },
    quota: { article: 4, repo: 12 },
  },
  {
    id: 'devtools',
    name: '开发工具',
    en: 'Dev Tools',
    icon: '⌘',
    color: '#1c7ed6',
    desc: '命令行、编辑器、终端、自托管服务——能立刻提升手速的软件',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'created:>=2026-09-05 stars:>800', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
      { q: 'topic:developer-tools created:>=2026-06-07 stars:>500', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
    ],
    classify: {
      strong: ['命令行', 'cli', '终端', 'terminal', 'shell', '编辑器', 'editor', 'ide', 'vim', 'neovim', 'vscode', '开发者工具', 'devtool', '调试', 'debug', '重构', '代码审查', 'code review', 'linter', 'formatter'],
      weak: ['程序员', '开发者', '编程', '代码', '开源项目', 'git', 'github', 'gitlab'],
      languages: ['typescript', 'javascript', 'shell', 'lua', 'vue', 'svelte', 'html', 'css'],
    },
    quota: { article: 5, repo: 11 },
  },
  {
    id: 'ppt',
    name: 'PPT · 演示',
    en: 'Slides',
    icon: '▤',
    color: '#e64980',
    desc: '把 Markdown / 大纲 / 文档变成好看幻灯片的开源工具',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'topic:presentation stars:>150', enabled: true, source: 'builtin', sort: 'updated', perPage: 25 },
      { q: 'markdown slides created:>=2025-12-04 stars:>200', enabled: true, source: 'builtin', sort: 'stars', perPage: 20 },
    ],
    classify: {
      // 注意：ppt 不设 languages —— 它的 languages 原本是 html/vue/typescript，
      // 与 devtools 完全重叠，且 ppt 的 priority 最小，导致「任何无强词命中的 TS/HTML/Vue
      // 仓库都被判进 ppt」。PPT 是「用途」领域，应该靠 strong 词判定。
      // deck 也太宽（游戏/硬件语境常见），已收窄为 slide deck / presentation deck。
      strong: ['ppt', '幻灯片', '演示文稿', '演示', 'slide', 'presentation', '汇报', '路演', 'keynote', 'marp', 'reveal.js', 'powerpoint', 'pptx', 'slide deck', 'presentation deck'],
      weak: ['markdown', '排版', '模板', 'template'],
      languages: [],
    },
    quota: { article: 4, repo: 12 },
  },
  {
    id: 'office',
    name: '办公提效',
    en: 'Productivity',
    icon: '◱',
    color: '#0ca678',
    desc: '文档、表格、PDF、截图、剪贴板、自动化——日常工作的效率杠杆',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'created:>=2026-06-07 stars:>500', enabled: true, source: 'builtin', sort: 'stars', perPage: 25 },
      { q: 'topic:productivity stars:>1500', enabled: true, source: 'builtin', sort: 'updated', perPage: 25 },
    ],
    classify: {
      strong: ['办公', 'office', 'excel', 'word', 'docx', 'pdf', '表格', 'spreadsheet', '文档', '笔记', 'notion', 'obsidian', '效率', '提效', '自动化', 'automation', '工作流', '剪贴板', '截图', 'screenshot', '日历', '邮件', '会议'],
      weak: ['快捷键', '插件', '小工具', '工具推荐'],
      languages: [],
    },
    quota: { article: 6, repo: 10 },
  },
  {
    id: 'javaweb',
    name: 'JavaWeb',
    en: 'Java Web',
    icon: '☕',
    color: '#c92a2a',
    desc: 'Spring 生态、后端框架、脚手架与 JVM 相关新项目',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'topic:spring-boot stars:>400', enabled: true, source: 'builtin', sort: 'updated', perPage: 25 },
      { q: 'created:>=2025-12-04 stars:>300', enabled: true, source: 'builtin', sort: 'stars', perPage: 20 },
    ],
    classify: {
      strong: ['java', 'spring', 'springboot', 'spring boot', 'jvm', 'kotlin', 'mybatis', 'jpa', 'hibernate', 'maven', 'gradle', '微服务', 'microservice', '后端', 'backend'],
      weak: ['scala', 'groovy', 'quarkus', 'micronaut'],
      languages: ['java', 'kotlin', 'groovy', 'scala'],
    },
    quota: { article: 4, repo: 12 },
  },
  {
    id: 'tech',
    name: '互联网新技术',
    en: 'New Tech',
    icon: '⚙',
    color: '#5c7cfa',
    desc: '数据库、运行时、协议、云原生与工程实践的新进展',
    enabled: true,
    builtin: true,
    keywords: [
      { q: 'created:>=2026-11-04 stars:>500', enabled: true, source: 'builtin', sort: 'stars', perPage: 30 },
      { q: 'topic:database created:>=2025-12-04 stars:>800', enabled: true, source: 'builtin', sort: 'stars', perPage: 20 },
      { q: 'topic:wasm stars:>1500', enabled: true, source: 'builtin', sort: 'updated', perPage: 15 },
      { q: 'topic:rust created:>=2026-09-05 stars:>500', enabled: true, source: 'builtin', sort: 'stars', perPage: 20 },
    ],
    classify: {
      strong: ['数据库', 'database', 'postgres', 'mysql', 'redis', 'sqlite', 'mongodb', 'kubernetes', 'k8s', 'docker', '云原生', 'devops', 'wasm', 'webassembly', 'rust', 'golang', 'go', '架构', '性能优化', '分布式', '中间件', '编译器', 'runtime', '运行时', '协议', 'http/3', 'quic'],
      weak: ['技术', '工程', '系统设计', '源码', '底层'],
      languages: ['rust', 'go', 'c', 'c++', 'zig'],
    },
    quota: { article: 8, repo: 8 },
  },
];

/* ------------------------------------------------------------------ */
/* 规范化                                                              */
/* ------------------------------------------------------------------ */

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

/** 纯 ASCII slug：把非法字符压成 -，中文会被全部吃掉 */
function toId(input, fallback) {
  const raw = str(input, 60).toLowerCase();
  const slug = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  if (ID_RE.test(slug)) return slug;
  return fallback || '';
}

/**
 * 基于字符串的稳定短哈希（FNV-1a，6 位 36 进制）。
 * 用途：中文领域名没法直接做 slug（`toId` 会把中文全吃掉），
 * 用 `d-` + 稳定哈希生成可预测的 id —— 同一个名字永远得到同一个 id，
 * 不是随机值，便于前端复现和用户理解。
 */
function stableHash(input) {
  const s = String(input == null ? '' : input);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(6, '0').slice(0, 6);
}

/**
 * 由领域名生成 id：
 *   1. 纯英文/数字名 → 直接用 slug（如 "Geotech" → "geotech"）
 *   2. 含中文等无法 slug 的名字 → "d-" + 稳定哈希（如 "岩土工程" → "d-a3f8c1"）
 * 中文名必定走到分支 2，因此「只填中文名」也能拿到稳定可用的 id。
 */
export function makeDomainId(name) {
  const slug = toId(name, '');
  if (slug) return slug;
  return 'd-' + stableHash(str(name, 60).toLowerCase());
}

function toWordList(input, max) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const w of input) {
    const s = str(w, 40);
    if (!s) continue;
    if (out.indexOf(s) === -1) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function toQuota(input) {
  const q = input && typeof input === 'object' ? input : {};
  const num = function (v, d) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(60, Math.round(n)) : d;
  };
  return { article: num(q.article, DEFAULT_QUOTA.article), repo: num(q.repo, DEFAULT_QUOTA.repo) };
}

/**
 * 关键词效果统计（契约 4.4）：{ runs, raw, adopted, lastHitAt }。
 * zeroStreak 是「连续多少次采集 adopted === 0」的计数，用于判定 verdict: dead。
 */
export function toKeywordStats(input) {
  const s = input && typeof input === 'object' ? input : {};
  const num = function (v) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
  };
  const zs = Number(s.zeroStreak);
  return {
    runs: num(s.runs),
    raw: num(s.raw),
    adopted: num(s.adopted),
    lastHitAt: typeof s.lastHitAt === 'string' ? s.lastHitAt.slice(0, 40) : '',
    zeroStreak: Number.isFinite(zs) && zs >= 0 ? Math.min(999, Math.round(zs)) : 0,
  };
}

function toKeyword(input) {
  const k = typeof input === 'string' ? { q: input } : (input && typeof input === 'object' ? input : null);
  if (!k) return null;
  const q = str(k.q, 200);
  if (!q) return null;
  const out = {
    q: q,
    enabled: k.enabled !== false,
    source: str(k.source, 20) || 'manual',
  };
  // 效果统计：只有真出现过才写，避免把每个内置词都塞一个全 0 的 stats
  if (k.stats && typeof k.stats === 'object') out.stats = toKeywordStats(k.stats);
  // 采集参数：从 sources.json 迁移过来的查询会带上这两个字段，用于保持原采集行为
  if (k.sort) out.sort = str(k.sort, 20);
  if (k.perPage != null) {
    const n = Number(k.perPage);
    if (Number.isFinite(n) && n > 0) out.perPage = Math.min(100, Math.round(n));
  }
  if (k.createdAt) out.createdAt = str(k.createdAt, 40);
  return out;
}

/**
 * 时效准入策略（契约 4.3 的延伸，Round 2 新增）。
 *
 * 背景：原 curate.js 的三档星速门槛（365天→300/天、90天→100/天、30天→30/天）
 * 是给「AI / 开发工具」这类高热度赛道设计的。垂直领域（岩土、水利、测绘、
 * 医学影像、法律、财会…）的仓库都是「几百星、几年历史、稳定维护」，
 * 星速永远是个位数，100% 会被清掉——用户建完领域永远看不到内容。
 *
 * 所以时效策略改成**按领域可配**：
 *   strict  —— 现行三档门槛（内置领域默认，保持原有质量）
 *   relaxed —— 放宽到 age>730 才要求 vel>=20（用户自建领域默认）
 *   off     —— 完全不看年龄/星速，只保留 stars 底线与 isJunkRepo
 *
 * 注意：无论哪种模式，isJunkRepo 都必须照跑——那是质量底线，不是时效策略。
 */
export const FRESHNESS_MODES = ['strict', 'relaxed', 'off'];
/** 内置领域的默认策略：维持原行为 */
export const DEFAULT_FRESHNESS_BUILTIN = 'strict';
/** 用户自建领域的默认策略：垂直领域必须放宽，否则永远采不到内容 */
export const DEFAULT_FRESHNESS_USER = 'relaxed';

/** 规范化 freshness：非法值按 builtin 决定默认值 */
function toFreshness(input, builtin) {
  const s = str(input, 10).toLowerCase();
  if (FRESHNESS_MODES.indexOf(s) !== -1) return s;
  return builtin ? DEFAULT_FRESHNESS_BUILTIN : DEFAULT_FRESHNESS_USER;
}

/** 把任意输入整理成一个合法领域；id 不合法时用 fallbackId */
export function sanitizeDomain(input, fallbackId) {
  const d = input && typeof input === 'object' ? input : {};
  const id = toId(d.id, fallbackId);
  if (!id) throw new Error('领域 id 不合法：只允许小写字母、数字、- 和 _');
  const name = str(d.name, 40) || id;
  const cls = d.classify && typeof d.classify === 'object' ? d.classify : {};
  const keywords = [];
  for (const k of (Array.isArray(d.keywords) ? d.keywords : [])) {
    const kw = toKeyword(k);
    if (!kw) continue;
    if (keywords.some(function (x) { return x.q.toLowerCase() === kw.q.toLowerCase(); })) continue;
    keywords.push(kw);
    if (keywords.length >= 40) break;
  }
  const builtin = d.builtin === true;
  const minScore = Number(d.minScore);
  const priority = Number(d.priority);
  return {
    id: id,
    name: name,
    en: str(d.en, 40) || name,
    icon: str(d.icon, 4) || '•',
    color: /^#[0-9a-f]{3,8}$/i.test(str(d.color)) ? str(d.color) : '#888888',
    desc: str(d.desc, 200),
    enabled: d.enabled !== false,
    builtin: builtin,
    keywords: keywords,
    classify: {
      strong: toWordList(cls.strong, 60),
      weak: toWordList(cls.weak, 60),
      languages: toWordList(cls.languages, 20).map(function (x) { return x.toLowerCase(); }),
    },
    quota: toQuota(d.quota),
    // 该领域的额外排除词：命中即丢弃（叠加在全局 globalExclude 之上）
    exclude: toWordList(d.exclude, 40),
    // 分类阈值：低于此分数视为「没有本领域特征」，走兜底
    minScore: Number.isFinite(minScore) && minScore >= 0 ? Math.min(20, minScore) : DEFAULT_MIN_SCORE,
    // 分类优先级：数值越小越优先。内置领域沿用 CLASSIFY_PRIORITY 的次序（200+），
    // 用户自建领域默认 100，天然压过内置领域。
    priority: Number.isFinite(priority) && priority >= 0
      ? Math.min(999, Math.round(priority))
      : (builtin ? 200 + (CLASSIFY_PRIORITY.indexOf(id) === -1 ? 50 : CLASSIFY_PRIORITY.indexOf(id)) : DEFAULT_PRIORITY),
    // 时效准入策略：内置默认 strict（维持原行为），自建默认 relaxed（垂直领域要能采到东西）
    freshness: toFreshness(d.freshness, builtin),
    /**
     * 领域级星数门槛（Round 2 C3）。null = 用全局 sources.json 的 github.minStars。
     * 为什么需要：全局 120 星对 AI/开发工具合适，但岩土/水利这类垂直领域
     * 整个赛道可能就没有几个 120 星以上的仓库，用户会得到「0 条」并以为坏了。
     * 试采和正式采集都读这个值，保证「看到什么就得到什么」。
     *
     * 注意 null 必须保持 null：Number(null) === 0，若只用 Number.isFinite 判断，
     * 会把「跟随全局」悄悄变成「0 星也算」，内置领域的 120 星门槛就失效了。
     */
    minStars: d.minStars == null || d.minStars === ''
      ? null
      : (Number.isFinite(Number(d.minStars)) && Number(d.minStars) >= 0
        ? Math.min(100000, Math.round(Number(d.minStars)))
        : null),
    /**
     * 领域级时间窗（天）。null = 用全局 fresh 窗口（90 天）。
     * 同样是为了垂直领域：岩土领域一个仍在维护的仓库可能是 5 年前建的，
     * 用 90 天窗口会一条都搜不到。放宽窗口 + 保留星数门槛，
     * 捞到的是「有人用」的老项目，而不是垃圾。
     */
    windowDays: d.windowDays == null || d.windowDays === ''
      ? null
      : (Number.isFinite(Number(d.windowDays)) && Number(d.windowDays) > 0
        ? Math.min(3650, Math.round(Number(d.windowDays)))
        : null),
  };
}

/** 整理整份配置；一个有效领域都没有时返回 null */
export function sanitizeDomains(input) {
  const src = Array.isArray(input) ? input : (input && Array.isArray(input.domains) ? input.domains : null);
  if (!src) return null;
  const domains = [];
  const seen = new Set();
  for (const raw of src) {
    let d;
    try {
      d = sanitizeDomain(raw, '');
    } catch {
      continue; // 单个领域 id 非法：丢掉这一个，不影响其它领域
    }
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    domains.push(d);
    if (domains.length >= 50) break;
  }
  if (!domains.length) return null;
  const obj = input && !Array.isArray(input) ? input : {};
  return {
    version: DOMAINS_VERSION,
    globalExclude: sanitizePatterns(obj.globalExclude, BUILTIN_GLOBAL_EXCLUDE, 120),
    hotPatterns: sanitizePatterns(obj.hotPatterns, BUILTIN_HOT_PATTERNS, 120),
    lifestylePatterns: sanitizePatterns(obj.lifestylePatterns, BUILTIN_LIFESTYLE_PATTERNS, 120),
    domains: domains,
  };
}

/** 过滤词列表：显式给了空数组就尊重「清空」，没给才用内置值 */
function sanitizePatterns(input, builtin, max) {
  if (input == null) return builtin.slice();
  if (!Array.isArray(input)) return builtin.slice();
  const out = [];
  for (const w of input) {
    const s = str(w, 40);
    if (!s) continue;
    if (out.indexOf(s) === -1) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 首次运行：从旧配置推导                                               */
/* ------------------------------------------------------------------ */

function cloneBuiltin() {
  return JSON.parse(JSON.stringify(BUILTIN_DOMAINS));
}

/**
 * 从旧配置推导领域表：
 *   - 展示信息（name/en/icon/color/desc）来自 modules.json
 *   - 配额与分类规则来自内置副本（等价于原 curate.js 的 QUOTA / MODULE_KEYWORDS）
 *   - 采集关键词来自 sources.json 的 github.queries（按 module 归组）
 * 旧配置缺失时安静跳过，最后用内置副本补齐，保证一定返回可用配置。
 */
export function migrateFromLegacy() {
  const base = cloneBuiltin();
  const byId = new Map(base.map(function (d) { return [d.id, d]; }));

  // 1) modules.json：展示信息 + 顺序
  const legacyModules = readJSON(MODULES_FILE, null);
  const order = [];
  if (legacyModules && Array.isArray(legacyModules.order)) {
    for (const id of legacyModules.order) {
      const key = toId(id, '');
      if (!key) continue;
      const info = (legacyModules.modules && legacyModules.modules[key]) || {};
      let dom = byId.get(key);
      if (!dom) {
        // 旧配置里有、内置副本里没有的模块：建一个新领域（配额/分类留空，走默认值）
        dom = sanitizeDomain({
          id: key,
          name: info.name || key,
          en: info.en || key,
          icon: info.icon || '•',
          color: info.color || '#888888',
          desc: info.desc || '',
          enabled: true,
          builtin: false,
          keywords: [],
          classify: { strong: [], weak: [], languages: [] },
          quota: DEFAULT_QUOTA,
        });
        base.push(dom);
        byId.set(key, dom);
      } else {
        if (info.name) dom.name = str(info.name, 40);
        if (info.en) dom.en = str(info.en, 40);
        if (info.icon) dom.icon = str(info.icon, 4);
        if (/^#[0-9a-f]{3,8}$/i.test(str(info.color))) dom.color = str(info.color);
        if (info.desc) dom.desc = str(info.desc, 200);
      }
      order.push(key);
    }
  }
  // 内置但旧配置没提到的领域，按内置顺序补在后面
  for (const d of base) if (order.indexOf(d.id) === -1) order.push(d.id);

  // 2) sources.json：github.queries → 各领域 keywords
  const legacySources = readJSON(SOURCES_FILE, null);
  const queries = legacySources && legacySources.github && Array.isArray(legacySources.github.queries)
    ? legacySources.github.queries
    : null;
  if (queries) {
    const grouped = new Map();
    for (const q of queries) {
      if (!q || !q.q) continue;
      const key = toId(q.module, '') || FALLBACK_DOMAIN;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(q);
    }
    for (const [key, list] of grouped) {
      const dom = byId.get(key);
      if (!dom) continue; // 查询指向的模块已不存在：跳过（不丢数据，只是本次不迁移）
      const kws = [];
      for (const q of list) {
        const kw = toKeyword({
          q: q.q,
          enabled: true,
          source: 'builtin',
          sort: q.sort || 'stars',
          perPage: q.perPage || 25,
        });
        if (kw && !kws.some(function (x) { return x.q === kw.q; })) kws.push(kw);
      }
      if (kws.length) dom.keywords = kws;
    }
  }

  // 3) 按推导出的顺序排列
  const sorted = [];
  for (const id of order) {
    const d = byId.get(id);
    if (d && sorted.indexOf(d) === -1) sorted.push(d);
  }
  for (const d of base) if (sorted.indexOf(d) === -1) sorted.push(d);
  // 旧配置里没有过滤词，一律用内置值（等价于原 curate.js 的三个常量）
  return sanitizeDomains({
    version: DOMAINS_VERSION,
    globalExclude: BUILTIN_GLOBAL_EXCLUDE,
    hotPatterns: BUILTIN_HOT_PATTERNS,
    lifestylePatterns: BUILTIN_LIFESTYLE_PATTERNS,
    domains: sorted,
  });
}

/* ------------------------------------------------------------------ */
/* 读写                                                                */
/* ------------------------------------------------------------------ */

let cache = { mtimeMs: -1, cfg: null };

function fallbackConfig() {
  return {
    version: DOMAINS_VERSION,
    globalExclude: BUILTIN_GLOBAL_EXCLUDE.slice(),
    hotPatterns: BUILTIN_HOT_PATTERNS.slice(),
    lifestylePatterns: BUILTIN_LIFESTYLE_PATTERNS.slice(),
    domains: cloneBuiltin(),
  };
}

/**
 * 把 domains 派生出的兼容结构写回 modules.json（旧代码 / 前端仍在读它）。
 *
 * Round 1 P2 修正：只在 saveDomains() 里调用，不在 loadDomains() 里写盘。
 * 原因：loadDomains() 是高频只读路径，多进程（server + 采集子进程）同时读时会
 * 竞争写同一个文件；改成只在真正改配置时同步，消除竞态。
 */
function syncModulesFile(cfg) {
  try {
    const next = deriveModulesConfig(cfg);
    const cur = readJSON(MODULES_FILE, null);
    if (cur && JSON.stringify(cur) === JSON.stringify(next)) return;
    writeJSON(MODULES_FILE, next);
  } catch {
    // 写不了就不写：旧 modules.json 仍在，流程不受影响
  }
}

/**
 * 读领域配置。永不抛异常：
 *   domains.json 缺失 → 从旧配置推导并落盘（首次运行）
 *   文件损坏 / 结构非法 → 内置副本兜底
 *
 * 注意：本函数只读不写（除了「文件不存在」这一首次运行场景），避免多进程写竞争。
 */
export function loadDomains() {
  let st = null;
  try {
    st = fs.statSync(DOMAINS_FILE);
  } catch {
    st = null;
  }

  if (!st) {
    // 首次运行（或用户删了文件）：从旧配置推导，并落盘
    const migrated = migrateFromLegacy() || fallbackConfig();
    try {
      writeJSON(DOMAINS_FILE, migrated);
      syncModulesFile(migrated);
      cache = { mtimeMs: fs.statSync(DOMAINS_FILE).mtimeMs, cfg: migrated };
    } catch {
      cache = { mtimeMs: -1, cfg: migrated };
    }
    return migrated;
  }

  if (cache.cfg && cache.mtimeMs === st.mtimeMs) return cache.cfg;
  try {
    const cfg = sanitizeDomains(readJSON(DOMAINS_FILE, null));
    if (cfg) {
      cache = { mtimeMs: st.mtimeMs, cfg: cfg };
      return cfg;
    }
  } catch {
    // 解析失败：走兜底
  }
  // 文件存在但内容不可用：内置副本兜底（不覆盖用户的坏文件，方便他手动修）
  return fallbackConfig();
}

/** 写回领域配置；格式非法或写盘失败会抛错，由 API 层转成错误响应 */
export function saveDomains(cfg) {
  const next = sanitizeDomains(cfg);
  if (!next) throw new Error('领域配置不合法：至少需要一个领域，且 id 只能是字母数字下划线');
  writeJSON(DOMAINS_FILE, next);
  try {
    cache = { mtimeMs: fs.statSync(DOMAINS_FILE).mtimeMs, cfg: next };
  } catch {
    cache = { mtimeMs: -1, cfg: next };
  }
  syncModulesFile(next);
  return next;
}

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

/** 取单个领域（含 disabled），找不到返回 null */
export function getDomain(id) {
  const key = str(id, 40);
  if (!key) return null;
  return loadDomains().domains.find(function (d) { return d.id === key; }) || null;
}

/** 只要 enabled 的领域 */
export function listEnabledDomains() {
  return loadDomains().domains.filter(function (d) { return d.enabled !== false; });
}

/** 配额表：{ 领域id: {article, repo} }，缺失项用默认值补齐 */
export function getQuotaMap() {
  const map = {};
  for (const d of loadDomains().domains) map[d.id] = d.quota || { ...DEFAULT_QUOTA };
  return map;
}

/** 单个领域的配额（找不到用默认值，绝不返回 undefined） */
export function getQuota(id) {
  const d = getDomain(id);
  return (d && d.quota) || { ...DEFAULT_QUOTA };
}

/**
 * 时效准入策略表：{ 领域id: 'strict' | 'relaxed' | 'off' }。
 * curate.js 用它决定某个仓库该按哪套年龄/星速门槛过滤。
 * 找不到的领域按 strict 处理（保守：不认识的东西不要放宽）。
 */
export function getFreshnessMap() {
  const map = {};
  for (const d of loadDomains().domains) {
    map[d.id] = d.freshness || (d.builtin ? DEFAULT_FRESHNESS_BUILTIN : DEFAULT_FRESHNESS_USER);
  }
  return map;
}

/** 单个领域的时效策略（找不到按 strict，永不返回 undefined） */
export function getFreshness(id) {
  const d = getDomain(id);
  if (!d) return DEFAULT_FRESHNESS_BUILTIN;
  return d.freshness || (d.builtin ? DEFAULT_FRESHNESS_BUILTIN : DEFAULT_FRESHNESS_USER);
}

/**
 * 各时效策略的「可解释底线」（Round 2 修正 C2）。
 *
 * 三条正向信号，满足任意一条就放行：
 *   涨得快（vel >= minVelocity） / 有人用（stars >= minStars） / 还在维护（maxIdleDays 内有 push）
 *
 * 关于档位顺序（P2-1）：必须是 strict 严于 relaxed、relaxed 严于 off，
 * 否则「最宽」反而比「宽松」更难通过，用户完全无法理解。
 * 上一轮 off.minStars=100 > relaxed.minStars=50，导致
 * 「★60 / 5 年前 / 闲置 900 天」在 relaxed 下过、在 off 下被拒 —— 语义倒挂。
 * 现在 minStars 随档位单调不增：strict(三档星速) → relaxed(50) → off(30)。
 *
 * 关于 maxIdleDays = 730：
 *   上一轮设 180 天，PM 实测把 101 个 ★≥50 的真实垂直领域仓库误杀 40 个（40%），
 *   其中 jblindsay/whitebox-tools（★1235，闲置 200 天）是水文/地质最主流的工具之一。
 *   垂直领域的维护节奏本来就慢——两年没动才叫「明确废弃」。
 */
export const FRESHNESS_FLOORS = {
  relaxed: { minStars: 50, minVelocity: 1, maxIdleDays: 730 },
  off: { minStars: 30, minVelocity: 1, maxIdleDays: 730 },
};

/** 仓库是否还在维护；拿不到 push 时间返回 null（表示「无法判断」，不要因此拒掉） */
function maintained(item, maxIdleDays) {
  const pushed = item && item.pushedAt ? Date.parse(item.pushedAt) : NaN;
  if (!Number.isFinite(pushed)) return null;
  return (Date.now() - pushed) / 86400000 <= maxIdleDays;
}

/**
 * 判断一个仓库是否通过「时效准入」。
 *
 * 这是从 curate.js 抽出来的纯函数，目的是让它可被单元测试直接覆盖，
 * 而不必构造整条 buildEdition 流水线。
 *
 * @param {number} ageDays 仓库年龄（天）
 * @param {number} velocity 星速（星/天）
 * @param {string} mode strict | relaxed | off
 * @param {object} [item] 可选：判断「最近是否还在维护」时传入（读 item.stars / item.pushedAt）
 * @returns {{ pass: boolean, reason: string }}
 */
export function freshnessGate(ageDays, velocity, mode, item) {
  const age = Number(ageDays);
  const vel = Number(velocity);
  const a = Number.isFinite(age) ? age : 9999;
  const v = Number.isFinite(vel) ? vel : 0;

  // strict：现行三档门槛，原样保留（内置领域用）
  if (mode !== 'relaxed' && mode !== 'off') {
    if (a > 365) {
      if (v < 300) return { pass: false, reason: 'strict:age>365&vel<300' };
    } else if (a > 90) {
      if (v < 100) return { pass: false, reason: 'strict:age>90&vel<100' };
    } else if (a > 30) {
      if (v < 30) return { pass: false, reason: 'strict:age>30&vel<30' };
    }
    return { pass: true, reason: 'strict' };
  }

  const floor = FRESHNESS_FLOORS[mode];
  const stars = Number(item && item.stars);
  const hasStars = Number.isFinite(stars) ? stars : null;
  const alive = maintained(item, floor.maxIdleDays);

  /**
   * 判定顺序（Round 2 修正 C2 第二轮）：
   *   1. 先看「有人用 / 涨得快」这两条正向信号 —— 它们是最强的证据，
   *      满足任意一条就该放行，不该再被闲置时长否掉。
   *   2. 都没满足时，才用「还在维护」兜底。
   *   3. 三个都没有 → 拒。
   *
   * 上一轮把 abandoned 放在最前面（先判死再判活），结果是
   * `jblindsay/whitebox-tools`（★1235，闲置 200 天）这种水文/地质主流工具被拒——
   * ★1235 明明是「有人用」的铁证，却被「半年没 push」一票否决。
   * PM 实测 101 个 ★≥50 的真实垂直领域仓库里被这样误杀 40 个（40%）。
   *
   * 现在「年久失修」只在「既没有星数、也没有星速」时才作为拒因，
   * 也就是 PM 说的：明确废弃 = 没人用 + 也不涨，而不是「半年没 push」。
   */
  if (v >= floor.minVelocity) return { pass: true, reason: mode + ':velocity' };
  if (hasStars != null && hasStars >= floor.minStars) return { pass: true, reason: mode + ':stars' };
  if (alive === true) return { pass: true, reason: mode + ':maintained' };

  // 走到这里：星数不够、星速不够、也不在维护。
  // 没有 push 时间（数据源缺失 / 纯单测）时，只要星速不是 0 就放过，避免误杀。
  if (alive == null && hasStars == null && v > 0) {
    return { pass: true, reason: mode + ':velocity-fallback' };
  }
  // 有 push 时间且确实很久没动，且前面三条正向信号都没满足 → 判定为废弃
  if (alive === false) return { pass: false, reason: mode + ':abandoned' };
  return { pass: false, reason: mode + ':below-floor' };
}

/* ------------------------------------------------------------------ */
/* 领域 CRUD                                                           */
/* ------------------------------------------------------------------ */

/**
 * 用中文词根表给新领域生成初始 classify 词表。
 * 只填中文名的用户不该建出一个「永远匹配不到任何内容」的空壳领域。
 *
 * 返回 { strong: [...], weak: [...] }：
 *   strong ← 词根表里命中的中文触发词 + 对应的英文词根（能命中 GitHub 的英文仓库）
 *   weak   ← 留空（初始不宜太宽，用户可按需补）
 */
function seedClassifyFromRoots(name, desc) {
  try {
    const clues = [name, desc].filter(Boolean).join(' ');
    const r = expandChineseRoots(clues);
    const strong = [];
    for (const m of r.matched) {
      for (const zh of m.zh) if (strong.indexOf(zh) === -1) strong.push(zh);
    }
    for (const en of r.en) if (strong.indexOf(en) === -1) strong.push(en);
    return { strong: strong.slice(0, 20), weak: [] };
  } catch {
    return { strong: [], weak: [] };
  }
}

export function addDomain(patch) {
  const cfg = loadDomains();
  const p = patch && typeof patch === 'object' ? patch : {};
  const name = str(p.name, 40) || '新领域';
  // 显式给了合法 id 就用它；否则从 name 派生（中文名 → d- + 稳定哈希）
  let id = toId(p.id, '');
  if (!id) {
    const base = makeDomainId(name);
    id = base;
    // 撞车加序号：同一个名字重复创建 → d-a3f8c1 / d-a3f8c1-2 / d-a3f8c1-3
    let n = 2;
    while (cfg.domains.some(function (d) { return d.id === id; })) {
      id = `${base}-${n++}`.slice(0, 32);
      if (n > 99) throw new Error('无法生成唯一领域 id，请手动指定 id');
    }
  }
  if (cfg.domains.some(function (d) { return d.id === id; })) {
    throw new Error('领域 id 已存在：' + id);
  }
  const dom = sanitizeDomain({ ...p, id: id, builtin: false }, id);

  // 契约 4.1 说「只填中文名即可」。但只有名字、没有任何 classify 词的领域
  // 永远匹配不到东西，用户建完发现采不到内容会以为坏了。
  // 所以这里用词根表给个初始词表：中文词进 strong（直接命中中文标题），
  // 英文词根同时进 strong（能命中 GitHub 的英文仓库名/描述）。
  // 用户后续可以随时改；显式传了 classify 就完全尊重用户的。
  if (!dom.classify.strong.length && !dom.classify.weak.length) {
    try {
      const seed = seedClassifyFromRoots(name, p.desc);
      if (seed.strong.length) {
        dom.classify.strong = seed.strong;
        if (seed.weak.length) dom.classify.weak = seed.weak;
        dom.classifySeeded = true;
      }
    } catch { /* 词根表不可用就不补，不影响建领域 */ }
  }

  cfg.domains.push(dom);
  saveDomains(cfg);
  return dom;
}

export function updateDomain(id, patch) {
  const cfg = loadDomains();
  const key = str(id, 40);
  const idx = cfg.domains.findIndex(function (d) { return d.id === key; });
  if (idx === -1) throw new Error('领域不存在：' + key);
  const p = patch && typeof patch === 'object' ? patch : {};
  // id 不允许改（数据归属靠它），其它字段按白名单合并
  const merged = { ...cfg.domains[idx], ...p, id: cfg.domains[idx].id };
  if (p.classify && typeof p.classify === 'object') {
    merged.classify = { ...cfg.domains[idx].classify, ...p.classify };
  }
  if (p.quota && typeof p.quota === 'object') {
    merged.quota = { ...cfg.domains[idx].quota, ...p.quota };
  }
  if (Array.isArray(p.keywords)) merged.keywords = p.keywords;
  const next = sanitizeDomain(merged, cfg.domains[idx].id);
  cfg.domains[idx] = next;
  saveDomains(cfg);
  return next;
}

/**
 * 删除领域。
 * 注意：不允许删到 0 个——采集 / 渲染 / 分类都至少需要一个落点领域，
 * 删空会让「分类兜底」无处可去。想彻底换血请先建新领域再删旧的。
 */
export function removeDomain(id) {
  const cfg = loadDomains();
  const key = str(id, 40);
  const idx = cfg.domains.findIndex(function (d) { return d.id === key; });
  if (idx === -1) throw new Error('领域不存在：' + key);
  const removed = cfg.domains[idx];
  // 契约原则 2：内置领域只能禁用，不能删除（否则「恢复默认」就无从谈起）
  if (removed.builtin) throw new Error('内置领域不能删除，请改用禁用（enabled: false）');
  if (cfg.domains.length <= 1) throw new Error('至少要保留一个领域，无法删除最后一个');

  // 联动处理名下的资讯源（C6）。
  //
  // 原来的行为是只删领域，源留在 feeds.json 且 enabled:true——
  // 采集时照样抓 40 条原始条目，最后因为领域不存在**全部静默丢弃**，
  // 白白消耗抓取时间和网络。用户看不到任何报错，只觉得「采集变慢了」。
  //
  // 处理方式（不删除，只处理归属）：
  //   ① 源只属于这个领域 → 禁用（enabled:false）。不删是因为用户可能误删领域，
  //      留着以后能「恢复」；禁用后采集不会再抓它。
  //   ② 源还属于别的领域（多领域共享）→ 只把这个领域从 domains 里摘掉，保持启用。
  // 返回值里带上处理明细，前端据此提示「这个领域有 N 个资讯源，已一并停用」。
  let feedsDisabled = 0;
  let feedsUnlinked = 0;
  try {
    const feedCfg = loadFeeds();
    let changed = false;
    for (const f of feedCfg.feeds) {
      const owned = Array.isArray(f.domains) && f.domains.length
        ? f.domains.slice()
        : (f.domain ? [f.domain] : []);
      if (owned.indexOf(key) === -1) continue;
      const rest = owned.filter(function (x) { return x !== key; });
      if (rest.length === 0) {
        // 只属于被删领域 → 禁用
        f.enabled = false;
        f.domains = [];
        if (f.domain === key) f.domain = '';
        feedsDisabled++;
      } else {
        // 还有别的领域在用 → 只摘掉本领域归属
        f.domains = rest;
        if (f.domain === key) f.domain = rest[0];
        feedsUnlinked++;
      }
      changed = true;
    }
    if (changed) saveFeeds(feedCfg);
  } catch { /* 源配置读不到也不该阻断删领域 */ }

  cfg.domains.splice(idx, 1);
  saveDomains(cfg);
  return {
    removed: removed.id,
    domains: cfg.domains,
    feedsDisabled: feedsDisabled,
    feedsUnlinked: feedsUnlinked,
  };
}

/* ------------------------------------------------------------------ */
/* 关键词 CRUD                                                         */
/* ------------------------------------------------------------------ */

export function addKeyword(domainId, kw) {
  const cfg = loadDomains();
  const key = str(domainId, 40);
  const dom = cfg.domains.find(function (d) { return d.id === key; });
  if (!dom) throw new Error('领域不存在：' + key);
  const item = toKeyword(kw);
  if (!item) throw new Error('关键词不合法：需要 { q: "..." }');
  if (!item.source || item.source === 'builtin') item.source = 'manual';
  item.createdAt = item.createdAt || new Date().toISOString();
  if (dom.keywords.some(function (k) { return k.q.toLowerCase() === item.q.toLowerCase(); })) {
    throw new Error('关键词已存在：' + item.q);
  }
  if (dom.keywords.length >= 40) throw new Error('单个领域最多 40 个关键词');
  dom.keywords.push(item);
  saveDomains(cfg);
  return { domain: dom.id, keyword: item, keywords: dom.keywords };
}

export function removeKeyword(domainId, q) {
  const cfg = loadDomains();
  const key = str(domainId, 40);
  const dom = cfg.domains.find(function (d) { return d.id === key; });
  if (!dom) throw new Error('领域不存在：' + key);
  const target = str(q, 200).toLowerCase();
  if (!target) throw new Error('缺少要删除的关键词 q');
  const before = dom.keywords.length;
  dom.keywords = dom.keywords.filter(function (k) { return k.q.toLowerCase() !== target; });
  if (dom.keywords.length === before) throw new Error('关键词不存在：' + q);
  saveDomains(cfg);
  return { domain: dom.id, removed: q, keywords: dom.keywords };
}

/** 改词 / 启用停用：patch = { to, enabled } */
export function updateKeyword(domainId, from, patch) {
  const cfg = loadDomains();
  const key = str(domainId, 40);
  const dom = cfg.domains.find(function (d) { return d.id === key; });
  if (!dom) throw new Error('领域不存在：' + key);
  const target = str(from, 200).toLowerCase();
  if (!target) throw new Error('缺少要修改的关键词 from');
  const kw = dom.keywords.find(function (k) { return k.q.toLowerCase() === target; });
  if (!kw) throw new Error('关键词不存在：' + from);
  const p = patch && typeof patch === 'object' ? patch : {};
  if (p.to != null) {
    const to = str(p.to, 200);
    if (!to) throw new Error('新关键词不能为空');
    if (to.toLowerCase() !== target && dom.keywords.some(function (k) { return k.q.toLowerCase() === to.toLowerCase(); })) {
      throw new Error('关键词已存在：' + to);
    }
    kw.q = to;
  }
  if (p.enabled != null) kw.enabled = p.enabled !== false;
  if (p.source) kw.source = str(p.source, 20);
  saveDomains(cfg);
  return { domain: dom.id, keyword: kw, keywords: dom.keywords };
}

/* ------------------------------------------------------------------ */
/* 派生：兼容旧代码                                                     */
/* ------------------------------------------------------------------ */

/**
 * 派生 { order, modules }（modules.json 的结构）。
 * 只含 enabled 的领域；一个都没启用时退回全部领域，避免渲染层拿到空 order 崩掉。
 */
export function deriveModulesConfig(input) {
  const cfg = input && Array.isArray(input.domains) ? input : loadDomains();
  let list = cfg.domains.filter(function (d) { return d.enabled !== false; });
  /**
   * 用户把**所有**领域都禁用时的行为（Round 2 第三轮明确化）：
   * 回退到「全部领域」，也就是**无视禁用**。
   *
   * 为什么这样选：这里产出的是 buildEdition 的模块顺序表，它决定内容怎么归堆，
   * 不是「要不要采集」。全部禁用时如果返回空 order，buildEdition 会把所有内容
   * 堆进 uncategorized，用户会看到一整版「未分类」，比看到领域名更糟。
   * 而且「全部禁用」几乎总是误操作（想静音某个领域，却全勾掉了），
   * 这时保持领域可见、内容照常归堆，用户更容易发现自己干了什么。
   *
   * 注意：真正决定「采不采」的是 deriveGithubQueries，它严格尊重 enabled，
   * 所以全部禁用时确实一条都不会去搜——这里的回退不会让采集偷偷继续。
   */
  if (!list.length) list = cfg.domains;
  if (!list.length) list = cloneBuiltin();
  const order = [];
  const modules = {};
  for (const d of list) {
    order.push(d.id);
    modules[d.id] = { name: d.name, en: d.en, icon: d.icon, color: d.color, desc: d.desc };
  }
  return { order: order, modules: modules };
}

/** 派生 GitHub 采集查询：只取启用领域的启用关键词 */
export function deriveGithubQueries(input) {
  const cfg = input && Array.isArray(input.domains) ? input : loadDomains();
  const out = [];
  for (const d of cfg.domains) {
    if (d.enabled === false) continue;
    for (const k of d.keywords || []) {
      if (k.enabled === false || !k.q) continue;
      const q = { module: d.id, q: k.q, sort: k.sort || 'stars', perPage: k.perPage || 25 };
      // 领域级星数门槛（Round 2 C3）：垂直领域的仓库本来就小众，
      // 全局 120 星会把岩土、水利这类领域清空。带上领域自己的门槛，
      // 让「试采看到什么」和「正式采集得到什么」用同一个数字。
      if (d.minStars != null) q.minStars = d.minStars;
      // 领域级时间窗（Round 2 C3 第二轮）：不传下去的话这个输入框就是装饰品。
      // github.js 会把它编译进 created:>=，覆盖关键词里写死的日期。
      if (d.windowDays != null) q.windowDays = d.windowDays;
      if (!out.some(function (x) { return x.q === q.q && x.module === q.module; })) out.push(q);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 分类                                                                */
/* ------------------------------------------------------------------ */

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 短英文词的「反例」名单：这些词做子串匹配会大量误伤，必须排除。
 * 例：word 命中 password/keyword，rust 命中 trust，java 命中 javascript。
 * 原 curate.js 是用 `/\bjava\b(?!script)/` 这种手工正则处理的，这里统一成配置化名单。
 */
const WORD_NEGATIVE = {
  java: ['javascript', 'js'],
  rust: ['trust', 'trustless', 'frustrat'],
  word: ['password', 'keyword', 'passwords', 'keywords', 'wordpress', 'sword', 'foreword', 'afterword'],
  go: ['django', 'golang', 'google', 'good', 'logo', 'category'],
  ai: ['said', 'mail', 'rail', 'wait', 'chain', 'domain', 'again', 'available', 'detail', 'maintain'],
  c: ['css', 'cli', 'cpu', 'c++', 'c#'],
  r: ['react', 'rust', 'ruby', 'redis', 'rest', 'runtime'],
  ppt: [],
};

/** 转义正则特殊字符 */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把一个关键词编译成匹配函数。
 *
 * 关键修正（Round 1 P1-1）：**所有英文词一律走词边界**，不再对 >3 字符的词做裸子串匹配。
 * 原实现对长英文词用 indexOf，导致真实数据被污染：
 *   password-manager → office（password 含 word）
 *   trustless bridge → tech（trust 含 rust）
 *   React 库(lang=TypeScript) → javaweb（JavaScript 含 java）
 *
 * 允许词尾复数/派生：用 `(?:s|es)?` 兼容 presentations / editors，
 * 但不允许词头/词中命中，避免 password 命中 word。
 */
function matcherFor(word) {
  const w = str(word, 40).toLowerCase();
  if (!w) return null;
  // 中文没有词边界，子串匹配即可
  if (CJK_RE.test(w)) return function (text) { return text.indexOf(w) !== -1; };

  // 多词短语（"slope stability" / "model context protocol"）：允许内部空白灵活，整体加边界
  const isPhrase = /\s/.test(w);
  const body = w.split(/\s+/).map(escapeRe).join('[\\s-]+');
  // 词尾允许复数：deck → decks，slide → slides
  const tail = isPhrase ? '' : '(?:s|es)?';
  const negatives = (WORD_NEGATIVE[w] || []).map(escapeRe);

  let re;
  try {
    // 反例用负向前瞻挡掉：java(?!script)
    const guard = negatives.length ? '(?!(?:' + negatives.join('|') + ')(?:[^a-z0-9]|$))' : '';
    re = new RegExp('(^|[^a-z0-9])' + guard + body + tail + '($|[^a-z0-9])');
  } catch {
    return function (text) { return text.indexOf(w) !== -1; };
  }
  return function (text) { return re.test(text); };
}

/** 返回命中的词（用于诊断 reason），最多 6 个 */
function hitsOf(text, matchers) {
  const out = [];
  for (const m of matchers) {
    const w = m(text);
    if (w) {
      out.push(w);
      if (out.length >= 6) break;
    }
  }
  return out;
}

/** 把词表编译成「命中即返回该词」的匹配器数组 */
function compileWords(words) {
  const out = [];
  for (const raw of words || []) {
    const w = str(raw, 40);
    if (!w) continue;
    const test = matcherFor(w);
    if (!test) continue;
    out.push(function (text) { return test(text) ? w : ''; });
  }
  return out;
}

let ruleCache = { mtimeMs: -1, rules: null, patterns: null };

/** 编译后的规则（按 domains.json 的 mtime 缓存；文件改动后自动失效） */
function compiledRules() {
  let mtimeMs = -1;
  try { mtimeMs = fs.statSync(DOMAINS_FILE).mtimeMs; } catch { mtimeMs = -1; }
  if (ruleCache.rules && ruleCache.mtimeMs === mtimeMs) return ruleCache;
  const cfg = loadDomains();
  const rules = cfg.domains.map(function (d, i) {
    return {
      id: d.id,
      enabled: d.enabled !== false,
      builtin: d.builtin === true,
      strong: compileWords(d.classify.strong),
      weak: compileWords(d.classify.weak),
      languages: (d.classify.languages || []).map(function (x) { return x.toLowerCase(); }),
      exclude: compileWords(d.exclude),
      minScore: Number.isFinite(d.minScore) ? d.minScore : DEFAULT_MIN_SCORE,
      priority: Number.isFinite(d.priority) ? d.priority : DEFAULT_PRIORITY,
      order: i,
    };
  });
  ruleCache = {
    mtimeMs: mtimeMs,
    rules: rules,
    patterns: {
      globalExclude: compileWords(cfg.globalExclude),
      hot: compileWords(cfg.hotPatterns),
      lifestyle: compileWords(cfg.lifestylePatterns),
      globalExcludeWords: cfg.globalExclude || [],
      hotWords: cfg.hotPatterns || [],
      lifestyleWords: cfg.lifestylePatterns || [],
    },
  };
  return ruleCache;
}

/** 是否有任何可用的分类规则（没有时 curate.js 会退回内置正则表） */
export function hasClassifyRules() {
  return compiledRules().rules.some(function (r) {
    return r.enabled && (r.strong.length || r.weak.length || r.languages.length);
  });
}

/** 全局过滤词（原 OFF_TOPIC / HOT_ONLY / LIFESTYLE）：供 curate.js 使用 */
export function getGlobalPatterns() {
  const p = compiledRules().patterns;
  return {
    exclude: p.globalExclude,
    hot: p.hot,
    lifestyle: p.lifestyle,
    excludeWords: p.globalExcludeWords,
    hotWords: p.hotWords,
    lifestyleWords: p.lifestyleWords,
  };
}

/**
 * 领域裁决：分数 > 优先级（数值小优先）> 配置顺序。
 * 用户自建领域默认 priority=100，内置领域 200+，因此「岩土工程」这类新领域
 * 在同等命中下会压过内置领域——这正是产品经理要求的语义。
 */
function better(a, b) {
  if (!b) return true;
  if (a.score !== b.score) return a.score > b.score;
  if (a.strong !== b.strong) return a.strong > b.strong;
  if (a.priority !== b.priority) return a.priority < b.priority;
  return a.order < b.order;
}

function allDomains() {
  return loadDomains().domains;
}

/**
 * 分类失败时的兜底领域：优先条目自带的 module，其次 hot / tech，最后第一个领域。
 * 关键：永不返回 undefined。
 *
 * @param {object} item
 * @param {boolean} preferHot
 * @param {Set<string>} avoid 这些领域不能被选为兜底（被领域级 exclude 命中的领域）。
 *   不加这一步会出现「排除后原地复活」：条目被 X 排除，兜底又把它送回 X。
 */
function fallbackDomain(item, preferHot, avoid) {
  const skip = avoid instanceof Set ? avoid : new Set();
  // 兜底只能落到「启用」的领域：禁用意味着用户不想再看到它，
  // 把内容塞进禁用领域等于变相绕过用户的开关。
  const list = allDomains().filter(function (d) { return !skip.has(d.id) && d.enabled !== false; });
  const ids = list.map(function (d) { return d.id; });
  const own = str(item && item.module, 40);
  if (own && ids.indexOf(own) !== -1) return own;
  if (preferHot && ids.indexOf(FALLBACK_HOT) !== -1) return FALLBACK_HOT;
  if (ids.indexOf(FALLBACK_DOMAIN) !== -1) return FALLBACK_DOMAIN;
  const picked = list[0];
  return picked ? picked.id : '';
}

function classifyRepoByRules(item, rules, avoid) {
  const head = [item.title, item.description].filter(Boolean).join(' ').toLowerCase();
  const topics = (item.topics || []).join(' ').toLowerCase();
  const topicText = `${head} ${topics}`;
  const lang = str(item.language, 40).toLowerCase();

  /**
   * 仓库打分：与文章分类用**同一套分值**（strong ×3 + weak ×1.2），
   * 这样 minScore 的语义在两种条目上完全一致，用户调一个阈值就能同时管住两边。
   * 原来的仓库打分是 strong ×2 + weak ×1，阈值含义和文章对不上，用户调了会困惑。
   */
  const repoScore = (r, text) => {
    const s = hitsOf(text, r.strong);
    const w = hitsOf(text, r.weak);
    return { hits: s.concat(w), strong: s.length, raw: s.length * 3 + w.length * 1.2 };
  };
  const thresholdOf = (r) => (r.minScore != null ? r.minScore : DEFAULT_MIN_SCORE);

  /**
   * Round 1 P1-4 修正：用户领域（builtin:false）的 strong + weak 必须在「语言先验」之前评估，
   * 且必须遵守自己的 minScore。原实现有两个洞：
   *   1. 先按 strong 判定、再按语言判定、最后才看 weak → 用户只填 weak 词时被语言先验抢走
   *   2. strong 那一轮没有 minScore、也没有排除用户领域 → 用户领域在第一步被阈值挡下后，
   *      又会在第二步被同一个领域以「1 次 strong 命中」捡回来，阈值形同虚设
   */
  let userBest = null;
  for (const r of rules) {
    if (!r.enabled || r.builtin) continue;
    const sc = repoScore(r, topicText);
    if (!sc.hits.length) continue;
    if (sc.raw < thresholdOf(r)) continue;
    const cand = { id: r.id, score: sc.raw, strong: sc.strong, priority: r.priority, order: r.order, hits: sc.hits };
    if (better(cand, userBest)) userBest = cand;
  }
  if (userBest) {
    return { domain: userBest.id, confident: true, matchedDomain: userBest.id, reason: 'user-keyword:' + userBest.hits.join(',') };
  }

  // 1) 内置领域：有强词命中就走强词（同样遵守各自的 minScore）
  let best = null;
  for (const r of rules) {
    if (!r.enabled || r.builtin === false || !r.strong.length) continue;
    const sc = repoScore(r, topicText);
    if (!sc.strong || sc.raw < thresholdOf(r)) continue;
    const cand = { id: r.id, score: sc.raw, strong: sc.strong, priority: r.priority, order: r.order, hits: sc.hits };
    if (better(cand, best)) best = cand;
  }
  if (best) return { domain: best.id, confident: true, matchedDomain: best.id, reason: 'strong:' + best.hits.join(',') };

  // 2) 主语言是最强信号：一个 Rust 项目不会因为描述里提到 java 就变成 JavaWeb
  if (lang) {
    let byLang = null;
    for (const r of rules) {
      if (!r.enabled || r.languages.indexOf(lang) === -1) continue;
      const cand = { id: r.id, score: 1, strong: 0, priority: r.priority, order: r.order, hits: [lang] };
      if (better(cand, byLang)) byLang = cand;
    }
    if (byLang) return { domain: byLang.id, confident: true, matchedDomain: byLang.id, reason: 'language:' + lang };
  }

  // 3) 语言未知时再看强弱关键词（内置领域）
  let weakBest = null;
  for (const r of rules) {
    if (!r.enabled) continue;
    const sc = repoScore(r, head);
    if (!sc.hits.length || sc.raw < thresholdOf(r)) continue;
    const cand = { id: r.id, score: sc.raw, strong: sc.strong, priority: r.priority, order: r.order, hits: sc.hits };
    if (better(cand, weakBest)) weakBest = cand;
  }
  if (weakBest) return { domain: weakBest.id, confident: true, matchedDomain: weakBest.id, reason: 'keyword:' + weakBest.hits.join(',') };

  const fb = fallbackDomain(item, false, avoid);
  return { domain: fb, confident: false, matchedDomain: '', reason: 'no-match:fallback' };
}

function classifyArticleByRules(item, rules, avoid) {
  const title = `${item.title || ''} ${item.titleZh || ''}`;
  const text = `${title} ${item.summary || item.description || ''}`.slice(0, 400).toLowerCase();

  // 来源先验：订阅源本身定位明确时给一点加分
  const feed = str(item.module, 40);

  const scored = [];
  for (const r of rules) {
    if (!r.enabled) continue;
    const s = hitsOf(text, r.strong);
    const w = hitsOf(text, r.weak);
    const raw = s.length * 3 + w.length * 1.2;
    const fromFeed = feed && feed === r.id;
    const score = raw + (fromFeed ? 1.2 : 0);
    scored.push({
      id: r.id,
      score: score,
      raw: raw,
      strong: 0,
      priority: r.priority,
      order: r.order,
      minScore: r.minScore,
      fromFeed: !!fromFeed,
      hits: s.concat(w),
    });
  }
  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.order - b.order;
  });
  const best = scored[0] || null;
  const second = scored[1] ? scored[1].score : 0;
  const feedCand = scored.find(function (x) { return x.fromFeed; }) || null;

  // 关键改造（原 curate.js:326）：阈值不再是全局 1.5，而是「每个领域自己的 minScore」。
  // 这样用户新建的领域哪怕词表很小，只要命中了自己的词就能落进去，不会被一律判成 hot。
  //
  // 注意用 ?? 而不是 ||：minScore: 0 是合法配置（表示「命中即算」），
  // 用 || 会把它吞成默认的 1.5，而且日志会打出「1.2 < 0」这种自相矛盾的记录。
  const threshold = best && best.minScore != null ? best.minScore : DEFAULT_MIN_SCORE;
  if (!best || best.raw < threshold) {
    const fb = fallbackDomain(item, true, avoid);
    return {
      domain: fb,
      confident: false,
      matchedDomain: '',
      reason: 'below-min-score:' + (best ? best.raw.toFixed(1) + '<' + threshold : '0<' + threshold),
    };
  }

  // 分数接近时优先信来源
  if (feedCand && best.score - second < 1 && feedCand.score >= best.score - 1) {
    return { domain: feed, confident: true, matchedDomain: feedCand.id, reason: 'feed-prior:' + feedCand.hits.join(',') };
  }
  return { domain: best.id, confident: true, matchedDomain: best.id, reason: 'keyword:' + best.hits.join(',') };
}

/**
 * 该条目被哪些领域的 exclude 排除。
 *
 * 语义（Round 2 第三轮，按契约 5.6「排除词必须真正丢弃条目」）：
 *   命中**任一**领域的 exclude 就全局丢弃，不再寻找替代落点。
 *
 * 为什么不是「这个领域不要，可以去别的领域」：
 *   exclude 是用户唯一的负反馈机制。用户勾掉一条内容、系统把它变成排除词，
 *   意思就是「我不想再看到这类东西」。如果它换个领域继续出现在今日收录里，
 *   在用户感知上等于「排除没生效」——上一轮就是这么实现的，PM 实测确认
 *   被勾掉的条目仍然出现在 tech 领域，bug 属实。
 *
 * 返回 { domains: [命中的领域id], words: [命中的排除词], detail }
 */
function excludedBy(item, rules) {
  const text = [item.title, item.titleZh, item.description, item.summary].filter(Boolean).join(' ').toLowerCase();
  const domains = [];
  const words = [];
  const detail = {};
  for (const r of rules) {
    if (!r.enabled || !r.exclude.length) continue;
    const hits = hitsOf(text, r.exclude);
    if (!hits.length) continue;
    domains.push(r.id);
    detail[r.id] = hits;
    for (const w of hits) if (words.indexOf(w) === -1) words.push(w);
  }
  if (!domains.length) return null;
  return { domains: domains, words: words, detail: detail };
}

/**
 * 用 domains 的 classify 规则给条目分类。
 *
 * 返回 { domain, confident, matchedDomain, reason, dropped?, excludedBy? }：
 *   - domain：最终归属，一定是字符串（永不 undefined）；dropped 时为空串
 *   - confident：是否确信（false 表示走了兜底）
 *   - matchedDomain：真正命中的领域 id（兜底时为空字符串），便于诊断
 *   - reason：命中说明（如 keyword:岩土,边坡），便于诊断
 *   - dropped：true 表示这条内容被排除词命中，调用方应当直接丢弃
 *   - excludedBy：被哪些领域的排除词命中，便于诊断与界面解释
 */
export function classifyByDomains(item) {
  const it = item && typeof item === 'object' ? item : {};
  const { rules, patterns } = compiledRules();

  // 排除词命中 → 全局丢弃，不再走分类、不再寻找替代落点。
  // 契约 5.6 要求「排除词必须真正丢弃条目」，上一轮的「换个领域还在」
  // 在用户感知上等于没生效（PM 实测确认），所以这里直接返回 dropped。
  const ex = excludedBy(it, rules);
  if (ex) {
    return {
      domain: '',
      confident: false,
      matchedDomain: '',
      dropped: true,
      excludedBy: ex.domains,
      excludedWords: ex.words,
      reason: 'excluded:' + ex.domains.join(',') + ':' + ex.words.join(','),
    };
  }

  const usable = rules.filter(function (r) {
    return r.enabled && (r.strong.length || r.weak.length || r.languages.length);
  });

  if (!usable.length) {
    const fb = fallbackDomain(it, it.kind !== 'repo');
    if (!fb) {
      return { domain: '', confident: false, matchedDomain: '', dropped: true, reason: 'no-rules:fallback' };
    }
    return { domain: fb, confident: false, matchedDomain: '', reason: 'no-rules:fallback' };
  }

  const res = it.kind === 'repo' ? classifyRepoByRules(it, usable) : classifyArticleByRules(it, usable);
  if (!res.domain) {
    return { ...res, dropped: true };
  }
  return res;
}

/** 全局过滤词命中判断（curate.js 用）：返回命中的词，未命中返回空串 */
export function matchGlobalExclude(text) {
  const hits = hitsOf(String(text || '').toLowerCase(), compiledRules().patterns.globalExclude);
  return hits[0] || '';
}

export function matchHotPattern(text) {
  const hits = hitsOf(String(text || '').toLowerCase(), compiledRules().patterns.hot);
  return hits[0] || '';
}

export function matchLifestylePattern(text) {
  const hits = hitsOf(String(text || '').toLowerCase(), compiledRules().patterns.lifestyle);
  return hits[0] || '';
}

/* ------------------------------------------------------------------ */
/* 领域内选序（试采与正式采集共用的唯一实现）                            */
/* ------------------------------------------------------------------ */

/**
 * 从一个领域的候选池里选出「最终会出现在日报里的那几条」。
 *
 * 为什么要有这个函数：试采（trial.js）和正式采集（curate.js）原本各写一套
 * 选序逻辑。只要封顶、来源多样性、补位规则有一处不同，「试采看到 N 条、
 * 第二天得到 M 条」就会对不上 —— 而「试采不说谎」正是这个产品的信任基石。
 * 现在两边都调这一个函数，物理上不可能再分叉。
 *
 * 规则（与 buildEdition 第一轮一致）：
 *   ① 主选：按 heat 降序，分 kind 取满各自配额，受**来源多样性**约束
 *      （单来源最多占 moduleCap 的 40%）
 *   ② 补位：没选满时，只有 heat >= 0.35 的才补；补位不再受来源多样性限制
 *      （这是 buildEdition 的既有行为，照搬以免口径分叉）
 *
 * 参数：
 *   candidates  [{ heat, kind, source, ... }]
 *   quota       { article, repo }
 * 返回 { picked, dropped }
 */
export function selectForDomain(candidates, quota) {
  const list = Array.isArray(candidates) ? candidates : [];
  const q = quota && typeof quota === 'object' ? quota : {};
  const quotaArticle = Number.isFinite(Number(q.article)) && Number(q.article) >= 0 ? Number(q.article) : 6;
  const quotaRepo = Number.isFinite(Number(q.repo)) && Number(q.repo) >= 0 ? Number(q.repo) : 8;
  const moduleCap = quotaArticle + quotaRepo;
  const maxPerSource = Math.max(3, Math.round(moduleCap * 0.4));

  const ranked = list
    .map(function (c) { return { c: c, heat: Number(c && c.heat) || 0 }; })
    .sort(function (a, b) { return b.heat - a.heat; });

  const picked = [];
  const sourceCount = new Map();

  // ① 主选：分 kind 取满各自配额，受来源多样性约束
  const takeByKind = function (kind, limit) {
    let taken = 0;
    for (const x of ranked) {
      if (taken >= limit) break;
      if (x.c.kind !== kind) continue;
      if (picked.indexOf(x.c) !== -1) continue;
      const src = x.c.source || '';
      const used = sourceCount.get(src) || 0;
      if (used >= maxPerSource) continue;
      picked.push(x.c);
      sourceCount.set(src, used + 1);
      taken++;
    }
  };
  takeByKind('article', quotaArticle);
  takeByKind('repo', quotaRepo);

  // ② 补位：配额没满时，只有 heat >= 0.35 的才补（低分内容不补位）
  const fillMin = moduleCap;
  if (picked.length < fillMin) {
    for (const x of ranked) {
      if (picked.length >= fillMin) break;
      if (picked.indexOf(x.c) !== -1) continue;
      if (x.heat < 0.35) continue;
      picked.push(x.c);
      const src = x.c.source || '';
      sourceCount.set(src, (sourceCount.get(src) || 0) + 1);
    }
  }

  return { picked: picked, dropped: list.length - picked.length };
}

// 整理流水线：时效准入 → 去重 → 打标 → 打分（星速 / 新鲜度）→ 按领域配额精选
import { cleanText, hashId, truncate } from './util.js';
import { repoHeat, repoAgeDays, starVelocity } from './github.js';
import {
  classifyByDomains, getQuotaMap, deriveModulesConfig, hasClassifyRules,
  getGlobalPatterns, getFreshnessMap, freshnessGate, DEFAULT_QUOTA, DEFAULT_MIN_SCORE,
  selectForDomain,
} from './domains.js';

const TAG_RULES = [
  { tag: 'AI', re: /\b(ai|llm|gpt|agent|agentic|大模型|智能体|生成式|diffusion|rag|embedding|openai|claude)\b/i },
  { tag: 'PPT', re: /(ppt|slide|presentation|deck|powerpoint|幻灯片|演示|汇报)/i },
  { tag: '办公', re: /(office|excel|docx|word|spreadsheet|表格|文档|办公|pdf)/i },
  { tag: '提效', re: /(productivity|workflow|automation|automate|效率|自动化|剪贴板|clipboard|截图|screenshot)/i },
  { tag: 'DSH', re: /(deepseek|harness|dsh)/i },
  { tag: 'MCP', re: /(mcp|model context protocol)/i },
  { tag: 'Java', re: /\bjava\b|\bspring(?: ?boot)?\b|\bjvm\b|\bkotlin\b|\bmybatis\b|\bjpa\b|\bquarkus\b|\bmicronaut\b/i },
  { tag: '前端', re: /(react|vue|svelte|next\.js|nuxt|typescript|css|tailwind)/i },
  { tag: '后端', re: /(backend|server|api|microservice|grpc|fastapi|django|rust|golang)/i },
  { tag: '数据库', re: /(database|sql|postgres|mysql|redis|sqlite|向量数据库|vector db)/i },
  { tag: '云原生', re: /(kubernetes|k8s|docker|container|devops|云原生)/i },
  { tag: '命令行', re: /(cli|terminal|shell|tui|命令)/i },
  { tag: '编辑器', re: /(editor|ide\b|vim|neovim|vscode|obsidian|notion|笔记)/i },
  { tag: '设计', re: /(design|figma|ui kit|图标|排版|白板|diagram)/i },
  { tag: '浏览器', re: /(browser|chrome|extension|插件|safari)/i },
  { tag: '数据可视化', re: /(chart|visualization|dashboard|图表|可视化)/i },
  { tag: '安全', re: /(security|vulnerability|加密|隐私|privacy|passkey)/i },
  { tag: '开源', re: /(open[- ]source|开源|self[- ]hosted|自托管)/i },
];

export function deriveTags(item) {
  const hay = [item.title, item.description, item.summary, item.summaryZh, (item.topics || []).join(' '), item.language]
    .filter(Boolean)
    .join(' ');
  const tags = new Set();
  for (const rule of TAG_RULES) if (rule.re.test(hay)) tags.add(rule.tag);
  if (item.kind === 'repo') {
    // 注意：星数 / 年龄 / 星速这类「量化指标」由卡片徽章单独展示，
    // 这里不再重复打成 tag，避免出现「新项目 + NEW + 新项目」三重冗余
    if (item.homepage) tags.add('有官网');
    if (/[\u4e00-\u9fff]/.test(item.description || '')) tags.add('中文文档');
  }
  return [...tags].slice(0, 6);
}

export function normalizeUrl(url = '') {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'ref', 'spm']) u.searchParams.delete(k);
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return String(url).toLowerCase();
  }
}

export function titleKey(title = '') {
  return cleanText(title)
    .toLowerCase()
    .replace(/[\s\-–—_|:：,，。.·"'“”‘’()[\]{}【】]/g, '')
    .slice(0, 60);
}

/** 标题分词（中英混排的粗粒度切分），用于相似度判定 */
function tokens(title = '') {
  const t = cleanText(title).toLowerCase();
  const latin = t.match(/[a-z][a-z0-9+#.-]{2,}/g) || [];
  const cjk = t.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const cjkBigrams = [];
  for (const seg of cjk) {
    for (let i = 0; i < seg.length - 1; i++) cjkBigrams.push(seg.slice(i, i + 2));
  }
  return new Set([...latin, ...cjkBigrams]);
}

export function similarity(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/** 文章最大可接受年龄（天）：超过即视为「旧闻」，不进当日收录 */
export const ARTICLE_MAX_AGE_DAYS = 30;
/** 仓库最大可接受年龄（天）：老项目除非星速极高，否则不进当日收录 */
export const REPO_MAX_AGE_DAYS = 120;

/**
 * 兜底领域 id：用户把所有领域都禁用 / 删光时，采集结果统一落到这里。
 * 目的：不崩、不静默丢数据（设计契约 原则 1「兜底不是残废」）。
 */
export const UNCATEGORIZED_DOMAIN = 'uncategorized';

function articleHeat(item) {
  const published = item.publishedAt ? Date.parse(item.publishedAt) : Date.now();
  const hours = Math.max(0, (Date.now() - published) / 3600000);
  // 时间衰减更陡：48 小时外迅速掉档，符合「要新」的诉求
  const recency =
    hours < 6 ? 1 : hours < 12 ? 0.95 : hours < 24 ? 0.88 : hours < 48 ? 0.72 : hours < 96 ? 0.5 : hours < 168 ? 0.32 : hours < 336 ? 0.18 : 0.08;
  const weight = Math.min(1.2, item.weight ?? 1);
  const buzz = item.points ? Math.min(1, Math.log10(item.points + 1) / 3.2) : 0.45;
  // 中文源小幅加权：界面是中文的，读得懂的内容优先
  const cnBoost = /[\u4e00-\u9fff]/.test(item.title || '') ? 0.06 : 0;
  // 热点模块：真正的大众科技媒体 / HN 更合适；纯技术社区长文降权
  const hotPenalty = item.module === 'hot' && /InfoQ|掘金|OSCHINA/.test(item.source) ? -0.12 : 0;
  return Math.min(1, Math.max(0, recency * 0.66 + buzz * 0.2 + (weight / 1.2) * 0.14 + cnBoost + hotPenalty));
}

/** 话题关键词：用于把「同一件事的多篇报道」聚成一条 */
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'in', 'on', 'for', 'with', 'is', 'are', 'how', 'why', 'what', 'new', 'your', 'you', 'we', 'it', 'this', 'that', 'from', 'by', 'at', 'as', 'be', 'or', 'not', 'my', 'our']);

function topicKeys(item) {
  const text = `${item.title || ''} ${(item.tags || []).join(' ')}`;
  const latin = (text.toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) || []).filter((w) => !STOP.has(w));
  const cjk = text.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const keys = new Set([...latin, ...cjk.flatMap((s) => (s.length <= 4 ? [s] : [s.slice(0, 2), s.slice(-2)]))]);
  return keys;
}

/** 贪心话题聚类：每个话题只保留热度最高的一条，其余作为「相关报道」挂上去 */
function clusterTopics(items, threshold = 0.34) {
  const clusters = [];
  for (const item of items) {
    const keys = topicKeys(item);
    let target = null;
    for (const c of clusters) {
      // 只和「主条目」比较，避免并集越来越大导致误合并
      const inter = [...keys].filter((k) => c.leadKeys.has(k)).length;
      const union = new Set([...keys, ...c.leadKeys]).size;
      const jaccard = union ? inter / union : 0;
      if (jaccard >= threshold && keys.size >= 3 && c.leadKeys.size >= 3) { target = c; break; }
    }
    if (target) {
      target.items.push(item);
    } else {
      clusters.push({ leadKeys: keys, items: [item] });
    }
  }
  return clusters.map((c) => {
    const sorted = c.items.sort((a, b) => b.score - a.score);
    const lead = sorted[0];
    if (sorted.length > 1) {
      lead.related = sorted.slice(1, 4).map((x) => ({ title: x.title, titleZh: x.titleZh, url: x.url, source: x.source }));
      lead.topicCount = sorted.length;
    }
    return lead;
  });
}

/** 能否把某条目借到目标领域：只用强信号，不用模糊 tag（tag 里出现 "Java" 不代表它是 Java 项目） */
function moduleFit(item, module) {
  if (item.module === module) return true;
  // 兜底的「未分类」领域接受任何条目：它是最后一道防线，不能还挑食
  if (module === UNCATEGORIZED_DOMAIN) return true;
  if (item.kind === 'repo') {
    // 仓库：必须重新分类后确实落在目标领域，才允许借位
    return classifyRepo(item) === module;
  }
  // 文章：按正文关键词重新判定，命中即视为相关
  const cls = classifyArticle(item);
  return cls.module === module && cls.confident;
}

/**
 * 重要度分级：只用真实可解释的信号，不靠单一分数。
 * - 多源共振：同一话题被 N 家媒体同时报道，是最可靠的重要性信号
 * - 真实热度：HN points 等
 * - 时效：越新越值得看
 */
export function importanceOf(item) {
  const signals = [];
  let level = 'normal';

  if (item.kind === 'repo') {
    const vel = item.starVelocity || 0;
    if (vel >= 500) { signals.push('星速爆发'); level = 'top'; }
    else if (vel >= 150) { signals.push('增长快'); level = 'high'; }
    if (item.repoAge != null && item.repoAge <= 7) signals.push('极新');
  } else {
    const topics = item.topicCount || 1;
    if (topics >= 3) { signals.push(`${topics} 家同时报道`); level = 'top'; }
    else if (topics === 2) { signals.push('2 家报道'); level = 'high'; }
    // 「高热度」阈值从 400 提到 900。
    //
    // 实测问题：Hacker News 上 400-800 分很常见，用 400 做 top 阈值时
    // 日报一个章节的 5 条会**全部**被标成「重点」——重点太多等于没有重点，
    // 用户扫完记不住任何一条（评审指出）。
    // 900 分在 HN 上大约是当日 top 1-3 的量级，这样「重点」才真的稀缺。
    if (item.points >= 900) { signals.push('高热度'); level = 'top'; }
    else if (item.points >= 400) { signals.push('热度较高'); if (level === 'normal') level = 'high'; }
    else if (item.points >= 150 && level === 'normal') level = 'high';
  }
  return { level, signals };
}


/**
 * 配额表：内置副本，等价于原 QUOTA 常量。
 * 运行时以 domains.json 为准（getQuotaMap），这张表只在 domains 不可用时兜底。
 */
export const BUILTIN_QUOTA = {
  hot: { article: 16, repo: 0 },
  ai: { article: 8, repo: 10 },
  dsh: { article: 4, repo: 12 },
  devtools: { article: 5, repo: 11 },
  ppt: { article: 4, repo: 12 },
  office: { article: 6, repo: 10 },
  javaweb: { article: 4, repo: 12 },
  tech: { article: 8, repo: 8 },
};

/**
 * 分类关键词表：内置副本，等价于原 MODULE_KEYWORDS 常量。
 * 运行时以 domains.json 的 classify 规则为准（classifyByDomains），
 * 这张表只在 domains.json 完全没有分类规则时兜底。
 */
export const BUILTIN_MODULE_KEYWORDS = {
  ai: [
    [/大模型|语言模型|多模态|智能体|agent(?!ic)|llm|gpt|claude|gemini|openai|anthropic|deepseek|qwen|llama|微调|推理|训练|生成式|aigc|提示词|rag|embedding|diffusion|文生图|文生视频|\bAI\b|人工智能/i, 3],
    [/模型|算法|神经网络|transformer|token|算力|gpu|nvidia|英伟达|开放权重|参数|推理|训练|benchmark|评测基准/i, 2.2],
  ],
  dsh: [
    [/deepseek harness|\bdsh\b|harness/i, 6],
    [/mcp|model context protocol|agent 框架|agent framework|编码 agent|coding agent|claude code|codex|cursor|智能体框架/i, 3.5],
  ],
  devtools: [
    [/命令行|\bcli\b|终端|terminal|shell|编辑器|editor|ide|vim|neovim|vscode|git\b|github|gitlab|开发者工具|devtool|调试|debug|重构|代码审查|code review/i, 3],
    [/程序员|开发者|编程|代码|开源项目/i, 1],
  ],
  ppt: [
    [/ppt|幻灯片|演示文稿|slide|presentation|deck|汇报|路演|keynote/i, 5],
    [/markdown|排版|模板|template/i, 1.2],
  ],
  office: [
    [/办公|office|excel|word|docx|pdf|表格|spreadsheet|文档|笔记|notion|obsidian|效率|提效|自动化|automation|工作流|剪贴板|截图|screenshot|日历|邮件|会议/i, 3],
    [/快捷键|插件|小工具|工具推荐/i, 1],
  ],
  javaweb: [
    [/java\b|spring|springboot|spring boot|jvm|kotlin|mybatis|jpa|hibernate|maven|gradle|微服务|microservice|后端|backend/i, 4],
  ],
  tech: [
    [/数据库|database|postgres|mysql|redis|sqlite|mongodb|kubernetes|k8s|docker|云原生|devops|wasm|webassembly|rust\b|golang|\bgo\b|架构|性能优化|分布式|中间件|编译器|runtime|运行时|协议|http\/3|quic/i, 3],
    [/技术|工程|系统设计|源码|底层/i, 0.8],
  ],
};

/**
 * 明显不属于「互联网 / 技术」圈子的内容（原 OFF_TOPIC）。
 * 运行时以 domains.json 的 globalExclude 为准，这里只是兜底副本。
 */
export const BUILTIN_OFF_TOPIC = /(明星|绯闻|离婚|结婚|综艺|电视剧|电影票房|足球|篮球|NBA|世界杯|彩票|星座|风水|减肥|养生|房价|楼盘|招聘|裁员补偿|车祸)/i;

/**
 * 泛新闻 / 汽车 / 消费电子：属于热点，不算技术模块（原 HOT_ONLY）。
 * 运行时以 domains.json 的 hotPatterns 为准，这里只是兜底副本。
 */
export const BUILTIN_HOT_ONLY = /(早报|晚报|日报|周报|周刊|盘点|一览|速览|合集|roundup|weekly|新车|车型|纯电|混动|续航|座舱|智驾|自动驾驶|车机|SUV|轿车|手机发布|新品发布|开箱|体验评测|售价|预售|上市|主板|显卡|处理器|芯片|设备数|占比|出货量|亮相|曝光|官宣|发布会|鸿蒙|HarmonyOS|iOS|安卓|Windows 1[01])/i;

/**
 * 消费电子 / 生活方式内容：只进 hot，不进技术模块（原 LIFESTYLE）。
 * 运行时以 domains.json 的 lifestylePatterns 为准，这里只是兜底副本。
 */
export const BUILTIN_LIFESTYLE = /(戒指|手表|手环|耳机|音箱|相机|镜头|键盘|鼠标|充电宝|穿搭|咖啡|旅行|美食|酒店|家居|桌搭|好物|开箱|体验|评测|试玩|买了啥|新玩意|一日一技|派早报)/i;

/** hot 模块的低质标题：纯情绪、纯提问、无信息量 */
const LOW_QUALITY_TITLE = /^(别说了|天啊|震惊|无语|离谱|笑死|就这|真的吗|stop it|wow)|(会再临|是真的吗|怎么办|如何评价|你怎么看)/i;

/**
 * 运行时过滤规则：优先用 domains.json 的配置，取不到就用上面的内置正则兜底。
 * 注意 domains 里存的是「词数组」，这里编译成正则以保证与原逻辑等价
 * （原正则大小写不敏感，且对 SUV / Windows 11 这类大小写混写做了兼容）。
 */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 永不匹配的正则：用户把某个词表显式清空时用它，表示「这一条规则不生效」 */
const NEVER_RE = /(?!)/;

/**
 * 把词数组编译成正则。
 * 语义区分很重要：
 *   - 传进来的不是数组（undefined / null）→ 说明配置不可用，用内置正则兜底
 *   - 传进来是数组但为空           → 用户显式清空了这张表，表示「不过滤」，用 NEVER_RE
 * 这两者混淆会导致「用户清空了排除词，内容却还是被内置词表拦掉」——功能变成假的可配置。
 */
function toRe(words, fallbackRe) {
  if (!Array.isArray(words)) return fallbackRe;
  const list = words.filter(function (w) { return w && String(w).trim(); });
  if (!list.length) return NEVER_RE;
  // 长词优先，避免「手机发布」被「手机」抢先截断这类问题
  const sorted = list.slice().sort(function (a, b) { return String(b).length - String(a).length; });
  try {
    return new RegExp('(' + sorted.map(escapeRe).join('|') + ')', 'i');
  } catch {
    return fallbackRe;
  }
}

let patternCache = { key: '', value: null };

/** 取当前的全局过滤正则（按 domains.json 的 mtime 缓存） */
function currentPatterns() {
  let pats = null;
  try {
    pats = getGlobalPatterns();
  } catch {
    pats = null;
  }
  if (!pats) {
    return { offTopic: BUILTIN_OFF_TOPIC, hotOnly: BUILTIN_HOT_ONLY, lifestyle: BUILTIN_LIFESTYLE };
  }
  const key = [
    (pats.excludeWords || []).join('\u0001'),
    (pats.hotWords || []).join('\u0001'),
    (pats.lifestyleWords || []).join('\u0001'),
  ].join('\u0002');
  if (patternCache.value && patternCache.key === key) return patternCache.value;
  const value = {
    offTopic: toRe(pats.excludeWords, BUILTIN_OFF_TOPIC),
    hotOnly: toRe(pats.hotWords, BUILTIN_HOT_ONLY),
    lifestyle: toRe(pats.lifestyleWords, BUILTIN_LIFESTYLE),
  };
  patternCache = { key: key, value: value };
  return value;
}

/** 当前配额表：domains 优先，内置兜底 */
function currentQuota() {
  try {
    const map = getQuotaMap();
    if (map && Object.keys(map).length) return map;
  } catch { /* 走兜底 */ }
  return BUILTIN_QUOTA;
}

/** 给一个仓库判定模块：靠标题 / 描述 / 语言，topics 权重最低（很多仓库会把所有支持的语言都塞进 topics） */
/**
 * 给一个仓库判定领域。
 * 优先用 domains.json 的 classify 规则（用户可配）；domains 里一条规则都没有时，
 * 退回下面这段等价于原 classifyRepo 的内置逻辑，保证功能不中断。
 */
export function classifyRepo(item) {
  // 1) 用户配置的领域规则优先
  try {
    if (hasClassifyRules()) {
      const r = classifyByDomains({ ...item, kind: 'repo' });
      if (r && r.domain) return r.domain;
    }
  } catch { /* 落到内置逻辑 */ }

  // 2) 内置兜底：语言是最强的信号，一个 Rust 项目不会因为描述里提到 java 就变成 JavaWeb
  const lang = (item.language || '').toLowerCase();
  const head = [item.title, item.description].filter(Boolean).join(' ').toLowerCase();
  const topics = (item.topics || []).join(' ').toLowerCase();

  // 先按「仓库主语言」定调，只有主语言无法区分时才看描述
  const LANG_MODULE = {
    java: 'javaweb', kotlin: 'javaweb', groovy: 'javaweb', scala: 'javaweb',
    rust: 'tech', go: 'tech', c: 'tech', 'c++': 'tech', zig: 'tech',
    python: 'ai', 'jupyter notebook': 'ai',
    typescript: 'devtools', javascript: 'devtools', shell: 'devtools', lua: 'devtools',
    vue: 'devtools', svelte: 'devtools', html: 'devtools', css: 'devtools',
  };

  const rules = [
    ['ppt', /(ppt|slide|presentation|deck|keynote|marp|reveal\.?js|幻灯片|演示)/],
    ['office', /(excel|docx|spreadsheet|office|pdf|notion|obsidian|document|文档|表格|办公)/],
    ['dsh', /(deepseek|harness|\bdsh\b|\bmcp\b|model context protocol|agent framework|claude code|coding agent|智能体)/],
    ['ai', /(\bllm\b|gpt|diffusion|transformer|\brag\b|embedding|fine-?tun|inference|大模型|生成式|文生图|文生视频|machine learning|pytorch|neural)/],
  ];

  // 1) 主题性极强的模块（PPT / 办公 / Agent / AI）优先，因为这些是「用途」而非「语言」
  const topicText = `${head} ${topics}`;
  for (const [mod, re] of rules) if (re.test(topicText)) return mod;

  // 2) 剩下的按主语言归类，避免「描述里提到某语言」导致误判
  if (LANG_MODULE[lang]) return LANG_MODULE[lang];

  // 3) 语言未知时再看技术关键词
  const techRules = [
    ['javaweb', /(\bjava\b(?!script)|spring|springboot|\bjvm\b|kotlin|mybatis|hibernate|maven|gradle)/],
    ['devtools', /(\bcli\b|terminal|\bshell\b|\btui\b|editor|\bide\b|vim|neovim|vscode|developer tool|devtool|debug|\bgit\b|linter|formatter)/],
    ['tech', /(database|postgres|mysql|redis|sqlite|kubernetes|k8s|docker|wasm|webassembly|compiler|runtime|protocol|distributed|数据库|云原生|编译器)/],
  ];
  for (const [mod, re] of techRules) if (re.test(head)) return mod;
  return item.module || 'tech';
}

/** 垃圾 / 非技术仓库：空壳、纯导航、盗版镜像、无描述的转发站 */
const JUNK_REPO = /(^|\/)(\.github|awesome-?lists?|my-?first-?|test-?repo|demo-?repo)$/i;
const JUNK_DESC = /(takes players to|fictional state|download|free download|torrent|盗版|破解|网盘|搬运|镜像站)/i;

export function isJunkRepo(item) {
  if (!item.repo || JUNK_REPO.test(item.repo)) return true;
  // 无描述 + 无语言 + 星数虚高 → 极可能是刷星或占位仓库
  if (!item.description && !item.language) return true;
  if (JUNK_DESC.test(item.description || '')) return true;
  return false;
}

/** 纯情绪 / 纯提问标题：只对 hot 领域生效 */
const PURE_HOT_TECH_HINT = /大模型|agent|api|开源|github|开发|框架|数据库/i;

/**
 * 给一篇文章判定领域。
 *
 * 顺序很重要（Round 1 修正 P0-3）：
 *   1. 先跑用户配置的领域分类（domains.json 的 classify）
 *   2. 用户领域没命中（或不够确信）时，才用全局 lifestyle / hotPatterns 闸门判 hot
 *
 * 原实现把全局闸门放在最前面，导致「边坡监测设备评测」这种标题被 lifestyle 的
 * 「评测」抢走判成 hot——词表虽然外置了，但优先级仍硬编码，用户改配置也没用。
 */
export function classifyArticle(item) {
  const title = `${item.title || ''} ${item.titleZh || ''}`;
  const text = `${title} ${item.summary || ''}`.slice(0, 400);
  const pats = currentPatterns();

  // 1) 用户配置的领域规则优先（含每领域自己的 minScore）
  let userHit = null;
  try {
    if (hasClassifyRules()) {
      const r = classifyByDomains({ ...item, kind: 'article' });
      // 被领域排除且无处可去 → 整条丢弃。必须在任何兜底之前返回，
      // 否则后面的全局闸门（lifestyle / hotPatterns）会把它捡回去变成 hot。
      if (r && r.dropped) {
        return { module: '', dropped: true, confident: false, matchedDomain: '', reason: r.reason || 'excluded' };
      }
      if (r && r.domain) {
        userHit = {
          module: r.domain,
          confident: r.confident !== false,
          matchedDomain: r.matchedDomain || '',
          reason: r.reason || '',
        };
        // 确信命中某个领域 → 直接返回，全局闸门无权覆盖
        if (userHit.confident) return userHit;
      }
    }
  } catch { /* 落到全局闸门 / 内置逻辑 */ }

  // 2) 全局闸门：消费电子 / 生活方式 → 热点（词表来自 domains.json 的 lifestylePatterns）
  if (pats.lifestyle.test(title) && !PURE_HOT_TECH_HINT.test(title)) {
    return { module: 'hot', confident: true, matchedDomain: 'hot', reason: 'lifestyle' };
  }
  // 泛新闻 / 汽车 / 消费电子 → 热点（词表来自 domains.json 的 hotPatterns）
  if (pats.hotOnly.test(title)) {
    return { module: 'hot', confident: true, matchedDomain: 'hot', reason: 'hot-pattern' };
  }

  // 用户领域没命中但给了兜底结果 → 用它（不再往下走内置逻辑，避免两套规则打架）
  if (userHit) return userHit;

  // ---------- 内置兜底：与原 MODULE_KEYWORDS 打分逻辑等价 ----------
  const scores = {};
  for (const [mod, rules] of Object.entries(BUILTIN_MODULE_KEYWORDS)) {
    let s = 0;
    for (const [re, w] of rules) if (re.test(text)) s += w;
    scores[mod] = s;
  }
  // 纯英文标题（多为 HN / 海外源）缺乏中文关键词特征，直接按来源归属
  const isLatin = !/[\u4e00-\u9fff]/.test(title);
  if (isLatin && !/(ai|llm|model|agent|gpu|api|sdk|code|dev|database|rust|java|python|kubernetes|docker)/i.test(title)) {
    return { module: item.module === 'hot' ? 'hot' : item.module || 'tech', confident: false };
  }

  // 来源先验：订阅源本身定位明确时给一点加分
  const feedMod = item.module;
  if (feedMod && scores[feedMod] !== undefined) scores[feedMod] += 1.2;

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [bestMod, bestScore] = ranked[0] || ['tech', 0];
  const secondScore = ranked[1]?.[1] || 0;
  const rawKeyword = (() => {
    let best = 0;
    for (const rules of Object.values(BUILTIN_MODULE_KEYWORDS)) {
      let s = 0;
      for (const [re, w] of rules) if (re.test(text)) s += w;
      if (s > best) best = s;
    }
    return best;
  })();

  if (rawKeyword < DEFAULT_MIN_SCORE) {
    // 没有明确技术特征 → 这是「资讯 / 热点」，不是技术干货
    return { module: 'hot', confident: false };
  }
  // 分数接近时，优先信来源
  if (bestScore - secondScore < 1 && feedMod && scores[feedMod] >= bestScore - 1) {
    return { module: feedMod, confident: true };
  }
  return { module: bestMod, confident: true };
}
export function buildEdition({ repos, articles, modulesConfig, limits, existingHistory }) {
  const now = new Date().toISOString();
  const seenUrls = new Set();
  const knownFirstSeen = new Map();
  // 历史中文摘要索引：url/标题 → 已有的高质量摘要。
  // 作用：重新采集（尤其 noAi 模式）时不要用机翻覆盖掉之前 AI 写好的速览。
  const knownSummary = new Map();

  // 历史索引：首次出现日期 → 用于「NEW」标记与「最近出现」衰减
  if (existingHistory) {
    for (const [date, edition] of Object.entries(existingHistory)) {
      for (const it of edition.items || []) {
        const key = normalizeUrl(it.url);
        if (!knownFirstSeen.has(key)) knownFirstSeen.set(key, date);
        const tkey = `t:${titleKey(it.title)}`;
        if (!knownFirstSeen.has(tkey)) knownFirstSeen.set(tkey, date);

        // 只记住「AI 写的」摘要，机翻的不算（否则会把机翻当成好结果固化下来）
        if (it.summaryQuality === 'ai' && it.summaryZh) {
          const rec = {
            summaryZh: it.summaryZh,
            titleZh: it.titleZh || '',
            summaryQuality: 'ai',
            summaryFrom: date
          };
          if (key && !knownSummary.has(key)) knownSummary.set(key, rec);
          if (tkey && !knownSummary.has(tkey)) knownSummary.set(tkey, rec);
        }
      }
    }
  }

  const todayStr = now.slice(0, 10);
  const daysBetween = (d1, d2) => Math.abs(Date.parse(`${d1}T00:00:00Z`) - Date.parse(`${d2}T00:00:00Z`)) / 86400000;

  const candidates = [];
  // 多归属源按领域轮流分配用（E2）：记录每个领域已从共享源分到多少条，
  // 每次挑「目前最少的」那个，避免同一批条目全落到 order 靠前的领域
  const feedDomainCount = {};
  const acceptedTitles = []; // 用于标题近似去重
  // 全局过滤词（domains.json 可配）+ 配额表（domains.json 可配），内置兜底
  const pats = currentPatterns();
  const quotaMap = currentQuota();
  // 时效准入策略表（domains.json 可配）：内置领域 strict，自建领域 relaxed。
  // 为什么需要它：原来的三档星速门槛是给高热度赛道设计的，垂直领域
  // （岩土 / 水利 / 医学影像…）的仓库星速永远是个位数，会被 100% 清掉，
  // 用户建完领域永远看不到内容。详见 domains.js 的 FRESHNESS_MODES 注释。
  let freshnessMap = {};
  try {
    freshnessMap = getFreshnessMap();
  } catch { freshnessMap = {}; }
  const freshnessOf = function (moduleId) {
    const m = freshnessMap[moduleId];
    return m === 'off' || m === 'relaxed' ? m : 'strict';
  };

  for (let raw of [...repos, ...articles]) {
    const url = normalizeUrl(raw.url);
    if (!url || seenUrls.has(url)) continue;

    /**
     * 先定领域，再判时效（P1 回归修复）。
     *
     * 原来 freshnessOf(raw.module) 在分类**之前**调用，而采集来的 raw.module
     * 是 sources.json 里配的模块名（甚至 undefined），不是用户领域的 id。
     * 结果：用户新建一个 relaxed 领域，它的内容却按 strict 判时效 ——
     * 120 天、★137、星速 1.14/天 的仓库被判「age>90&vel<100」直接扔掉，
     * 用户建完领域永远看到 0 条。这跟草稿路径那个 bug 是同一个形状：
     * 用错了 id 去查策略。
     *
     * 现在先把领域算出来（这一步本身不依赖时效），再用真实领域 id 查策略。
     */
    if (raw.kind === 'repo') {
      const preCls = classifyByDomains({ ...raw, kind: 'repo' });
      if (preCls && preCls.dropped) continue;
      const preModule = (preCls && preCls.domain) || classifyRepo(raw);
      raw = { ...raw, module: preModule, classified: !!(preCls && preCls.confident) };
      if (preCls && preCls.matchedDomain) raw.matchedDomain = preCls.matchedDomain;
      if (preCls && preCls.reason) raw.classifyReason = preCls.reason;
    }

    /* ---- 时效准入：这是「要新」的第一道硬门槛 ---- */
    if (raw.kind === 'repo') {
      // 质量底线：所有领域、所有时效策略下都必须过，不受 freshness 影响
      if (isJunkRepo(raw)) continue;
      const age = repoAgeDays(raw);
      const vel = starVelocity(raw);
      // 分档准入：越老的项目，要求越猛的星速才配占一个位置。
      // 具体门槛由该领域的 freshness 策略决定（strict 沿用原三档，relaxed/off 用可解释底线）。
      // 传 raw 进去是为了让 relaxed/off 能判断「是否还在维护」（读 stars / pushedAt）。
      if (!freshnessGate(age, vel, freshnessOf(raw.module), raw).pass) continue;
      raw = { ...raw, repoAge: Math.round(age), velocity: Math.round(vel) };
    } else {
      const pub = raw.publishedAt ? Date.parse(raw.publishedAt) : null;
      if (pub) {
        const ageDaysPub = (Date.now() - pub) / 86400000;
        if (ageDaysPub > ARTICLE_MAX_AGE_DAYS) continue;
        if (ageDaysPub < 0) continue; // 未来时间戳视为脏数据
        raw = { ...raw, publishedAge: Math.round(ageDaysPub) };
      }
      // 没有发布时间戳的文章：只接受有明确热度的（HN points 等）
      else if (!(raw.points >= 60)) continue;
    }

    // 标题近似去重（同一事件被多家媒体转述 / HN 重复讨论）
    let dup = false;
    for (const t of acceptedTitles) {
      if (similarity(raw.title, t) >= 0.62) { dup = true; break; }
    }
    if (dup) continue;

    // 文章按内容重新判定领域；跑偏的内容直接丢弃
    if (raw.kind === 'article') {
      const t = `${raw.title} ${raw.titleZh || ''}`;
      // 全局排除词：来自 domains.json 的 globalExclude（用户可配），内置正则兜底
      if (pats.offTopic.test(t)) continue;
      const cls = classifyArticle(raw);
      // 被领域排除且无处可去 → 真正丢弃（契约：勾掉的内容「以后不再出现」）
      if (cls.dropped) continue;
      // hot 领域过滤掉纯情绪 / 纯提问标题
      if (LOW_QUALITY_TITLE.test(t.trim()) && (raw.title || '').length < 70) continue;

      /**
       * 多领域归属轮转（E2 修复）。
       *
       * 一个源可能同时对口多个领域（ScienceDaily 地球科学被 earth/water/gis 共享）。
       * 分类器按内容打分，两个同族领域从同一词根 seed、classify 词表完全相同，
       * 打平时按 priority → order 决胜，**先建的领域永远赢**——实测 A 收 14 条、B 收 0 条。
       * 配置层全对（feedCount=3、alreadyAdded 也对），但用户打开 B 的日报发现一条都没有，
       * 比直接报错更难发现。
       *
       * 处理：条目来自多归属源时，在**归属集合内部**做轮转分配——
       * 分类器命中的领域优先，但当它已经比同源其它领域明显多时，改派给最少的那个。
       * 这样每个归属领域都能分到条目，同时不破坏「内容确实属于 A」的判断：
       * 只调整同一批共享源内部的分配比例，不会把条目派给归属集合之外的领域。
       */
      let finalModule = cls.module;
      const owned = Array.isArray(raw.feedDomains) ? raw.feedDomains : [];
      if (owned.length > 1) {
        // 候选：分类器命中的那个（如果在归属集合里）+ 集合里其它领域
        const hitOwned = owned.indexOf(cls.module) !== -1 ? cls.module : '';
        if (hitOwned) {
          // 命中领域已收条数 vs 集合内最少的领域：差距 >= 2 就改派，保证雨露均沾
          const counts = owned.map(function (id) { return feedDomainCount[id] || 0; });
          const minCount = Math.min(...counts);
          const hitCount = feedDomainCount[hitOwned] || 0;
          if (hitCount - minCount >= 2) {
            finalModule = owned
              .filter(function (id) { return id !== hitOwned; })
              .sort(function (a, b) { return (feedDomainCount[a] || 0) - (feedDomainCount[b] || 0); })[0] || hitOwned;
            if (finalModule !== hitOwned) raw = { ...raw, sharedRouted: true };
          }
        } else {
          // 分类结果不在归属集合里（跑偏到别的领域）：拉回集合内最少的那个
          finalModule = owned
            .slice()
            .sort(function (a, b) { return (feedDomainCount[a] || 0) - (feedDomainCount[b] || 0); })[0];
          raw = { ...raw, sharedRouted: true };
        }
        feedDomainCount[finalModule] = (feedDomainCount[finalModule] || 0) + 1;
      }
      raw = { ...raw, module: finalModule, classified: cls.confident };
      // 分类诊断信息：只写有值的字段，避免把空串塞进历史数据
      if (cls.matchedDomain) raw.matchedDomain = cls.matchedDomain;
      if (cls.reason) raw.classifyReason = cls.reason;
    } else {
      // 仓库的领域已经在上面「先定领域、再判时效」那一步算过了（preCls）。
      // 这里不再重复分类：重复调用不但浪费，更危险的是两次结果若不一致，
      // 时效门用的是一个领域、最终归堆用的是另一个领域。
    }

    seenUrls.add(url);
    acceptedTitles.push(raw.title);

    const firstSeen = knownFirstSeen.get(url) || knownFirstSeen.get(`t:${titleKey(raw.title)}`) || todayStr;
    const ageDays = daysBetween(firstSeen, todayStr);
    // 重复出现的条目逐日衰减，保证每天都有新东西
    const rotation = ageDays <= 0 ? 1 : Math.max(0.3, 1 - ageDays * 0.22);

    const item = {
      ...raw,
      id: hashId(url + raw.title),
      url: raw.url,
      title: cleanText(raw.title).slice(0, 160),
      summary: truncate(raw.summary || '', 400),
      score: (raw.kind === 'repo' ? repoHeat(raw) : articleHeat(raw)) * rotation,
      baseScore: raw.kind === 'repo' ? repoHeat(raw) : articleHeat(raw),
      firstSeen,
      ageDays,
      generatedAt: now,
      isNewToday: ageDays <= 0,
    };
    if (raw.kind === 'repo') {
      item.starVelocity = Math.round(starVelocity(item));
      item.repoAge = Math.round(repoAgeDays(item));
    }
    item.tags = deriveTags(item);

    // 复用历史里已有的 AI 摘要，避免重复采集时被机翻覆盖（省钱也保质量）
    const reused = knownSummary.get(url) || knownSummary.get(`t:${titleKey(raw.title)}`);
    if (reused && (!item.summaryZh || item.summaryQuality !== 'ai')) {
      item.summaryZh = reused.summaryZh;
      item.summaryQuality = 'ai';
      item.summaryFrom = reused.summaryFrom;
      if (!item.titleZh && reused.titleZh) item.titleZh = reused.titleZh;
    }

    candidates.push(item);
  }

  /**
   * 空态兜底（关键）：
   * modulesConfig.order 可能为空——用户把所有领域都禁用/删光了。
   * 原实现在这种情况下会把所有条目静默丢弃（一轮都不跑），这违反「兜底不是残废」。
   * 这里显式补一个「未分类」领域，保证：
   *   ① 不崩（byModule[undefined] 不会出现）
   *   ② 不丢数据（条目仍然按配额入选）
   */
  let order = Array.isArray(modulesConfig && modulesConfig.order) ? modulesConfig.order.filter(Boolean) : [];
  let implicitDomain = '';
  if (!order.length) {
    implicitDomain = UNCATEGORIZED_DOMAIN;
    order = [implicitDomain];
    // 兜底领域的展示信息：仅用于配额与分组，不写进 modules.json
    quotaMap[implicitDomain] = { ...DEFAULT_QUOTA };
  }

  const byModule = {};
  const usedIds = new Set();

  // 第一轮：只取「本来就是该领域」的条目，遵守文章/仓库配额与来源多样性
  // 注意：不再强行凑满 perModule——宁可少而精，也不拿旧内容填坑
  //
  // 选序逻辑抽到 domains.js 的 selectForDomain：试采（trial.js）调的是**同一个函数**。
  // 原来两边各写一套，封顶和来源多样性的细节一旦不同，
  // 「试采看到 N 条、第二天得到 M 条」就会对不上（P1-1 实测候选 20 条时 8 vs 14）。
  for (const mod of order) {
    const quota = quotaMap[mod] || DEFAULT_QUOTA;
    const own = candidates.filter((c) => c.module === mod && !usedIds.has(c.id)).sort((a, b) => b.score - a.score);
    const { picked } = selectForDomain(
      own.map((c) => ({ ...c, heat: c.score })),
      { article: quota.article, repo: quota.repo }
    );
    // 回填成原始对象（selectForDomain 返回的是浅拷贝，需要找回带 id 的原对象）
    const byId = new Map(own.map((c) => [c.id, c]));
    const real = picked.map((c) => byId.get(c.id) || c);

    for (const c of real) usedIds.add(c.id);
    byModule[mod] = real;
  }

  // 兜底领域：把「分类结果不在 order 里」的条目收进来，避免静默丢失
  if (implicitDomain) {
    const rest = candidates
      .filter((c) => !usedIds.has(c.id) && (c.score || 0) >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, DEFAULT_QUOTA.article + DEFAULT_QUOTA.repo);
    for (const c of rest) {
      usedIds.add(c.id);
      byModule[implicitDomain].push({ ...c, module: implicitDomain });
    }
  }

  // 第二轮：某领域内容太少时，从其它领域借严格相关的条目补位（同样受分数门槛约束）
  for (const mod of order) {
    const quota = quotaMap[mod] || DEFAULT_QUOTA;
    const target = quota.article + quota.repo;
    const floor = Math.min(8, target);
    if (!byModule[mod] || byModule[mod].length >= floor) continue;
    const filler = candidates
      .filter((c) => !usedIds.has(c.id) && moduleFit(c, mod) && (c.score || 0) >= 0.4)
      .sort((a, b) => b.score - a.score);
    for (const c of filler) {
      if (byModule[mod].length >= floor) break;
      usedIds.add(c.id);
      byModule[mod].push({ ...c, module: mod, borrowedFrom: c.module });
    }
  }

  // 第三轮：话题聚类（同一事件的重复报道合并），仓库条目单独聚类
  for (const mod of order) {
    if (!byModule[mod]) byModule[mod] = [];
    const arts = byModule[mod].filter((c) => c.kind === 'article');
    const repos = byModule[mod].filter((c) => c.kind === 'repo');
    const clustered = clusterTopics(arts).sort((a, b) => b.score - a.score);
    byModule[mod] = [...clustered, ...repos];
  }

  const items = Object.values(byModule).flat();
  // 聚类完成后才能算重要度（topicCount 依赖聚类结果）
  for (const it of items) {
    const imp = importanceOf(it);
    it.importance = imp.level;
    it.importanceSignals = imp.signals;
  }
  return { items, byModule, generatedAt: now, implicitDomain };
}

// 整理流水线：时效准入 → 去重 → 打标 → 打分（星速 / 新鲜度）→ 按模块配额精选
import { cleanText, hashId, truncate } from './util.js';
import { repoHeat, repoAgeDays, starVelocity } from './github.js';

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

/** 能否把某条目借到目标模块：只用强信号，不用模糊 tag（tag 里出现 "Java" 不代表它是 Java 项目） */
function moduleFit(item, module) {
  if (item.module === module) return true;
  if (item.kind === 'repo') {
    // 仓库：必须重新分类后确实落在目标模块，才允许借位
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
    if (item.points >= 400) { signals.push('高热度'); level = 'top'; }
    else if (item.points >= 150 && level === 'normal') level = 'high';
  }
  return { level, signals };
}


const QUOTA = {
  hot: { article: 16, repo: 0 },
  ai: { article: 8, repo: 10 },
  dsh: { article: 4, repo: 12 },
  devtools: { article: 5, repo: 11 },
  ppt: { article: 4, repo: 12 },
  office: { article: 6, repo: 10 },
  javaweb: { article: 4, repo: 12 },
  tech: { article: 8, repo: 8 },
};

/* ---------- 文章内容分类：按关键词打分，来源只作为先验 ---------- */
const MODULE_KEYWORDS = {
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

/** 明显不属于「互联网 / 技术」圈子的内容，直接丢弃 */
const OFF_TOPIC = /(明星|绯闻|离婚|结婚|综艺|电视剧|电影票房|足球|篮球|NBA|世界杯|彩票|星座|风水|减肥|养生|房价|楼盘|招聘|裁员补偿|车祸)/i;

/** 泛新闻 / 汽车 / 消费电子：属于热点，不算技术模块 */
const HOT_ONLY = /(早报|晚报|日报|周报|周刊|盘点|一览|速览|合集|roundup|weekly|新车|车型|纯电|混动|续航|座舱|智驾|自动驾驶|车机|SUV|轿车|手机发布|新品发布|开箱|体验评测|售价|预售|上市|主板|显卡|处理器|芯片|设备数|占比|出货量|亮相|曝光|官宣|发布会|鸿蒙|HarmonyOS|iOS|安卓|Windows 1[01])/i;

/** hot 模块的低质标题：纯情绪、纯提问、无信息量 */
/** hot 模块的低质标题：纯情绪、纯提问、无信息量 */
const LOW_QUALITY_TITLE = /^(别说了|天啊|震惊|无语|离谱|笑死|就这|真的吗|stop it|wow)|(会再临|是真的吗|怎么办|如何评价|你怎么看)/i;

/** 消费电子 / 生活方式内容：只进 hot，不进技术模块 */
const LIFESTYLE = /(戒指|手表|手环|耳机|音箱|相机|镜头|键盘|鼠标|充电宝|穿搭|咖啡|旅行|美食|酒店|家居|桌搭|好物|开箱|体验|评测|试玩|买了啥|新玩意|一日一技|派早报)/i;

/** 给一个仓库判定模块：靠标题 / 描述 / 语言，topics 权重最低（很多仓库会把所有支持的语言都塞进 topics） */
export function classifyRepo(item) {
  // 语言是最强的信号：一个 Rust 项目不会因为描述里提到 java 就变成 JavaWeb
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
export function classifyArticle(item) {
  const title = `${item.title || ''} ${item.titleZh || ''}`;
  const text = `${title} ${item.summary || ''}`.slice(0, 400);

  // 消费电子 / 生活方式 → 热点
  if (LIFESTYLE.test(title) && !/大模型|agent|api|开源|github|开发|框架|数据库/i.test(title)) {
    return { module: 'hot', confident: true };
  }

  // 泛新闻 / 汽车 / 消费电子 → 热点
  if (HOT_ONLY.test(title)) return { module: 'hot', confident: true };

  const scores = {};
  for (const [mod, rules] of Object.entries(MODULE_KEYWORDS)) {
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
    for (const rules of Object.values(MODULE_KEYWORDS)) {
      let s = 0;
      for (const [re, w] of rules) if (re.test(text)) s += w;
      if (s > best) best = s;
    }
    return best;
  })();

  if (rawKeyword < 1.5) {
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
  const acceptedTitles = []; // 用于标题近似去重

  for (let raw of [...repos, ...articles]) {
    const url = normalizeUrl(raw.url);
    if (!url || seenUrls.has(url)) continue;

    /* ---- 时效准入：这是「要新」的第一道硬门槛 ---- */
    if (raw.kind === 'repo') {
      if (isJunkRepo(raw)) continue;
      const age = repoAgeDays(raw);
      const vel = starVelocity(raw);
      // 分档准入：越老的项目，要求越猛的星速才配占一个位置
      if (age > 365) {
        if (vel < 300) continue; // 一年以上：除非真在爆发，否则淘汰
      } else if (age > 90) {
        if (vel < 100) continue;
      } else if (age > 30) {
        if (vel < 30) continue;
      }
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

    // 文章按内容重新判定模块；跑偏的内容直接丢弃
    if (raw.kind === 'article') {
      const t = `${raw.title} ${raw.titleZh || ''}`;
      if (OFF_TOPIC.test(t)) continue;
      const cls = classifyArticle(raw);
      // hot 模块过滤掉纯情绪 / 纯提问标题
      if (LOW_QUALITY_TITLE.test(t.trim()) && (raw.title || '').length < 70) continue;
      raw = { ...raw, module: cls.module, classified: cls.confident };
    } else {
      // 仓库也按内容归类，否则新项目会全部堆在查询来源的模块里
      raw = { ...raw, module: classifyRepo(raw) };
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

  const byModule = {};
  const usedIds = new Set();

  // 第一轮：只取「本来就是该模块」的条目，遵守文章/仓库配额与来源多样性
  // 注意：不再强行凑满 perModule——宁可少而精，也不拿旧内容填坑
  for (const mod of modulesConfig.order) {
    const quota = QUOTA[mod] || { article: 6, repo: 8 };
    const own = candidates.filter((c) => c.module === mod && !usedIds.has(c.id)).sort((a, b) => b.score - a.score);
    const picked = [];
    const moduleCap = quota.article + quota.repo;

    // 来源多样性：单个来源最多占本模块的 40%
    const maxPerSource = Math.max(3, Math.round(moduleCap * 0.4));
    const sourceCount = new Map();
    const canTake = (c) => (sourceCount.get(c.source) || 0) < maxPerSource;

    const takeBy = (pool, limit) => {
      const kind = pool[0]?.kind;
      for (const c of pool) {
        if (picked.filter((p) => p.kind === kind).length >= limit) break;
        if (picked.includes(c) || !canTake(c)) continue;
        picked.push(c);
        sourceCount.set(c.source, (sourceCount.get(c.source) || 0) + 1);
      }
    };

    takeBy(own.filter((c) => c.kind === 'article'), quota.article);
    takeBy(own.filter((c) => c.kind === 'repo'), quota.repo);

    // 补齐：只在「同类还没到配额」且「分数过线」时补，不再无脑填满
    const fillMin = quota.article + quota.repo;
    if (picked.length < fillMin) {
      for (const c of own) {
        if (picked.length >= fillMin) break;
        if (picked.includes(c)) continue;
        // 低分内容不补位：0.35 以下说明既不够新也不够热
        if ((c.score || 0) < 0.35) continue;
        picked.push(c);
        sourceCount.set(c.source, (sourceCount.get(c.source) || 0) + 1);
      }
    }

    for (const c of picked) usedIds.add(c.id);
    byModule[mod] = picked;
  }

  // 第二轮：某模块内容太少时，从其它模块借严格相关的条目补位（同样受分数门槛约束）
  for (const mod of modulesConfig.order) {
    const target = QUOTA[mod] ? QUOTA[mod].article + QUOTA[mod].repo : 14;
    const floor = Math.min(8, target);
    if (byModule[mod].length >= floor) continue;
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
  for (const mod of modulesConfig.order) {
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
  return { items, byModule, generatedAt: now };
}

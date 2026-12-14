// 领域 → 推荐订阅源（config/domain-feeds.json）
//
// 解决什么问题（Round 4）：
//   Round 3 把 14 个 RSS 源从「写死」变成「可配」，但 14 个全是科技媒体——
//   岩土工程从业者打开设置，依然找不到一个对口的源，还是得自己去找 RSS 地址。
//   这一步劝退了绝大多数人。所以这里给每个领域预置「推荐订阅源」，
//   用户建完领域就能一键订阅，不用自己去搜。
//
// 数据诚实性（契约 6.1）：
//   每个源的 itemCount 都是**实测抓到的条目数**，verifiedAt 是最后验证日期。
//   没实测过的 URL 一律不写进来——填了就是假承诺，用户点了就是失败。
//   对不上的领域宁可留空（返回空数组 + 一句说明），也不硬凑。
//
// 兜底原则（违反即失败）：
//   1. loadDomainFeeds() 永不抛异常：文件缺失 / 损坏 / 结构非法 → BUILTIN_DOMAIN_FEEDS
//   2. 文件缺失时把内置表落盘（与 domain-roots.js 的做法一致）
//   3. 匹配不到任何领域 → 返回空数组 + 人话说明，绝不返回 undefined
//   4. 推荐源永远不包含「全部内置源」——那是「什么都推」等于「什么都没推」
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, fetchText, log, readJSON, writeJSON } from './util.js';
import { normalizeFeedUrl, loadFeeds, addFeed, feedBelongsTo } from './sources.js';
import { getDomain } from './domains.js';
import { parseFeed } from './rss.js';
import { isWithinFeedWindow } from './feeds.js';

export const DOMAIN_FEEDS_FILE = path.join(CONFIG_DIR, 'domain-feeds.json');
export const DOMAIN_FEEDS_VERSION = 1;

/** 单个推荐源验证时的超时（毫秒）。比采集短：这是「点一下看看活没活」，不是正式采集 */
export const VERIFY_TIMEOUT_MS = 15000;
/** 一次最多验证多少个源（防止配置被写进几百个源时卡死接口） */
// 一次最多验证多少个源。
// 原来写死 40，但配置扩到 26 个领域 / 52 个唯一 URL 后，尾部 12 个源
// 永远不会被验证到——「重新验证」按钮点下去，那 12 个源永远显示旧数据，
// 而用户完全看不出来（Round 5 自查时被 C5 测试抓到）。
// 改成跟随配置规模，并留一个硬上限防止配置被写坏后无限抓。
const MAX_VERIFY = 120;

/**
 * 内置兜底表：只放**已实测可用**的 5 类（地球/医学/工程材料/生物/技术）。
 *
 * 为什么兜底表比配置文件小：配置文件是完整版（覆盖 20 个领域），
 * 这里只保留「即使配置文件丢了也一定能用」的核心几类。
 * 兜底不是残废——用户最常建的垂直领域（岩土、医学影像、材料）都在里面。
 */
export const BUILTIN_DOMAIN_FEEDS = [
  {
    domain: 'earth',
    aliases: ['岩土', '地质', '边坡', '基坑', '土工', '地基', '勘察', '隧道', '地球科学', '地球', '环境', 'geotech', 'geotechnical', 'slope stability', 'soil mechanics', 'geology', 'earth science', 'environmental'],
    feeds: [
      { name: 'ScienceDaily 地球科学', url: 'https://www.sciencedaily.com/rss/earth_climate.xml', verified: true, itemCount: 60, note: '综合地球科学新闻，更新频繁' },
      { name: 'Phys.org 地球科学', url: 'https://phys.org/rss-feed/earth-news/', verified: true, itemCount: 30, note: '地球科学方向的研究进展摘要' },
      { name: 'Nature 地球科学', url: 'https://www.nature.com/ngeo.rss', verified: true, itemCount: 8, note: '顶刊地球科学，条目少但都是硬研究' },
    ],
  },
  {
    domain: 'med',
    aliases: ['医学', '医疗', '健康', '临床', '医学影像', '影像组学', '放射', '病理', '超声', '核磁', 'medicine', 'medical', 'health', 'clinical', 'radiology', 'radiomics', 'biomedical', 'dicom', 'mri'],
    feeds: [
      { name: 'ScienceDaily 健康医学', url: 'https://www.sciencedaily.com/rss/health_medicine.xml', verified: true, itemCount: 60, note: '综合医学健康新闻，更新频繁' },
      { name: 'Nature 医学', url: 'https://www.nature.com/nm.rss', verified: true, itemCount: 8, note: '顶刊医学研究，条目少但质量高' },
    ],
  },
  {
    domain: 'eng',
    aliases: ['材料', '材料科学', '工程材料', '制造', '机械', '力学', '复合材料', '纳米', 'engineering', 'materials', 'manufacturing', 'mechanical'],
    feeds: [
      { name: 'ScienceDaily 工程材料', url: 'https://www.sciencedaily.com/rss/matter_energy.xml', verified: true, itemCount: 60, note: '材料、能源与工程方向的研究报道' },
      { name: 'Nature 材料', url: 'https://www.nature.com/nmat.rss', verified: true, itemCount: 8, note: '顶刊材料科学研究' },
    ],
  },
  {
    domain: 'bio',
    aliases: ['生物', '生物信息', '基因', '测序', '蛋白', '组学', '生物技术', 'bioinformatics', 'genomics', 'sequencing', 'biology', 'biotechnology'],
    feeds: [
      { name: 'Nature 生物技术', url: 'https://www.nature.com/nbt.rss', verified: true, itemCount: 8, note: '生物技术与方法学研究' },
      { name: 'Phys.org 生物', url: 'https://phys.org/rss-feed/biology-news/', verified: true, itemCount: 30, note: '生物学研究进展摘要' },
    ],
  },
  {
    domain: 'tech',
    aliases: [],
    // 技术类是「泛领域」，任何具体领域都不该被它抢走，所以它的词全放 weakAliases。
    weakAliases: ['开发工具', '命令行', '编辑器', '终端', '编程', '编译器', '运行时', '前端', '后端', '网页', '数据库', '云原生', '容器', '运维', '安全', '加密', '隐私', '监控', '可观测性', '日志', '爬虫', '软件', '开源', 'developer tools', 'cli', 'terminal', 'editor', 'programming', 'compiler', 'runtime', 'frontend', 'backend', 'database', 'devops', 'kubernetes', 'security', 'encryption', 'privacy', 'monitoring', 'open source', 'software'],
    feeds: [
      { name: 'Lobste.rs', url: 'https://lobste.rs/rss', verified: true, itemCount: 25, note: '高信噪比技术社区，偏工程实践' },
      { name: 'Hacker News', url: 'https://hnrss.org/frontpage', verified: true, itemCount: 20, note: '技术圈热榜，覆盖广' },
    ],
  },
];

/* ------------------------------------------------------------------ */
/* 规范化                                                              */
/* ------------------------------------------------------------------ */

function str(v, max) {
  const s = String(v == null ? '' : v).trim();
  return max ? s.slice(0, max) : s;
}

function toList(input, max) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const w of input) {
    const s = str(w, 40);
    if (!s) continue;
    const key = s.toLowerCase();
    if (out.some(function (x) { return x.toLowerCase() === key; })) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function toFeed(input) {
  const f = input && typeof input === 'object' ? input : {};
  // URL 必须能规范化成合法 http(s)；不合法就丢掉这一条，而不是留个点了会失败的假源
  const url = normalizeFeedUrl(f.url);
  if (!url) return null;
  const count = Number(f.itemCount);
  const recent = Number(f.recentCount);
  return {
    name: str(f.name, 60) || hostOf(url),
    url: url,
    verified: f.verified === true,
    // itemCount = 源里总共有多少条；recentCount = 采集窗口（14 天）内有多少条。
    //
    // 契约 3.2：界面上必须让用户看到「近 14 天 N 条」，因为 itemCount 会骗人——
    // ScienceDaily 地球科学源内有 60 条，但 14 天内只有 10 条，用户订了
    // 只会收到 10 条。只显示 60 就是假承诺。
    //
    // recentCount 缺失（旧配置 / 还没验证过）时记 0，前端据此显示「未知」而不是 0，
    // 避免把「还没测」说成「一条都没有」。
    itemCount: Number.isFinite(count) && count > 0 ? Math.round(count) : 0,
    recentCount: Number.isFinite(recent) && recent >= 0 ? Math.round(recent) : 0,
    recentKnown: Number.isFinite(recent) && recent >= 0,
    note: str(f.note, 120),
    // lastCheck / lastError（C5）：记录「上次什么时候检查过、那次为什么没通过」。
    // 这两个字段必须进白名单，否则写回后再读就被过滤掉，等于没记
    // （Round 5 自查时被测试抓出来的真实 bug）。
    lastCheck: str(f.lastCheck, 20),
    lastError: str(f.lastError, 200),
  };
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return '未命名源'; }
}

/** 整理整份配置；一条有效映射都没有时返回 null（由调用方决定兜底） */
export function sanitizeDomainFeeds(input) {
  const src = Array.isArray(input) ? input : (input && Array.isArray(input.mappings) ? input.mappings : null);
  if (!src) return null;
  const mappings = [];
  const seenDomains = new Set();
  const seenUrls = new Set();
  for (const raw of src) {
    if (!raw || typeof raw !== 'object') continue;
    const domain = str(raw.domain, 40).toLowerCase();
    if (!domain) continue;
    if (seenDomains.has(domain)) continue;
    const feeds = [];
    for (const rf of (Array.isArray(raw.feeds) ? raw.feeds : [])) {
      const f = toFeed(rf);
      if (!f) continue;
      // 同一个 URL 在一份配置里只保留一次（同一映射内重复没有意义）
      if (feeds.some(function (x) { return x.url === f.url; })) continue;
      feeds.push(f);
      if (feeds.length >= 8) break;
    }
    // 没有任何可用源的映射直接丢掉：留着只会让「匹配到了但没东西」变成常态
    if (!feeds.length) continue;
    seenDomains.add(domain);
    for (const f of feeds) seenUrls.add(f.url);
    mappings.push({
      domain: domain,
      // family / related（Round 5）：空态「从相近领域借源」用。
      // family 是领域族（environment / engineering / life / science / ai /
      // software / business / content），related 是人工指定的相近领域。
      // 都是可选字段：旧配置没有它们也能跑，只是借源时只能靠名字相似度兜底。
      family: str(raw.family, 24),
      related: toList(raw.related, 8),
      aliases: toList(raw.aliases, 60),
      // weakAliases 是「泛词」：只在没有任何强别名命中时才允许生效。
      // 例如技术类的「安全 / 软件 / 数据库」——它们能描述几乎所有软件领域，
      // 放进强别名会让「边坡安全监测」被 tech 抢走（正是 Round 1 踩过的坑）。
      weakAliases: toList(raw.weakAliases, 60),
      feeds: feeds,
      // 跨映射去重后的 URL 数（诊断用，不落盘）
      _urls: feeds.map(function (x) { return x.url; }),
    });
    if (mappings.length >= 200) break;
  }
  if (!mappings.length) return null;
  const obj = input && !Array.isArray(input) ? input : {};
  const verifiedAt = str(obj.verifiedAt, 20);
  return {
    version: DOMAIN_FEEDS_VERSION,
    verifiedAt: /^\d{4}-\d{2}-\d{2}$/.test(verifiedAt) ? verifiedAt : '',
    note: str(obj.note, 400),
    mappings: mappings.map(function (m) {
      return {
        domain: m.domain,
        ...(m.family ? { family: m.family } : {}),
        ...(m.related && m.related.length ? { related: m.related } : {}),
        aliases: m.aliases,
        weakAliases: m.weakAliases,
        feeds: m.feeds,
      };
    }),
  };
}

let cache = { mtimeMs: -1, cfg: null };

/** 读推荐源配置：永不抛异常，任何异常都退回内置表 */
export function loadDomainFeeds() {
  try {
    if (!fs.existsSync(DOMAIN_FEEDS_FILE)) {
      writeJSON(DOMAIN_FEEDS_FILE, {
        version: DOMAIN_FEEDS_VERSION,
        verifiedAt: '',
        mappings: BUILTIN_DOMAIN_FEEDS,
      });
    }
  } catch { /* 没写权限也不影响推荐：下面走兜底 */ }
  try {
    const st = fs.statSync(DOMAIN_FEEDS_FILE);
    if (cache.cfg && cache.mtimeMs === st.mtimeMs) return cache.cfg;
    const cfg = sanitizeDomainFeeds(readJSON(DOMAIN_FEEDS_FILE, null));
    if (cfg) {
      cache = { mtimeMs: st.mtimeMs, cfg: cfg };
      return cfg;
    }
  } catch { /* 走兜底 */ }
  return sanitizeDomainFeeds({ version: DOMAIN_FEEDS_VERSION, mappings: BUILTIN_DOMAIN_FEEDS })
    || { version: DOMAIN_FEEDS_VERSION, verifiedAt: '', note: '', mappings: [] };
}

export function saveDomainFeeds(input) {
  const cfg = sanitizeDomainFeeds(input);
  if (!cfg) throw new Error('推荐源配置不合法：需要 { mappings: [{ domain, aliases, feeds: [{ url }] }] }');
  writeJSON(DOMAIN_FEEDS_FILE, cfg);
  try {
    cache = { mtimeMs: fs.statSync(DOMAIN_FEEDS_FILE).mtimeMs, cfg: cfg };
  } catch {
    cache = { mtimeMs: -1, cfg: cfg };
  }
  return cfg;
}

/* ------------------------------------------------------------------ */
/* 领域匹配                                                            */
/* ------------------------------------------------------------------ */

const CJK_RE = /[\u4e00-\u9fff]/;

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把一个别名编译成匹配函数。
 *
 * 中文没有词边界，子串匹配即可；英文必须走词边界——
 * 否则 `ai` 会命中 `email`，`dam` 会命中 `amsterdam`，`ml` 会命中 `html`。
 * 这是 Round 1 在 classify 上踩过的坑（java → javascript），这里沿用同一套规则。
 */
function aliasMatcher(alias) {
  const a = str(alias, 40).toLowerCase();
  if (!a) return null;
  if (CJK_RE.test(a)) {
    return function (text) { return text.indexOf(a) !== -1; };
  }
  const body = a.split(/\s+/).map(escapeRe).join('[\\s-]+');
  const tail = /\s/.test(a) ? '' : '(?:s|es)?';
  let re;
  try {
    re = new RegExp('(^|[^a-z0-9])' + body + tail + '($|[^a-z0-9])');
  } catch {
    return function (text) { return text.indexOf(a) !== -1; };
  }
  return function (text) { return re.test(text); };
}

/**
 * 把领域的所有线索拼成一段小写文本，用于和别名比对。
 * 线索来源（契约 4.2 的同一套思路）：
 *   领域名 / 英文名 / 说明 / classify 的 strong + weak / 采集关键词
 * 只填了中文名的用户也能匹配上——这正是「建『岩土工程』就该看到地球科学源」的前提。
 */
export function cluesOf(domain) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const parts = [d.name, d.en, d.desc];
  const cls = d.classify && typeof d.classify === 'object' ? d.classify : {};
  for (const w of (Array.isArray(cls.strong) ? cls.strong : [])) parts.push(w);
  for (const w of (Array.isArray(cls.weak) ? cls.weak : [])) parts.push(w);
  for (const k of (Array.isArray(d.keywords) ? d.keywords : [])) {
    if (k && typeof k === 'object') parts.push(k.q);
    else if (typeof k === 'string') parts.push(k);
  }
  return parts.filter(Boolean).map(function (x) { return String(x).toLowerCase(); }).join(' ');
}

/**
 * 给一个领域找最匹配的推荐源映射。
 *
 * 裁决顺序（必须按这个顺序，否则「泛领域抢垂直领域」的 bug 会回来）：
 *   1. 领域 id / 名称 与映射 domain 完全一致 → 直接命中（最强信号）
 *   2. 强别名命中：按「命中别名总长度」降序（越长越具体）
 *   3. 都没有时才看弱别名（技术类这种泛领域）
 *   4. 仍然同分 → 按配置顺序（垂直领域排在通用领域之前）
 *
 * @returns {{ matched: string, matchedBy: string, mapping: object|null }}
 */
export function matchDomainFeed(domain, cfg) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const config = cfg && Array.isArray(cfg.mappings) ? cfg : loadDomainFeeds();
  const id = str(d.id, 40).toLowerCase();
  const name = str(d.name, 40).toLowerCase();

  // 1) 完全一致：领域 id 或名称就是映射名（如用户直接建了个叫「ai」的领域）
  for (const m of config.mappings) {
    if (id && m.domain === id) return { matched: m.domain, matchedBy: 'domain:' + m.domain, mapping: m };
    if (name && m.domain === name) return { matched: m.domain, matchedBy: 'domain:' + m.domain, mapping: m };
  }

  const text = cluesOf(d);
  if (!text) return { matched: '', matchedBy: '', mapping: null };

  /**
   * 在某个映射的别名表里找最佳命中。
   *
   * 打分口径：**最长命中的那个别名**才算分（不是所有命中长度求和）。
   * 为什么：求和会让「一堆短泛词」压过「一个长专名」——例如某映射同时有
   * 材料/工程/化学 三个 2 字词（6 分），就会压过另一个映射的 5 字专名（5 分），
   * 而那恰恰是最具体的那个。用最长词长度 + 命中个数做次级排序，
   * 语义是「这个领域最具体的特征词有多长」。
   *
   * hit 的挑选顺序：先看是否直接出现在领域名里（用户一眼能对上），
   * 其次取最长。这样「机器人」领域的 matchedBy 是「机器人」而不是「slam」。
   */
  const bestOf = function (aliases) {
    const nameText = name;
    let score = 0;
    let count = 0;
    let hit = '';
    let hitFromName = false;
    for (const a of aliases || []) {
      const test = aliasMatcher(a);
      if (!test || !test(text)) continue;
      count++;
      if (a.length > score) score = a.length;
      const inName = !!nameText && test(nameText);
      // 优先选「出现在领域名里」的别名；同类里选更长的
      if (!hit
        || (inName && !hitFromName)
        || (inName === hitFromName && a.length > hit.length)) {
        hit = a;
        hitFromName = inName;
      }
    }
    return count ? { score: score, count: count, hit: hit, mapping: null } : null;
  };

  let bestStrong = null;
  let bestWeak = null;
  for (const m of config.mappings) {
    const s = bestOf(m.aliases);
    if (s) {
      s.mapping = m;
      if (!bestStrong || s.score > bestStrong.score
        || (s.score === bestStrong.score && s.count > bestStrong.count)) bestStrong = s;
      continue; // 这个映射已经有强命中，就不再降级看它的弱别名
    }
    // 弱别名：只在完全没有强命中时才可能被采纳（下面统一判断）
    const w = bestOf(m.weakAliases);
    if (w) {
      w.mapping = m;
      if (!bestWeak || w.score > bestWeak.score
        || (w.score === bestWeak.score && w.count > bestWeak.count)) bestWeak = w;
    }
  }

  if (bestStrong) {
    return {
      matched: bestStrong.mapping.domain,
      matchedBy: 'alias:' + bestStrong.hit,
      viaWeak: false,
      mapping: bestStrong.mapping,
    };
  }
  if (bestWeak) {
    // viaWeak: 命中来自 weakAliases。这类命中必须让上层知道，
    // 因为「环境」「生态」「科技」这种泛词兜出来的源不是专属源（C3）。
    return {
      matched: bestWeak.mapping.domain,
      matchedBy: 'alias:' + bestWeak.hit,
      viaWeak: true,
      mapping: bestWeak.mapping,
    };
  }
  return { matched: '', matchedBy: '', viaWeak: false, mapping: null };
}

/* ------------------------------------------------------------------ */
/* 相近领域借源（Round 5）                                              */
/* ------------------------------------------------------------------ */

/**
 * 领域族的中文名（空态里给用户看「这些源其实属于哪个方向」）。
 * 内部标识符绝不泄漏到界面（契约 5.7）。
 */
const FAMILY_LABELS = {
  environment: '环境与地球',
  engineering: '工程与制造',
  life: '生命与健康',
  science: '基础科学',
  ai: '人工智能',
  software: '软件与工程',
  business: '商业与行业',
  content: '内容与创作',
};

/** 领域族 → 一句人话说明（借源时告诉用户「为什么这几个领域算相近」） */
const FAMILY_HINTS = {
  environment: '都关心自然环境、空间数据与工程现场',
  engineering: '都关心材料、结构与设备',
  life: '都关心生物、健康与养殖',
  science: '都关心基础研究与实验',
  ai: '都关心模型、智能体与自动化',
  software: '都关心代码、系统与工具链',
  business: '都关心交易、合规与运营',
  content: '都关心内容的生产与呈现',
};

/**
 * 中文别名的字符二元组（用于「没匹配到任何映射」时按名字找相近领域）。
 *
 * 为什么不用编辑距离：中文领域名普遍很短（「跨境电商」4 字），编辑距离
 * 会把「电商」和「电影」算得很近。二元组重叠对短中文名的区分度更好，
 * 而且天然偏向「共享一个完整词」的候选（跨境电商 / 电商 共享「电商」）。
 */
function bigrams(text) {
  const s = String(text || '').toLowerCase().replace(/[\s\p{P}]/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/**
 * 给一个**没有预置源**的领域找「相近领域」（空态第 ② 步用）。
 *
 * 三种线索，按可靠度排序：
 *   1. 领域的 family 字段（如果调用方传了）→ 同族领域，人工保证可靠
 *   2. related 反查：哪些映射把本领域列进了 related（对称扩展）
 *   3. 名字相似度：中文二元组重叠 / 英文词重叠 —— 兜底，可能不准，所以给 score
 *
 * @returns {{ matched:string, family:string, familyLabel:string, hint:string,
 *             items:[{ domain, label, family, feeds:[{name,url,itemCount,note}],
 *                      why, score }] }}
 */
export function relatedDomains(domain, cfg) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const config = cfg && Array.isArray(cfg.mappings) ? cfg : loadDomainFeeds();
  const byDomain = new Map(config.mappings.map(function (m) { return [m.domain, m]; }));

  const id = str(d.id, 40).toLowerCase();
  const name = str(d.name, 40).toLowerCase();
  const hit = matchDomainFeed(d, config);
  const selfDomain = hit.mapping ? hit.mapping.domain : (byDomain.has(id) ? id : '');
  const selfFamily = str(d.family, 24) || (selfDomain && byDomain.get(selfDomain)
    ? str(byDomain.get(selfDomain).family, 24) : '');

  const picked = [];
  const seen = new Set(selfDomain ? [selfDomain] : []);

  const push = function (mapping, why, score) {
    if (!mapping || seen.has(mapping.domain)) return;
    seen.add(mapping.domain);
    picked.push({
      domain: mapping.domain,
      label: DOMAIN_LABELS[mapping.domain] || mapping.aliases[0] || mapping.domain,
      family: str(mapping.family, 24),
      // 只带 3 个源：借源是「先有东西看」，不是把别人整个订阅列表搬过来
      feeds: mapping.feeds.slice(0, 3).map(function (f) {
        return { name: f.name, url: f.url, itemCount: f.itemCount, verified: f.verified === true, note: f.note };
      }),
      why: why,
      score: score,
    });
  };

  // 1) 显式 related（人工指定，最可靠）
  if (selfDomain) {
    const self = byDomain.get(selfDomain);
    for (const r of (self && Array.isArray(self.related) ? self.related : [])) {
      push(byDomain.get(str(r, 40).toLowerCase()), '同类领域', 100);
    }
  }
  // 2) 反查：别人把本领域当相近领域
  if (selfDomain) {
    for (const m of config.mappings) {
      if (!Array.isArray(m.related)) continue;
      if (m.related.indexOf(selfDomain) === -1) continue;
      push(m, '同类领域', 95);
    }
  }
  // 3) 同族（family）
  if (selfFamily) {
    for (const m of config.mappings) {
      if (str(m.family, 24) !== selfFamily) continue;
      push(m, '同属' + (FAMILY_LABELS[selfFamily] || '这一类'), 80);
    }
  }
  // 4) 名字相似度兜底：只在前三步一个都没有时用，避免把不相干领域塞给用户
  if (!picked.length) {
    const probes = bigrams(name);
    const scored = [];
    for (const m of config.mappings) {
      if (m.domain === selfDomain) continue;
      let score = 0;
      for (const a of m.aliases) {
        const bg = bigrams(a);
        if (!bg.size) continue;
        let common = 0;
        for (const g of bg) if (probes.has(g)) common++;
        if (common >= 2) score = Math.max(score, common / Math.min(bg.size, Math.max(probes.size, 1)));
      }
      if (score > 0) scored.push({ mapping: m, score: score });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    for (const s of scored.slice(0, 3)) {
      push(s.mapping, '名字相近', Math.round(40 + s.score * 20));
    }
  }

  // 5) 最后的兜底：名字八竿子打不着（「殡葬服务」「民宿旅游」）时，
  //    也不能返回空列表让用户面对一堵墙。
  //
  //    为什么给「泛技术 + 商业」而不是随便挑几个：这两个映射的源覆盖面最广
  //    （技术媒体会报道各行各业，商业媒体会报道各种生意），借来看个大概
  //    比什么都没有强。**必须标注 why，让用户知道这不是对口的源**——
  //    悄悄塞不相干的源，比空态更伤害信任。
  if (!picked.length) {
    for (const id of ['tech', 'hot']) {
      const m = byDomain.get(id);
      if (m) push(m, '覆盖面较广的通用源（不对口，仅供参考）', 10);
    }
  }

  // 按 score 降序，最多 4 个（再多用户选不过来）
  picked.sort(function (a, b) { return b.score - a.score; });
  const items = picked.slice(0, 4);

  return {
    matched: selfDomain,
    family: selfFamily,
    familyLabel: selfFamily ? (FAMILY_LABELS[selfFamily] || '') : '',
    hint: selfFamily ? (FAMILY_HINTS[selfFamily] || '') : '',
    items: items,
  };
}

/* ------------------------------------------------------------------ */
/* 推荐（核心接口）                                                    */
/* ------------------------------------------------------------------ */

/** 领域暂时没有预置源时给用户看的话（人话，不露内部标识符） */
export const NO_MATCH_MESSAGE = '这个领域暂时没有预置资讯源，你可以手动添加。';

/**
 * 兜底源所属领域的中文名（P1-2）。
 *
 * 弱别名兜底时，前端要告诉用户「这些源其实是哪个方向的」。
 * 硬编码「泛技术源」对 earth / med / finance 的兜底是说谎——
 * 对「环保工程」说「以下是泛技术源」，而给的其实是 ScienceDaily 地球科学。
 */
const DOMAIN_LABELS = {
  earth: '地球科学', water: '水利', arch: '建筑', med: '健康医学', bio: '生物',
  agri: '农业', eng: '工程材料', chem: '化学', physics: '物理', ai: '人工智能',
  tech: '泛技术', hardware: '硬件', semiconductor: '半导体', robot: '机器人',
  energy: '能源', gis: '地理信息', legal: '法律', finance: '财会金融',
  logistics: '物流', edu: '教育', javaweb: 'Java 后端', devtools: '开发工具',
  office: '办公', ppt: '演示', dsh: 'Agent', hot: '互联网热点',
  // Round 5 新增的 14 个专属领域：借源时要用中文名，内部 id 不能露给用户（契约 5.7）
  ecommerce: '电商零售', dataviz: '数据可视化', pdf: 'PDF 文档', database: '数据库',
  cloudnative: '云原生', security: '网络安全', frontend: '前端', mobile: '移动端',
  video: '视频制作', audio: '音频', scraping: '数据采集', monitor: '监控运维',
  pet: '宠物', game: '游戏',
};

/**
 * 给某个领域推荐订阅源。
 *
 * 返回值结构固定（前端可直接渲染）：
 *   { domain, matched, matchedBy, feeds: [{ name, url, itemCount, verified, alreadyAdded, note }],
 *     message, verifiedAt }
 *
 * 关键约束：**绝不把全部内置源塞给用户**。这里只返回该领域映射下的源，
 * 每个映射最多 4 个（配置里限制到 8，实际写的都在 4 以内）。
 */
export function suggestFeedsForDomain(domain) {
  const d = domain && typeof domain === 'object' ? domain : {};
  const cfg = loadDomainFeeds();
  const hit = matchDomainFeed(d, cfg);

  if (!hit.mapping) {
    // Round 5：没有预置源时，光说「暂时没有」不够——用户需要一条出路。
    // 这里把「相近领域 + 它们的源」一并返回，前端第 ② 步直接可勾选。
    // 借源失败（配置损坏等）绝不能让整个推荐 500：related 为空数组即可。
    let related = { matched: '', family: '', familyLabel: '', hint: '', items: [] };
    try { related = relatedDomains(d, cfg); } catch { /* 借源是增强，不是必需 */ }
    return {
      domain: str(d.id, 40),
      matched: '',
      matchedBy: '',
      // 没匹配到不是「兜底」，两个标记都明确给 false，
      // 前端不用区分 undefined / false 两种情况。
      viaWeak: false,
      fallback: false,
      feeds: [],
      message: NO_MATCH_MESSAGE,
      verifiedAt: cfg.verifiedAt || '',
      // 空态三步出口需要的数据（Round 5）
      related: related.items,
      relatedFamily: related.familyLabel,
      relatedHint: related.hint,
    };
  }

  // 已经在**本领域**名下的源标 alreadyAdded，前端据此置灰。
  // 注意判据是「是否归属本领域」，不是「URL 是否存在于 feeds.json」——
  // 同一个 URL 可能已归属别的领域（ScienceDaily 地球科学被 earth/water/gis 共享），
  // 那种情况下本领域还没订阅，必须能继续勾选（C2）。
  let ownedUrls = new Set();
  try {
    for (const f of loadFeeds().feeds) {
      if (feedBelongsTo(f, hit.mapping ? d.id : '')) ownedUrls.add(f.url.toLowerCase());
    }
  } catch { /* 读不到配置就当全都没加过，不影响推荐 */ }

  const feeds = hit.mapping.feeds.map(function (f) {
    return {
      name: f.name,
      url: f.url,
      itemCount: f.itemCount,
      // 契约 3.2：把「近 14 天 N 条」一起给前端，否则界面只能显示源内总数（会骗人）
      recentCount: f.recentCount,
      recentKnown: f.recentKnown === true,
      verified: f.verified === true,
      alreadyAdded: ownedUrls.has(f.url.toLowerCase()),
      note: f.note,
    };
  });

  // 来源标注（C3）：命中来自弱别名时，这批源只是「泛领域兜底」，不是专属源。
  // 前端必须据此显示提示并默认不勾选——留空是明确告知，兜底是含糊承诺。
  // 注意 hit.viaWeak 在「完全没匹配到」时可能是 undefined，统一收敛成布尔值，
  // 避免前端拿到 undefined 后 `=== true` 判断为 false 却又不等于 false 的模糊状态。
  const viaWeak = hit.viaWeak === true && !!hit.mapping;

  // P1-2：文案不能硬编码「泛技术源」。
  // fallback=true 对所有弱别名命中都成立，但兜底到的可能是地球科学、健康医学、财会——
  // 对「环保工程」说「以下是泛技术源」是说谎。按 matched 领域取名字。
  const fallbackLabel = hit.mapping
    ? (DOMAIN_LABELS[hit.mapping.domain] || hit.mapping.domain)
    : '';

  return {
    domain: str(d.id, 40),
    matched: hit.matched,
    matchedBy: hit.matchedBy,
    viaWeak: viaWeak,
    fallback: viaWeak,
    feeds: feeds,
    message: feeds.length
      ? (viaWeak
        ? '这类领域暂无专属资讯源，以下是' + fallbackLabel + '方向的通用源，可自行决定是否订阅。'
        : '')
      : NO_MATCH_MESSAGE,
    // 前端显示「以下是 X 方向的通用源」时用，避免前端再维护一份领域名映射
    fallbackLabel: viaWeak ? fallbackLabel : '',
    verifiedAt: cfg.verifiedAt || '',
  };
}

/* ------------------------------------------------------------------ */
/* 批量应用（用户勾选后订阅）                                          */
/* ------------------------------------------------------------------ */

/** 全部配置里出现过的推荐 URL → { name, url, domain }（用于 apply 时补名称） */
function recommendedIndex(cfg) {
  const map = new Map();
  for (const m of cfg.mappings) {
    for (const f of m.feeds) {
      if (!map.has(f.url)) map.set(f.url, { name: f.name, url: f.url, domain: m.domain });
    }
  }
  return map;
}

/**
 * 把用户勾选的推荐源批量加进 config/feeds.json，并归属到该领域。
 *
 * 语义（与 keywords/batch 保持一致）：
 *   - 已存在的 URL → skipped，不算错误（用户重复点、或两个领域共享同一个源，都是正常情况）
 *   - 部分失败不影响其他：每条独立 try/catch，能加的都加上，不回滚
 *   - 新加的源 domain = 该领域 id，builtin: false
 *
 * @returns {{ domain, added, skipped, failed, feeds, addedItems, skippedItems, failedItems, message }}
 */
export function applySuggestedFeeds(domainId, urls) {
  const key = str(domainId, 40);
  const dom = getDomain(key);
  if (!dom) {
    const err = new Error('领域不存在：' + key);
    err.code = 'DOMAIN_NOT_FOUND';
    throw err;
  }

  const list = Array.isArray(urls) ? urls : [];
  const cfg = loadDomainFeeds();
  const index = recommendedIndex(cfg);

  const addedItems = [];
  const sharedItems = [];
  const skippedItems = [];
  const failedItems = [];

  // 上限 20：与「单次批量添加」的量级一致，也防止误传超大批量
  for (const raw of list.slice(0, 20)) {
    const url = normalizeFeedUrl(raw);
    if (!url) {
      failedItems.push({ url: str(raw, 2000), reason: '地址不合法（需要 http 或 https 网址）' });
      continue;
    }
    // 只接受配置里真实存在的推荐源：apply 的语义是「订阅推荐」，
    // 不是「绕过推荐校验随便加一个源」——后者请走 POST /api/feeds。
    const known = index.get(url);
    if (!known) {
      failedItems.push({ url: url, reason: '不在推荐源列表里，请用「添加资讯源」手动添加' });
      continue;
    }
    try {
      const feed = addFeed({
        name: known.name,
        url: url,
        domain: dom.id,
        builtin: false,
      });
      // addFeed 在「URL 已存在但归属别的领域」时会返回带 sharedWith 的对象，
      // 表示这个源被追加了本领域归属（多领域共享），不是新建
      if (Array.isArray(feed.sharedWith)) sharedItems.push({ url: url, name: feed.name, feed: feed });
      else addedItems.push(feed);
    } catch (e) {
      // 「本领域已经添加过」是可预期的正常情况，归到 skipped；其它才是 failed。
      // 关键区分（C2）：skipped 只表示「本领域已经有它了」，绝不表示
      // 「被别的领域占了所以加不上」——后者现在会走 shared 分支，不会被静默丢弃。
      if (/已经添加过|已被另一个源占用/.test(e.message)) skippedItems.push({ url: url, name: known.name });
      else failedItems.push({ url: url, reason: e.message });
    }
  }

  const parts = [];
  if (addedItems.length) parts.push('已订阅 ' + addedItems.length + ' 个源');
  if (sharedItems.length) parts.push(sharedItems.length + ' 个源同时对口多个领域，已追加本领域归属');
  if (skippedItems.length) parts.push(skippedItems.length + ' 个本领域之前已经订阅');
  if (failedItems.length) parts.push(failedItems.length + ' 个没能加上');
  const message = parts.length ? parts.join('，') + '。下次采集就会生效。' : '没有选中任何源。';

  return {
    domain: dom.id,
    added: addedItems.length + sharedItems.length,
    shared: sharedItems.length,
    skipped: skippedItems.length,
    failed: failedItems.length,
    feeds: addedItems.concat(sharedItems.map(function (x) { return x.feed; })),
    addedItems: addedItems,
    sharedItems: sharedItems,
    skippedItems: skippedItems,
    failedItems: failedItems,
    message: message,
  };
}

/* ------------------------------------------------------------------ */
/* 维护：重新验证配置里的源（防腐烂）                                  */
/* ------------------------------------------------------------------ */

/**
 * 重新验证 domain-feeds.json 里所有源的可用性。
 *
 * 用途：这些 URL 是「写死在配置里」的承诺，站点改版 / 下线后配置会腐烂。
 * 用户（或维护者）可以随时点一下，看到哪些还活着、哪些死了。
 *
 * @param {object} opts { update:boolean 是否把验证结果写回配置, timeoutMs, max }
 * @returns {{ checkedAt, total, alive, dead, results:[{domain,name,url,ok,itemCount,reason}], updated }}
 */
export async function verifyDomainFeeds(opts) {
  const o = opts || {};
  const cfg = loadDomainFeeds();
  const timeout = Math.min(Math.max(Number(o.timeoutMs) || VERIFY_TIMEOUT_MS, 2000), VERIFY_TIMEOUT_MS);
  const max = Math.min(Math.max(Number(o.max) || MAX_VERIFY, 1), MAX_VERIFY);

  // 同一 URL 在多个映射里出现（如 ScienceDaily 地球科学同时服务 earth/water/gis）时只抓一次
  const unique = [];
  const seen = new Set();
  for (const m of cfg.mappings) {
    for (const f of m.feeds) {
      if (seen.has(f.url)) continue;
      seen.add(f.url);
      unique.push({ domain: m.domain, feed: f });
    }
    if (unique.length >= max) break;
  }

  const results = [];
  for (const u of unique.slice(0, max)) {
    const started = Date.now();
    try {
      const xml = await fetchText(u.feed.url, { timeout: timeout, retries: 0 });
      const items = parseFeed(xml, { name: u.feed.name });
      const ms = Date.now() - started;
      if (!items.length) {
        results.push({
          domain: u.domain, name: u.feed.name, url: u.feed.url,
          ok: false, itemCount: 0, recentCount: 0, ms: ms,
          reason: '能打开，但没有解析出任何条目',
        });
      } else {
        // 契约 3.2：同时算「源内总数」和「采集窗口内条数」。
        // 窗口口径来自 feeds.js 的 isWithinFeedWindow（唯一来源），
        // 不在这里另写一个 14*86400000——两份口径迟早漂移，数字又开始骗人。
        let recentCount = 0;
        for (const it of items) {
          if (isWithinFeedWindow(it)) recentCount++;
        }
        results.push({
          domain: u.domain, name: u.feed.name, url: u.feed.url,
          ok: true, itemCount: items.length, recentCount: recentCount, ms: ms, reason: '',
        });
      }
    } catch (e) {
      results.push({
        domain: u.domain, name: u.feed.name, url: u.feed.url,
        ok: false, itemCount: 0, recentCount: 0, ms: Date.now() - started,
        reason: (e && e.message) || '抓取失败',
      });
    }
  }

  const alive = results.filter(function (r) { return r.ok; }).length;
  const dead = results.length - alive;

  // 写回策略（C5 修正）。
  //
  // 原来的写法是「成功失败都写回」：抓失败就把该源位打成 verified:false / itemCount:0。
  // 后果是一次网络抖动（GIS Lounge 15s 超时）就**永久污染配置**：
  // 这个源从此在推荐里显示「未验证」，用户永远不知道它其实是好的。
  // 更糟的是 verifiedAt 因为 dead>0 不更新，留下「日期是旧的、源标记是死的」混合状态。
  //
  // 现在：
  //   成功 → 刷新 verified / itemCount / lastCheck（真数据，可以覆盖）
  //   失败 → **保留原 verified / itemCount**，只写 lastCheck 记录「这次没抓到」
  //          —— 一次抖动不该抹掉上次的真实结果
  // 想强制标记为死源，显式传 { markDead: true }。
  let updated = 0;
  let keptOnFailure = 0;
  if (o.update !== false && results.length) {
    try {
      const byUrl = new Map(results.map(function (r) { return [r.url, r]; }));
      const today = new Date().toISOString().slice(0, 10);
      const markDead = o.markDead === true;
      const next = {
        ...cfg,
        mappings: cfg.mappings.map(function (m) {
          return {
            ...m,
            feeds: m.feeds.map(function (f) {
              const r = byUrl.get(f.url);
              if (!r) return f;
              if (r.ok) {
                updated++;
                return { ...f, verified: true, itemCount: r.itemCount, recentCount: r.recentCount, lastCheck: today };
              }
              if (markDead) {
                updated++;
                return { ...f, verified: false, itemCount: 0, recentCount: 0, lastCheck: today };
              }
              // 失败但没要求标记死源：保留原值，只记一笔「这次检查没通过」
              keptOnFailure++;
              return { ...f, lastCheck: today, lastError: str(r.reason, 200) };
            }),
          };
        }),
      };
      // 只有全部成功时才更新「最后验证日期」——否则这个日期会骗人
      if (dead === 0) next.verifiedAt = today;
      saveDomainFeeds(next);
    } catch (e) {
      log('  推荐源验证结果写回失败（不影响本次结果）：' + e.message);
      updated = 0;
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    total: results.length,
    alive: alive,
    dead: dead,
    results: results,
    updated: updated,
    // 有多少源位因为「本次没抓到」而保留了原值（不是被删掉，只是没更新）
    keptOnFailure: keptOnFailure,
    verifiedAt: (o.update !== false && dead === 0) ? new Date().toISOString().slice(0, 10) : (cfg.verifiedAt || ''),
  };
}

/** 配置概览（给设置页显示「覆盖了多少个领域、多少个源」） */
export function domainFeedsSummary() {
  const cfg = loadDomainFeeds();
  const urls = new Set();
  let feedCount = 0;
  for (const m of cfg.mappings) {
    for (const f of m.feeds) {
      feedCount++;
      urls.add(f.url);
    }
  }
  return {
    version: cfg.version,
    verifiedAt: cfg.verifiedAt || '',
    domains: cfg.mappings.length,
    feeds: feedCount,
    uniqueUrls: urls.size,
    domainIds: cfg.mappings.map(function (m) { return m.domain; }),
  };
}

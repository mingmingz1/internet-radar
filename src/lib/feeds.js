// RSS 与 Hacker News 采集
//
// RSS 源不再读 config/sources.json 的硬编码数组，而是走 sources.js 管理的
// config/feeds.json（用户可增删改）。健康度在采集后回写，界面上能看到
// 「这个源上次抓到几条 / 连续失败几次 / 失败原因是什么」。
import { parseFeed } from './rss.js';
import { fetchJSON, fetchText, log, pool } from './util.js';
import {
  FEED_FETCH_TIMEOUT_MS, loadFeedsDetailed, recordFeedHealth,
} from './sources.js';

/**
 * 采集窗口：只收最近 N 天的条目（Round 6）。
 *
 * 这个常量是「近期条数（recentCount）」口径的**唯一来源**。
 * 背景：`config/domain-feeds.json` 里的 `itemCount` 是「源内总共有多少条」，
 * 但采集有 14 天窗口，实际能进来的远少于这个数——ScienceDaily 地球科学
 * 源内有 60 条，14 天内只有 10 条。用户看到「60 条」会以为订了就能收到 60 条。
 *
 * 所以：窗口只在这里定义一次，domain-feeds.js 的 recentCount、
 * sources.js 的健康度回写都必须调用下面的 `isWithinFeedWindow`，
 * 绝不允许各写一份 `14 * 86400000`——两份口径迟早会漂移，
 * 界面上的数字就又开始骗人了。
 */
export const FEED_WINDOW_DAYS = 14;
export const FEED_WINDOW_MS = FEED_WINDOW_DAYS * 86400000;

/** 窗口起点（毫秒时间戳）。now 可注入，便于测试固定时钟 */
export function feedWindowCutoff(now) {
  const t = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return t - FEED_WINDOW_MS;
}

/**
 * 一条 feed 条目是否落在采集窗口内。
 *
 * **没有日期字段（或日期解析不了）的条目计入窗口**——这是刻意的乐观策略：
 *   · 采集侧原来就是 `!it.publishedAt || ...`（无日期保留），行为一致；
 *   · 如果反过来「无日期 = 不算近期」，那么所有不写 pubDate 的源
 *     （不少中文 RSS 就是这样）在界面上会显示「近 14 天 0 条」，
 *     用户以为订了收不到，实际每天都能收到——那才是真的骗人。
 *   无法判断时宁可乐观，注释与测试都锁定这条策略。
 */
export function isWithinFeedWindow(item, now) {
  const raw = item && item.publishedAt;
  if (!raw) return true;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return true;
  return t >= feedWindowCutoff(now);
}

/**
 * 采集所有启用的 RSS 源。
 * 返回 { items, errors }（契约第二节的统一接口）。
 *
 * 健康度回写是「附加动作」：它失败绝不影响 items 的返回，
 * 所以整段包在 try/catch 里，且放在 items 已经组装完之后。
 *
 * 三种情况必须分清（曾经混为一谈，导致「禁用」开关失效）：
 *   ① 配置读到了，但用户把源全禁用了 → **尊重**，一个都不抓
 *      （内置源只能禁用不能删除，所以「全禁用」是合法且唯一的关闭手段）
 *   ② 配置读不到 / 损坏 → 从 sources.json 兜底推导
 *   ③ 调用方显式传 config.rss 且配置读不到 → 用调用方给的
 * 判断依据是 loadFeedsDetailed() 的 _source，不是「feeds 数组空不空」。
 */
export async function collectRSS(config, options) {
  const opt = options || {};
  let detail = null;
  try {
    detail = loadFeedsDetailed();
  } catch (e) {
    log('  RSS 源配置读取失败，回退到 sources.json：' + e.message);
    detail = null;
  }

  // 只有「配置确实读不到」时才考虑兜底；配置读到了就以它为准（哪怕全禁用）
  const configMissing = !detail || detail._source !== 'file';
  let feeds = detail ? detail.feeds.filter(function (f) { return f.enabled !== false; }) : [];

  if (!feeds.length && configMissing && Array.isArray(config && config.rss)) {
    feeds = config.rss.map(function (f, i) {
      return {
        id: 'legacy-' + i,
        name: f.name || ('源 ' + (i + 1)),
        url: f.url,
        domain: f.domain || f.module || '',
        limit: f.limit,
        weight: f.weight,
        enabled: true,
      };
    });
  }

  if (!feeds.length) {
    if (detail && detail._source === 'file' && detail.feeds.length) {
      log(`  RSS 已全部禁用（${detail.feeds.length} 个源），本次跳过 RSS 采集`);
    }
    return { items: [], errors: [], feedStats: [] };
  }

  const errors = [];
  const feedStats = [];
  const results = await pool(
    feeds,
    async (feed) => {
      const xml = await fetchText(feed.url, { timeout: FEED_FETCH_TIMEOUT_MS, retries: 1 });
      let items = parseFeed(xml, {
        name: feed.name,
        // parseFeed 用 module 字段，这里把 domain 传进去；
        // 空 domain 时留空，交给 curate 按内容分类
        module: feed.domain || '',
        weight: feed.weight,
      });
      // 只保留最近 14 天，并按发布时间倒序截断，避免历史长库刷屏。
      // 窗口判断统一走 isWithinFeedWindow（口径的唯一定义处，见文件顶部）。
      items = items
        .filter((it) => isWithinFeedWindow(it))
        .sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0))
        .slice(0, feed.limit || 25);

      /**
       * 多领域归属（E2 修复）。
       *
       * 一个源可以同时对口多个领域（ScienceDaily 地球科学被 earth / water / gis 共享）。
       * 原来这里只把 feed.domain（主归属）写进 item.module，随后 curate 按内容分类，
       * 两个同族领域从同一词根 seed、classify 词表完全相同，打平时按 order 决胜——
       * 先建的领域赢，**后订阅的领域一条都收不到**。
       * 配置层（feedCount、alreadyAdded）全对，但用户打开日报发现一条都没有。
       *
       * 现在把完整归属集合也带给 curate：curate 在分类打平时用它决胜，
       * 保证每个归属领域都能分到条目。module 仍保留主归属，兼容既有逻辑。
       */
      const domains = Array.isArray(feed.domains) && feed.domains.length
        ? feed.domains.slice()
        : (feed.domain ? [feed.domain] : []);
      if (domains.length) {
        items = items.map((it) => ({ ...it, feedDomains: domains }));
      }
      log(`  RSS ${feed.name} → ${items.length} 条`);
      return items;
    },
    5
  );

  const items = [];
  results.forEach((res, i) => {
    const feed = feeds[i];
    if (!res || res.__error) {
      const msg = res?.__error || 'unknown';
      errors.push(`rss:${feed.name}: ${msg}`);
      log(`  RSS ${feed.name} 失败：${msg}`);
      feedStats.push({ id: feed.id, name: feed.name, ok: false, error: msg, itemCount: 0 });
      return;
    }
    items.push(...res);
    feedStats.push({ id: feed.id, name: feed.name, ok: true, error: '', itemCount: res.length });
  });

  // 健康度回写：失败静默（recordFeedHealth 内部已 try/catch）
  if (opt.recordHealth !== false) recordFeedHealth(feedStats);

  return { items, errors, feedStats };
}

/* ------------------------------------------------------------------ */
/* Hacker News                                                         */
/* ------------------------------------------------------------------ */

const HN_FIREBASE = 'https://hacker-news.firebaseio.com/v0';
// Algolia 的两个端点：/search 按相关度、/search_by_date 按时间。
// 注意：排序是**路径**决定的，不是查询参数——带 sortBy=... 会被直接 400 拒绝
// （Algolia 回 "Unknown parameter: sortBy"）。
const HN_ALGOLIA_SEARCH = 'https://hn.algolia.com/api/v1/search';
const HN_ALGOLIA_BY_DATE = 'https://hn.algolia.com/api/v1/search_by_date';

/** 一条 HN story → 我们的 article 结构（两种模式共用，避免字段漂移） */
function normalizeHN(s, extra) {
  const id = s.objectID || s.id;
  return {
    kind: 'article',
    module: (extra && extra.module) || 'hot',
    title: s.title || s.story_title || '',
    url: s.url || s.story_url || `https://news.ycombinator.com/item?id=${id}`,
    hnUrl: `https://news.ycombinator.com/item?id=${id}`,
    summary: s.text ? String(s.text).slice(0, 400) : '',
    points: s.score || s.points || 0,
    comments: s.descendants || s.num_comments || 0,
    publishedAt: hnTime(s),
    source: 'Hacker News',
    weight: 1.1,
    hnId: String(id || ''),
    ...(extra && extra.fromSearch ? { hnSearchQuery: extra.query || '' } : {}),
  };
}

/** HN 的时间字段有两种形态：Firebase 是秒级 unix，Algolia 是 ISO 或 created_at_i */
function hnTime(s) {
  if (s.created_at) {
    const t = Date.parse(s.created_at);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  if (s.created_at_i) return new Date(Number(s.created_at_i) * 1000).toISOString();
  if (s.time) return new Date(Number(s.time) * 1000).toISOString();
  return null;
}

/** 热榜模式（原行为，逐字节保持向后兼容） */
async function collectHNTop(hn) {
  const errors = [];
  const ids = await fetchJSON(`${HN_FIREBASE}/topstories.json`, { timeout: 15000 });
  // 保持原行为：固定取前 80 个 id（hn.limit 只决定最终入选条数，不改变抓取范围）
  const slice = ids.slice(0, 80);
  const details = await pool(
    slice,
    async (id) => {
      const s = await fetchJSON(`${HN_FIREBASE}/item/${id}.json`, { timeout: 12000, retries: 1 });
      if (!s || s.type !== 'story' || s.dead || s.deleted) return null;
      if ((s.score || 0) < (hn.minPoints ?? 40)) return null;
      return normalizeHN(s);
    },
    8
  );
  const items = details.filter((x) => x && !x.__error);
  log(`  Hacker News（热榜）→ ${items.length} 条`);
  return { items, errors };
}

/**
 * 搜索模式：用领域关键词搜 HN。
 *
 * 为什么需要它：热榜只有「全网都在讨论的 30 条」，垂直领域（岩土、水利、
 * 医学影像）的东西永远不会上榜，用户建了领域也看不到 HN 的内容。
 * Algolia 免费、无需 Key、无限流问题（每分钟 10000 次），可以放心按词搜。
 *
 * 支持的过滤：
 *   - 关键词（query）
 *   - 时间范围（windowDays → numericFilters=created_at_i>...）
 *   - 按 points 排序（sortBy=search 时 points 是真实值；search_by_date 按时间）
 */
async function collectHNSearch(hn) {
  const errors = [];
  const queries = Array.isArray(hn.searchQueries) ? hn.searchQueries.filter(Boolean) : [];
  if (!queries.length) {
    log('  Hacker News（搜索）跳过：没有配置搜索词');
    return { items: [], errors };
  }
  const perQuery = Math.min(50, Math.max(1, Number(hn.searchPerQuery) || 12));
  const minPoints = Number(hn.searchMinPoints ?? 3);
  const windowDays = Number(hn.searchWindowDays ?? 30);
  const since = Math.floor((Date.now() - windowDays * 86400000) / 1000);
  // 按时间排序走 /search_by_date；默认走 /search（相关度），
  // 两种模式最后都统一按 points 重排（契约要求「按 points 排序」）。
  const endpoint = hn.searchSort === 'date' ? HN_ALGOLIA_BY_DATE : HN_ALGOLIA_SEARCH;

  const seen = new Set();
  const out = [];

  const results = await pool(
    queries,
    async (rawQ) => {
      const q = typeof rawQ === 'string' ? { q: rawQ } : rawQ;
      const kw = String(q.q || '').trim();
      if (!kw) return [];
      const params = [
        'query=' + encodeURIComponent(kw),
        'tags=story',
        'hitsPerPage=' + perQuery,
        'numericFilters=' + encodeURIComponent(`created_at_i>${since},points>=${minPoints}`),
      ];
      const url = `${endpoint}?${params.join('&')}`;
      const json = await fetchJSON(url, { timeout: 15000, retries: 1 });
      const hits = (json && json.hits) || [];
      const list = [];
      for (const h of hits) {
        if (!h || !h.title) continue;
        if (h._tags && h._tags.indexOf('comment') !== -1) continue;
        const norm = normalizeHN(h, {
          module: q.domain || q.module || '',
          fromSearch: true,
          query: kw,
        });
        list.push(norm);
      }
      return list;
    },
    3
  );

  results.forEach((res, i) => {
    const q = queries[i];
    const kw = typeof q === 'string' ? q : String((q && q.q) || '');
    if (!res || res.__error) {
      errors.push(`hn-search:${kw}: ${res?.__error || 'unknown'}`);
      log(`  HN 搜索 «${kw}» 失败：${res?.__error || 'unknown'}`);
      return;
    }
    let added = 0;
    for (const it of res) {
      const key = it.hnId || it.url;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
      added++;
    }
    log(`  HN 搜索 «${kw}» → ${added} 条`);
  });

  // 按 points 排序（契约要求「按 points 排序」），同分看评论数
  out.sort(function (a, b) {
    if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
    return (b.comments || 0) - (a.comments || 0);
  });
  const limited = hn.searchLimit ? out.slice(0, Number(hn.searchLimit)) : out;
  log(`  Hacker News（搜索）合计 → ${limited.length} 条`);
  return { items: limited, errors };
}

/**
 * 从 domains 派生 HN 搜索词（契约：「searchQueries 可从 domains 派生」）。
 *
 * 规则（都是踩过坑之后定下来的）：
 *   - 只取 classify.strong 里的**英文**词：中文词搜 HN 命中率接近零（HN 标题几乎全英文）；
 *     领域展示名（en 字段）也不能用——「AI Frontier」「Dev Tools」这种是界面标签，
 *     拿去搜 HN 一条都搜不到
 *   - 按领域**轮转**取词，而不是「先取满第一个领域」：ai 领域的英文词最多，
 *     不轮转的话 6 个位置全被它占掉，其它领域一条都搜不到
 *   - 每个领域内部按词长降序：长词更具体（「slope stability」优于「slope」）
 *   - 过滤掉过于宽泛的泛技术词：用它们搜 HN 会捞回一堆无关热帖
 */
const HN_GENERIC_WORDS = new Set([
  'ai', 'agent', 'model', 'tool', 'tools', 'cli', 'ide', 'jvm', 'java', 'go', 'c',
  'office', 'word', 'pdf', 'slide', 'presentation', 'template', 'markdown', 'deck',
  'editor', 'terminal', 'shell', 'debug', 'git', 'github', 'gitlab', 'backend',
  'runtime', 'database', 'protocol', 'architecture', 'efficiency', 'automation',
  'workflow', 'screenshot', 'spreadsheet', 'document', 'notes', 'email', 'calendar',
  'code review', 'linter', 'formatter', 'distributed', 'compiler', 'devops',
]);

/** 一个词能不能拿去搜 HN（英文、够短、够长、不是泛词） */
function isUsableHNWord(w) {
  const s = String(w || '').trim().toLowerCase();
  if (!s) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return false;          // 中文搜不到
  if (s.split(/\s+/).length > 2) return false;           // 太长的短语命中率低
  if (s.length < 3) return false;                        // 单/双字母没有意义
  if (HN_GENERIC_WORDS.has(s)) return false;             // 泛词会捞回无关热帖
  return true;
}

export function deriveHNQueries(domainsCfg, limit) {
  const cfg = domainsCfg && Array.isArray(domainsCfg.domains) ? domainsCfg : null;
  if (!cfg) return [];

  // 每个启用领域先各分一个词（保底），剩余额度再按轮转补第二个、第三个。
  // 关键：max 不能小于「启用领域数」，否则后面的领域永远轮不到——
  // 用户自建领域默认排在最后，会被永久饿死（C2）。
  const buckets = [];
  for (const d of cfg.domains) {
    if (d.enabled === false) continue;
    const words = []
      .concat(d.classify && d.classify.strong ? d.classify.strong : [])
      .filter(isUsableHNWord)
      .sort(function (a, b) { return String(b).length - String(a).length; });
    const own = [];
    for (const w of words) {
      const key = String(w).trim();
      if (own.some(function (x) { return x.toLowerCase() === key.toLowerCase(); })) continue;
      own.push(key);
      if (own.length >= 3) break;
    }
    if (own.length) buckets.push({ domain: d.id, words: own });
  }

  const requested = Number(limit);
  // 至少覆盖「有可用词的领域数」；用户显式要更多时才给更多
  const max = Math.min(24, Math.max(buckets.length, Number.isFinite(requested) && requested > 0 ? requested : 0, 1));

  // 轮转取词：每轮每个领域出一个，直到凑满 max
  const out = [];
  const seen = new Set();
  let round = 0;
  let progressed = true;
  while (out.length < max && progressed) {
    progressed = false;
    for (const b of buckets) {
      if (out.length >= max) break;
      const w = b.words[round];
      if (!w) continue;
      progressed = true;
      const key = w.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ q: w, domain: b.domain });
    }
    round++;
    if (round > 20) break;
  }
  return out;
}

/**
 * 一次采集实际要用几个搜索词。
 *
 * 默认值不能小于「启用且有可用词的领域数」——否则保底逻辑被这个数字重新压死。
 * 配置里写了 searchQueryCount 时取「配置值」和「领域数」的较大者：
 * 用户写 6 但启用了 8 个领域，就按 8 跑，并在日志里说明为什么放大了。
 */
export function resolveHNQueryCount(domainsCfg, configured) {
  const cfg = domainsCfg && Array.isArray(domainsCfg.domains) ? domainsCfg : null;
  const enabledDomains = cfg
    ? cfg.domains.filter(function (d) {
      return d.enabled !== false
        && Array.isArray(d.classify && d.classify.strong)
        && d.classify.strong.some(isUsableHNWord);
    }).length
    : 0;
  const asked = Number(configured);
  const base = Number.isFinite(asked) && asked > 0 ? Math.round(asked) : 6;
  return Math.min(24, Math.max(base, enabledDomains));
}

/**
 * HN 采集：支持两种模式
 *   mode: "top"    —— 现有热榜行为（保持向后兼容）
 *   mode: "search" —— 用领域关键词搜（契约 P0）
 *   mode: "both"   —— 两者都跑（默认值取自配置；不配就是 top，行为不变）
 */
export async function collectHN(config, options) {
  const opt = options || {};
  const hn = config && config.hn;
  // 老配置里没有 hn 节点时保持原行为（不采集），避免凭空发起网络请求；
  // 有节点但没写 enabled 时按「启用」处理（新增配置项有默认值，旧配置不用迁移）
  if (!hn || hn.enabled === false) return { items: [], errors: [] };
  const mode = String(opt.mode || hn.mode || 'top').toLowerCase();
  const errors = [];
  const items = [];

  try {
    if (mode === 'top' || mode === 'both') {
      const r = await collectHNTop(hn);
      items.push(...r.items);
      errors.push(...r.errors);
    }
  } catch (err) {
    errors.push(`hn: ${err.message}`);
  }

  if (mode === 'search' || mode === 'both') {
    try {
      const r = await collectHNSearch(hn);
      // 去重：热榜已经拿到的条目不再重复加入
      const have = new Set(items.map(function (x) { return x.hnId || x.url; }));
      for (const it of r.items) {
        const key = it.hnId || it.url;
        if (have.has(key)) continue;
        have.add(key);
        items.push(it);
      }
      errors.push(...r.errors);
    } catch (err) {
      errors.push(`hn-search: ${err.message}`);
    }
  }

  return { items, errors };
}

/**
 * 从 domains 生成 HN 搜索词并写回 sources.json 的 hn.searchQueries。
 * 供「设置页一键从领域派生」和首次迁移使用；显式配置过的词不覆盖。
 */
export function buildHNQueriesFromDomains(domainsCfg, limit) {
  return deriveHNQueries(domainsCfg, limit);
}

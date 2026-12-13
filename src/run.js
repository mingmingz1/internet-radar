// 单日主流程：采集 → 整理 → 中文化 → 存档 → 渲染
import path from 'node:path';
import fs from 'node:fs';
import {
  CONFIG_DIR,
  DATA_DIR,
  ROOT,
  ensureDir,
  log,
  readJSON,
  today,
  writeJSON,
} from './lib/util.js';
import { collectGitHub } from './lib/github.js';
import { collectHN, collectRSS, deriveHNQueries, resolveHNQueryCount } from './lib/feeds.js';
import { fetchSelected } from './lib/aihot.js';
import { buildEdition } from './lib/curate.js';
import { deriveModulesConfig, deriveGithubQueries, loadDomains } from './lib/domains.js';
import { generateDigestForDate } from './lib/digest.js';
import { loadFeeds } from './lib/sources.js';
import { recordKeywordRun } from './lib/keyword-stats.js';
import { enrichChinese, flushTranslateCache, isWeakSummary } from './lib/translate.js';
import { renderSite } from './render.js';
import {
  isAiReady, loadAiConfig, resolveCollectMode, shouldUseLocalAi, detectChannel,
  suggestKeywords, summarizeItems
} from './lib/ai.js';

const HISTORY_DIR = path.join(DATA_DIR, 'history');
const LATEST_FILE = path.join(DATA_DIR, 'latest.json');
// 采集互斥锁放在 lib/lock.js，界面服务与 MCP 共用同一套判断逻辑
import { acquireCollectLock, releaseCollectLock } from './lib/lock.js';

async function main() {
  const started = Date.now();
  const date = today();
  const lock = acquireCollectLock();
  if (!lock.ok) {
    log(`跳过本次采集：${lock.message}`);
    process.exitCode = 3;
    return;
  }
  try {
    await runOnce(started, date);
  } finally {
    releaseCollectLock();
  }
}

async function runOnce(started, date) {
  const config = readJSON(path.join(CONFIG_DIR, 'sources.json'), {});
  // 领域配置：domains.json 是唯一事实来源，modules.json 由它派生（旧代码仍在读）
  // 读不到 / 损坏时 loadDomains 会退回内置 8 个领域，绝不抛异常
  const modulesConfig = deriveModulesConfig();
  const limits = config.limits || {};

  ensureDir(HISTORY_DIR);
  log(`开始更新 ${date} 的雷达数据`);

  const errors = [];
  // 用户/模型追加的关键词（来自 config/keywords.json，可在界面里编辑）
  const kwCfg = readJSON(path.join(CONFIG_DIR, 'keywords.json'), { custom: [], enabled: true });
  const extraQueries = (kwCfg.enabled && Array.isArray(kwCfg.custom) ? kwCfg.custom : [])
    .filter(function (k) { return k && String(k.q || k).trim(); })
    .map(function (k) { return typeof k === 'string' ? { q: k } : k; });
  // 一次性关键词：由界面/MCP 触发采集时通过环境变量带进来，不落盘
  if (process.env.RADAR_EXTRA_QUERIES) {
    try {
      const oneShot = JSON.parse(process.env.RADAR_EXTRA_QUERIES);
      if (Array.isArray(oneShot)) {
        extraQueries.push.apply(extraQueries, oneShot.filter(function (q) {
          return q && String(q.q || q).trim();
        }).slice(0, 10));
        log(`  接收临时关键词 ${oneShot.length} 组`);
      }
    } catch (e) {
      log(`  临时关键词解析失败，已忽略：${e.message}`);
    }
  }
  if (extraQueries.length) log(`  追加自定义关键词 ${extraQueries.length} 组`);

  // 采集关键词：domains.json 各领域的 keywords 是唯一事实来源。
  // 派生不出任何查询（用户把领域全禁用了）时，保留 sources.json 的 github.queries 兜底，
  // 保证「零配置也能采到东西」。
  try {
    const domainQueries = deriveGithubQueries();
    if (domainQueries.length) {
      config.github = config.github || {};
      config.github.queries = domainQueries;
      log(`  采集关键词来自 domains.json：${domainQueries.length} 组（${modulesConfig.order.length} 个领域）`);
    } else {
      log('  领域未配置关键词，沿用 sources.json 的内置查询');
    }
  } catch (e) {
    log(`  领域关键词派生失败（沿用 sources.json）：${e.message}`);
  }

  // AI 关键词策划（可选）：读历史标题避免撞车，让模型现场想几个新角度。
  // 没配 Key / 调用失败 → 安静跳过，继续用内置 18 组查询，绝不影响采集。
  // RADAR_NO_AI=1 时跳过所有本机 AI 调用（不消耗 config/ai.json 里的 Key）。
  // 场景：让 Agent 自己出关键词（radar_collect 的 keywords 参数），本机不再重复花 token。
  // 是否禁用本机 AI，三个来源任一为真即禁用：
  //   ① RADAR_NO_AI=1（MCP 的 noAi 参数会设它）
  //   ② ai.json 的 mode=agent（MCP 常态）
  //   ③ 配置里没启用 / 没 Key
  const channel = detectChannel();
  const aiCfg = loadAiConfig();
  const collectMode = resolveCollectMode(channel);
  const useLocalAi = shouldUseLocalAi(aiCfg, channel);
  // 用户可在「AI 智能采集」时额外输入一段 prompt，用来指定搜索方向
  const userPrompt = String(process.env.RADAR_USER_PROMPT || '').trim().slice(0, 500);
  const channelName = channel === 'mcp' ? 'MCP 渠道（Agent 调用）' : '本地渠道（网页/命令行）';
  const modeName = collectMode === 'mcp' ? 'AI 智能（由调用方模型负责）'
    : collectMode === 'ai' ? 'AI 智能（本机 Key）' : '本地化（零 AI 成本）';

  if (!useLocalAi) {
    if (collectMode === 'mcp') {
      log('  采集方式：' + modeName + ' | 本机不调用 AI，关键词/质检/摘要交给调用方');
    } else if (collectMode === 'local') {
      log('  采集方式：' + modeName + ' | 只用内置查询 + 机翻');
    } else {
      log('  采集方式：' + modeName + ' | 但本机 AI 未就绪：' + (aiCfg.enabled ? '缺 Key' : '未启用'));
    }
  } else {
    log('  采集方式：' + modeName + ' | 模型 ' + aiCfg.model);
  }
  if (userPrompt) log('  用户指定方向：' + userPrompt.slice(0, 80));
  if (useLocalAi && aiCfg.features.keywords) {
    try {
      const recentTitles = [];
      const prevFiles = fs.readdirSync(HISTORY_DIR).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().slice(0, 3);
      for (const f of prevFiles) {
        const ed = readJSON(path.join(HISTORY_DIR, f), null);
        for (const it of (ed && ed.items) || []) recentTitles.push(it.titleZh || it.title);
      }
      const mods = (modulesConfig.order || []).map((k) => ({ key: k, name: (modulesConfig.modules[k] && modulesConfig.modules[k].name) || k }));
      log(`  AI 正在策划关键词（模型 ${aiCfg.model}）…`);
      const sug = await suggestKeywords({
        modules: mods,
        recentTitles: recentTitles.slice(0, 30),
        days: 30,
        minStars: 200,
        max: aiCfg.maxKeywordQueries,
        userPrompt: userPrompt
      });
      if (sug.queries && sug.queries.length) {
        extraQueries.unshift.apply(extraQueries,
          sug.queries.map((q) => ({ q: q.q, module: q.module, perPage: 20, fromAI: true })));
        log(`  AI 追加关键词 ${sug.queries.length} 组：${sug.queries.map((q) => q.keyword || q.q).join(' / ')}`);
      } else if (sug.skipped) {
        log(`  AI 关键词跳过：${sug.skipped}`);
      }
    } catch (e) {
      log(`  AI 关键词失败（已回退到内置查询）：${e.message}`);
    }
  }
  // AIHOT 公开 API：补充高质量中文资讯（可选，失败不阻塞）
  const srcCfg = config.aihot || {};
  const aihotP = srcCfg.enabled === false
    ? Promise.resolve({ items: [], errors: [] })
    : fetchSelected({ limit: srcCfg.limit || 20, window: srcCfg.window || '24h' })
        .catch(function (e) { return { items: [], errors: ['aihot: ' + e.message] }; });

  // HN 搜索词（契约 P0）：配置里显式写了 searchQueries 就用它；
  // 没写时从 domains.json 的英文分类词派生——用户建了新领域，HN 也能按新领域搜。
  // 派生结果是「本次采集生效」，不写回配置文件（用户显式配过的不该被覆盖）。
  //
  // 词数不能小于「启用领域数」：否则保底逻辑被这个数字重新压死，
  // 排在最后面的用户自建领域永远轮不到（C2）。resolveHNQueryCount 负责这个放大。
  try {
    config.hn = config.hn || {};
    const domains = loadDomains();
    const configured = Array.isArray(config.hn.searchQueries) ? config.hn.searchQueries.filter(Boolean) : [];
    if (!configured.length && config.hn.deriveFromDomains !== false) {
      const count = resolveHNQueryCount(domains, config.hn.searchQueryCount);
      const derived = deriveHNQueries(domains, count);
      if (derived.length) {
        config.hn.searchQueries = derived;
        const asked = Number(config.hn.searchQueryCount) || 6;
        log(`  HN 搜索词从领域派生：${derived.length} 组`
          + (derived.length > asked ? `（配置写的是 ${asked}，已按启用领域数放大到 ${derived.length}）` : '')
          + `：${derived.map(function (q) { return q.q; }).join(' / ')}`);
      }
    } else if (configured.length) {
      log(`  HN 搜索词来自配置：${configured.length} 组`);
    }
  } catch (e) {
    log(`  HN 搜索词派生失败（不影响采集）：${e.message}`);
  }

  // RSS 源：config/feeds.json 是唯一事实来源（用户可在设置页增删改）。
  // 读不到时 sources.js 会自动从 sources.json 的 rss 数组迁移，所以这里不需要额外兜底。
  try {
    const feeds = loadFeeds();
    log(`  资讯源：${feeds.feeds.filter(function (f) { return f.enabled !== false; }).length} 个启用 / 共 ${feeds.feeds.length} 个`);
  } catch (e) {
    log(`  资讯源读取失败（回退 sources.json）：${e.message}`);
  }

  const [gh, rss, hn] = await Promise.all([
    collectGitHub(config, { extraQueries: extraQueries }).catch((e) => ({ items: [], errors: [`github: ${e.message}`] })),
    collectRSS(config).catch((e) => ({ items: [], errors: [`rss: ${e.message}`] })),
    collectHN(config).catch((e) => ({ items: [], errors: [`hn: ${e.message}`] })),
  ]);
  const aihot = await aihotP;
  errors.push(...gh.errors, ...rss.errors, ...hn.errors, ...(aihot.errors || []));
  log(`采集完成：GitHub ${gh.items.length} / RSS ${rss.items.length} / HN ${hn.items.length}`);
  if (errors.length) for (const e of errors) log(`  ! ${e}`);

  // 历史索引（用于去重和「新」标记）
  const history = {};
  for (const f of fs.readdirSync(HISTORY_DIR).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x))) {
    const d = f.replace('.json', '');
    const ed = readJSON(path.join(HISTORY_DIR, f));
    if (ed) history[d] = { date: d, items: ed.items || [] };
  }

  const edition = buildEdition({
    repos: gh.items,
    articles: [...(aihot.items || []), ...rss.items, ...hn.items],
    modulesConfig,
    limits: { perModule: limits.perModule || 14, total: limits.total || 110 },
    existingHistory: history,
  });

  // 关键词效果统计（契约原则 3 的 GET /api/keywords/effectiveness 数据源）：
  // 记录本次每个关键词「跑了 / 抓到多少 / 最终入选多少」，采纳率是衡量词质量的核心指标。
  // 统计失败绝不影响采集，所以整段包在 try/catch 里。
  try {
    const usedQueries = (config.github && config.github.queries) || [];
    const adoptedByModule = {};
    for (const it of edition.items) {
      adoptedByModule[it.module] = (adoptedByModule[it.module] || 0) + 1;
    }
    // 每个关键词抓到多少原始条目：用采集层回传的逐查询明细（真实数字）。
    //
    // 注意 adopted 的语义：必须是「这个查询贡献的仓库里，最终有多少条进了今日版本」，
    // 而不是「这个查询新增了多少条到采集池」。后者恒等于 raw（因为 raw 是去掉重复后
    // 真正入池的数量），算出来的采纳率永远是 100%，毫无意义。
    const perQuery = Array.isArray(gh.queryStats) ? gh.queryStats : null;
    const entries = [];
    if (perQuery && perQuery.length) {
      // 入选条目的 fullName 集合，用于判断某个查询的贡献有没有被采纳
      const adoptedNames = new Set(
        edition.items.filter(function (it) { return it.kind === 'repo' && it.fullName; }).map(function (it) { return it.fullName; })
      );
      for (const s of perQuery) {
        const names = Array.isArray(s.names) ? s.names : [];
        const adopted = names.filter(function (n) { return adoptedNames.has(n); }).length;
        entries.push({
          domain: s.module || '',
          q: s.q,
          // raw 用「去重后真正入池的数量」，才是这个关键词的实际产出规模
          raw: names.length,
          adopted: adopted,
        });
      }
    } else {
      for (const q of usedQueries) {
        entries.push({
          domain: q.module || '',
          q: q.q,
          raw: 1,
          adopted: adoptedByModule[q.module] ? 1 : 0,
        });
      }
    }
    // config/keywords.json 里的自定义关键词（extraQueries）也要统计，
    // 否则「Domain Drive Design」这种一直零命中的词永远进不了效果表，
    // 「标黄告警」机制就没有样本可用。它们的 domain 记为 'custom'。
    // 这些词由采集层以 fromAI 注入，会出现在 perQuery 里，所以只在没有明细时补记。
    if (!perQuery || !perQuery.length) {
      for (const q of extraQueries) {
        const qq = typeof q === 'string' ? q : (q && q.q);
        if (!qq) continue;
        entries.push({ domain: 'custom', q: String(qq), raw: 1, adopted: adoptedByModule.custom ? 1 : 0 });
      }
    }
    if (entries.length) recordKeywordRun(entries);
  } catch (e) {
    log(`  关键词统计写入失败（不影响采集）：${e.message}`);
  }

  // 只对本日入选条目做翻译，控制预算
  // 注意：已有的 summaryZh 若是「标题机翻」这类伪简介，也要重做
  const toTranslate = edition.items.filter((it) => !it.summaryZh || isWeakSummary(it.summaryZh, it));
  log(`入选 ${edition.items.length} 条，准备中文速览（预算 ${limits.translatePerRun || 60} 条，需补 ${toTranslate.length} 条）`);
  await enrichChinese(toTranslate, { budget: limits.translatePerRun || 60, concurrency: 3 });
  flushTranslateCache();

  // AI 速览（可选）：替换掉机翻味的伪简介。机翻先跑完，AI 只做「提质」这一步，
  // 失败就保留机翻/结构化结果，不会出现空白简介。
  const aiSummary = { enabled: false, requested: 0, applied: 0, error: '' };
  if (useLocalAi && aiCfg.features.summarize && toTranslate.length) {
    aiSummary.enabled = true;
    const pick = toTranslate.slice(0, aiCfg.summarizeBudget);
    aiSummary.requested = pick.length;
    try {
      log(`  AI 正在重写 ${pick.length} 条中文速览…`);
      const r = await summarizeItems(pick);
      for (const it of pick) {
        const got = r.map.get(String(it.id));
        if (!got) continue;
        if (got.summaryZh) {
          it.summaryZh = truncate(got.summaryZh, 160);
          it.summaryQuality = 'ai';
          aiSummary.applied++;
        }
        if (got.titleZh && !it.titleZh) it.titleZh = truncate(got.titleZh, 90);
      }
      log(`  AI 速览生效 ${aiSummary.applied}/${pick.length} 条`);
    } catch (e) {
      aiSummary.error = e.message;
      log(`  AI 速览失败（保留机翻结果）：${e.message}`);
    }
  }

  // 补充统计
  const stats = {
    total: edition.items.length,
    repos: edition.items.filter((i) => i.kind === 'repo').length,
    articles: edition.items.filter((i) => i.kind === 'article').length,
    newToday: edition.items.filter((i) => i.isNewToday).length,
    byModule: Object.fromEntries(
      Object.entries(edition.byModule).map(([k, v]) => [k, v.length])
    ),
    sources: [...new Set(edition.items.map((i) => i.source))],
    aiSummarized: aiSummary.applied,
  };

  const record = {
    date,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    stats,
    errors,
    ai: aiSummary,
    modules: modulesConfig.order,
    items: edition.items.map((it) => ({
      ...it,
      // 精简体积
      ownerAvatar: it.ownerAvatar || '',
    })),
  };

  writeJSON(path.join(HISTORY_DIR, `${date}.json`), record);
  writeJSON(LATEST_FILE, { date, generatedAt: record.generatedAt, stats, errors });

  // 每日简报（契约第三节）：采集完成后自动生成当天日报。
  // 硬性约束「失败不能影响采集主流程」——所以整段包在 try/catch 里，
  // 而且是在历史数据已经落盘之后才跑：即使这里挂了，当天的数据也是完整的。
  let digestInfo = null;
  try {
    log('  正在生成今日日报…');
    const dg = await generateDigestForDate(date, { modulesConfig });
    digestInfo = {
      generatedBy: dg.generatedBy,
      sections: dg.sections.length,
      items: dg.sections.reduce(function (s, x) { return s + x.items.length; }, 0),
      note: dg.meta.note,
    };
    log(`  日报完成：${dg.sections.length} 个领域 / ${digestInfo.items} 条，`
      + (dg.generatedBy === 'ai' ? '由 AI 生成' : '由规则生成'));
  } catch (e) {
    log(`  日报生成失败（不影响采集）：${e.message}`);
  }

  // 清理过期历史
  const keepDays = limits.keepDays || 60;
  const cutoff = today(-keepDays);
  for (const f of fs.readdirSync(HISTORY_DIR).filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x))) {
    if (f.replace('.json', '') < cutoff) fs.unlinkSync(path.join(HISTORY_DIR, f));
  }

  await renderSite({ historyDir: HISTORY_DIR, siteDir: path.join(ROOT, 'site'), modulesConfig });

  log(
    `完成：${stats.total} 条（仓库 ${stats.repos} / 文章 ${stats.articles}），用时 ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
  if (digestInfo) log(`日报：${digestInfo.note || digestInfo.generatedBy}`);
  if (errors.length) log(`有 ${errors.length} 个源失败（不影响其它源）`);
}

main().catch((err) => {
  console.error('[radar] 更新失败：', err);
  process.exit(1);
});

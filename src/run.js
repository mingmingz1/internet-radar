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
import { collectHN, collectRSS } from './lib/feeds.js';
import { fetchSelected } from './lib/aihot.js';
import { buildEdition } from './lib/curate.js';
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
  const modulesConfig = readJSON(path.join(CONFIG_DIR, 'modules.json'), { order: [], modules: {} });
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
  if (errors.length) log(`有 ${errors.length} 个源失败（不影响其它源）`);
}

main().catch((err) => {
  console.error('[radar] 更新失败：', err);
  process.exit(1);
});

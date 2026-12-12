#!/usr/bin/env node
// Radar MCP：把「互联网雷达」暴露给 Harness / Agent / 任意 MCP 客户端
// 本服务只做检索与安装，不做 AI 推理——推理交给客户端自己的模型。
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  listEditions, listModules, searchItems, searchAll,
  getItem, installTool, planTool, installedTools, editionStatus
} from './lib/hub.js';
import { buildQuery, discoverByKeywords, keywordContext } from './lib/discover.js';
import { ROOT } from './lib/util.js';
import { collectingNow, tryAcquirePending, finishPending } from './lib/lock.js';
import { loadAiConfig, publicAiConfig, isAiReady } from './lib/ai.js';
import { loadConfig } from './lib/installer.js';
import { searchMedia, downloadMedia, listLibrary as listMediaLib, removeMedia, openMedia, mediaRoot, resolveDownload } from './lib/media.js';
import { reviewMedia, describeMedia } from './lib/media-ai.js';
import {
  listFavorites, addFavorite, removeFavorite,
  listSearches, clearSearches, topSearches,
  listWatches, addWatch, removeWatch, matchWatches
} from './lib/user.js';

const VERSION = '2.2.0';

/**
 * 触发一次采集。**异步语义**：立刻返回，不等待子进程结束。
 * 原因：MCP 是 stdio 的请求-响应模型，一次采集 30-120 秒，同步等待会
 * 让客户端以为工具卡死；而采集本身是文件产物驱动，调用方可稍后用
 * radar_freshness / radar_search 验证结果。
 */
async function startCollect(args) {
  const a = args || {};
  const running = collectingNow();
  if (running) {
    return {
      started: false,
      alreadyRunning: true,
      message: '已经有一个采集任务在运行（已进行 ' + running.runningSeconds + ' 秒），无需重复触发。稍后用 radar_freshness 查看进度。',
      collecting: running
    };
  }
  const keywords = Array.isArray(a.keywords)
    ? a.keywords.map(function (k) { return String(k || '').trim(); }).filter(Boolean).slice(0, 6)
    : [];
  // 先占位再 spawn：并发调两次 radar_collect 时只有一次能成功
  const slot = tryAcquirePending();
  if (!slot.ok) {
    const h = slot.holder;
    return {
      started: false,
      alreadyRunning: true,
      message: h && h.pid
        ? '已经有一个采集任务在运行（已进行 ' + h.runningSeconds + ' 秒），无需重复触发。'
        : '上一个采集任务正在启动，请稍候再试。',
      collecting: h
    };
  }
  let child;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'src', 'run.js')], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: Object.assign({}, process.env, {
        FORCE_COLOR: '0',
        // 标记渠道：MCP 拉起的采集一律走 mcp（AI 全交给调用方）
        RADAR_CHANNEL: 'mcp',
        // 用户方向提示（自然语言），会作为关键词策划的强提示
        ...(a.prompt ? { RADAR_USER_PROMPT: String(a.prompt).slice(0, 500) } : {}),
        // 兼容旧参数
        ...(a.noAi ? { RADAR_NO_AI: '1' } : {}),
        // 用和 radar_discover 同一套拼法：多词加引号 + 时间窗 + 星数门槛，
        // 否则「pdf converter」会被 GitHub 当成 pdf AND converter，命中一堆无关仓库
        RADAR_EXTRA_QUERIES: keywords.length
          ? JSON.stringify(keywords.map(function (q) {
              return { q: buildQuery(q, { days: 90, minStars: 50 }), module: 'tech', perPage: 20, fromAI: true };
            }))
          : ''
      })
    });
  } catch (e) {
    finishPending(null);
    return { started: false, error: '启动采集失败：' + e.message };
  }
  // 启动失败要撤掉占位，否则会一直显示「采集中」
  child.on('error', function () { finishPending(null); });
  child.unref();
  finishPending(child.pid);

  const aiCfg = loadAiConfig();
  return {
    started: true,
    async: true,
    pid: child.pid,
    keywordsUsed: keywords,
    reason: a.reason || '',
    aiReady: isAiReady(aiCfg),
    aiNote: isAiReady(aiCfg)
      ? '本机已配置 AI（' + aiCfg.model + '），采集时会自动策划关键词并重写中文速览。'
      : '本机未配置 AI，采集只用内置查询与规则摘要；如需更智能的检索，请你自己用 radar_discover 出关键词。',
    eta: '通常 30-120 秒',
    nextStep: '先告诉用户已开始采集；期间可以做别的事，稍后调 radar_freshness 确认 hasTodayData=true，再 radar_search。'
  };
}



const TOOLS = [
  {
    name: 'radar_search',
    description:
      '在互联网雷达的**本地收录库**里找工具或文章。**默认第一步用它**。' +
      '支持自然语言（如"把pdf转成word"会自动拆词并扩展同义词），按相关度排序返回。' +
      '重点看两个字段：relevance（相关度，标题命中 10 分、摘要 2 分）和 matchedOn（实际命中了哪些词）。' +
      '**如果返回的 relevance 普遍低于 3、或 matchedOn 与用户意图不符，说明本地没有，请改用 radar_discover 自己出关键词去 GitHub 实时找。**',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '自然语言或关键词。可以直接写用户原话，例如"把 PDF 转成 Word 的工具"。留空则按筛选条件返回全部。'
        },
        date: { type: 'string', description: '限定某一天的收录 YYYY-MM-DD，省略用最新一期' },
        modules: {
          type: 'array', items: { type: 'string' },
          description: '限定模块，可多选：hot(热点) ai(AI前沿) dsh(Agent) devtools(开发工具) ppt(演示) office(办公) javaweb(Java) tech(新技术)'
        },
        kind: { type: 'string', enum: ['repo', 'article'], description: 'repo=可安装的开源项目；article=资讯文章。找工具时传 repo' },
        sort: { type: 'string', enum: ['default', 'stars'], description: 'default 按相关度；stars 按星数' },
        limit: { type: 'number', description: '返回条数，默认 20，最大 100' }
      }
    }
  },
  {
    name: 'radar_search_all',
    description:
      '跨**所有历史日期**搜索，去重后按相关度排序。当 radar_search 在最新一期找不到、或用户说"以前见过"、"之前推荐过"时用这个。' +
      '每条的 firstSeenDate 是它最早出现的日期。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '自然语言或关键词' },
        kind: { type: 'string', enum: ['repo', 'article'], description: '只看仓库或文章' },
        limit: { type: 'number', description: '返回条数，默认 20' }
      }
    }
  },
  {
    name: 'radar_discover',
    description:
      '**实时从 GitHub 发现新项目（雷达库里没有时才用）**。' +
      '核心价值：本地库是每天定时采集的快照，可能不覆盖用户的冷门需求；这个工具让**你（模型）现场出关键词**去搜，' +
      '把"封闭的工具库"变成"无限的工具库"。' +
      '用法：先想清楚用户到底需要什么功能 → 转成 2-6 个英文名词短语（"pdf converter" / "screenshot ocr" / "markdown editor"）→ 调用本工具。' +
      '**注意**：拿到的只是候选，你必须自己读 summary 判断哪个真正合适再推荐给用户，不要直接按星数甩给用户。' +
      '不确定怎么想关键词时，先调 radar_keyword_hints。',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array', items: { type: 'string' },
          description: '英文关键词列表，最多 6 个。例如 ["pdf converter", "document ocr"]'
        },
        language: { type: 'string', description: '限定编程语言，如 rust / typescript / python' },
        topic: { type: 'string', description: 'GitHub topic，如 cli / automation' },
        days: { type: 'number', description: '只看最近多少天创建的，默认 90' },
        minStars: { type: 'number', description: '最低星数，默认 50' },
        perPage: { type: 'number', description: '每个关键词取几条，默认 12，最大 30' }
      },
      required: ['keywords']
    }
  },
  {
    name: 'radar_keyword_hints',
    description: '获取「怎么想关键词」的建议 + 当前模块结构。如果你想不出合适的关键词，先调这个。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_editions',
    description: '列出雷达已收录的所有日期及每天条目数。用于确认数据覆盖范围，或按日期回溯。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_modules',
    // 模块数量由 config/domains.json 决定，用户可增删，所以描述里不写死数字
    description: '列出雷达当前启用的领域（模块）及各自说明。不确定该搜哪个领域时先调这个。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_item',
    description: '按 owner/repo 精确查一条仓库的完整信息（含摘要、标签、星数、语言）。在 radar_search 之后想深入看某个项目时用。',
    inputSchema: {
      type: 'object',
      properties: { fullName: { type: 'string', description: '例如 sharkdp/bat' } },
      required: ['fullName']
    }
  },
  {
    name: 'radar_install_plan',
    description:
      '预览安装方式，**不实际安装**。返回：会从 Release 下载哪个二进制包（或 git clone 源码）、版本号、文件大小。' +
      '装之前先调这个，把结果告诉用户确认，避免装错东西。',
    inputSchema: {
      type: 'object',
      properties: { fullName: { type: 'string', description: 'owner/repo' } },
      required: ['fullName']
    }
  },
  {
    name: 'radar_install',
    description:
      '把开源项目一键安装到本地。自动挑 Windows 可用的 Release 包并解压；没有 Release 则 git clone 源码。' +
      '安装目录受配置的 allowedRoots 限制，越界会被拒绝。**调用前建议先用 radar_install_plan 确认。**',
    inputSchema: {
      type: 'object',
      properties: { fullName: { type: 'string', description: 'owner/repo，例如 sharkdp/bat' } },
      required: ['fullName']
    }
  },
  {
    name: 'radar_installed',
    description: '列出本机已安装的工具及路径。回答"我装了什么"、"这个是不是已经装了"时用。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_collect_cancel',
    description:
      '**终止正在运行的采集任务**。当用户说"停一下 / 别采了 / 取消"时调用。' +
      '会杀掉采集子进程并释放锁，之后可以重新 radar_collect。没有正在跑的任务时返回 cancelled=false。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_freshness',
    description:
      '查看本地收录库的新鲜度：最新一期是哪天、是否就是今天、落后了几天、总共几期。' +
      '**当 radar_search 返回 total 很低或结果不相关时，先调这个判断是「真的没有」还是「数据过期」。**' +
      '若 hasTodayData=false 且 staleDays>=1，说明库是旧数据，应该先调 radar_collect 更新，再重新检索。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_collect',
    description:
      '触发一次完整采集（GitHub + RSS + Hacker News + AIHOT），把今天的新内容写进本地库。' +
      '**调用时机（重要）：**' +
      '(1) radar_freshness 显示 hasTodayData=false 或 staleDays>=2；' +
      '(2) 用户明确说「更新一下/采集/看看今天有什么」；' +
      '(3) radar_search 明显搜不到相关东西，而 radar_freshness 显示数据已经过期。' +
      '**不要在每次搜索前都调它**——一次采集要 30-120 秒且消耗 GitHub 限流额度，同一天重复采集没有意义。' +
      '本工具是**异步**的：立刻返回「已开始」，不会阻塞等待；采集完成后再调 radar_freshness 确认，然后重新 radar_search。' +
      'keywords 可选：如果用户提到了具体想找的方向（如「最近有什么 PDF 工具」），把想找的方向写成 2-6 个英文关键词传进来，' +
      '这些关键词会临时追加到本次采集的 GitHub 搜索里，只对这一次生效、不会写进配置。' +
      '不传则完全依赖雷达自己的内置查询 + AI 策划的关键词。' +
      '**MCP 渠道下本机永不调用 AI**：关键词、结果质检、中文摘要全部由你负责，不消耗用户的 API Key。' +
      'prompt 可选：用一句自然语言说明用户想找什么方向，作为检索方向的强提示。',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array', items: { type: 'string' },
          description: '可选。英文名词短语，如 ["pdf converter","screenshot ocr"]。最多 6 个，只对本次采集生效。'
        },
        reason: { type: 'string', description: '可选。为什么要采集，会记进任务元信息，方便用户回看。' },
        prompt: {
          type: 'string',
          description: '可选。自然语言描述用户想找的方向，如"帮用户找能替代 Acrobat 的 PDF 工具"。作为检索强提示。'
        }
      }
    }
  },
  {
    name: 'radar_ai_status',
    description:
      '查看本机是否配置了 AI 能力（用于生成搜索关键词、把英文简介重写成中文速览）。' +
      '返回 hasKey/ready。**如果返回 ready=false，说明雷达只能靠规则跑，此时你应该自己承担「想关键词」的职责**——' +
      '直接用 radar_discover 传你自己设计的英文关键词即可，效果一样好。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'radar_favorites',
    description:
      '**管理用户的收藏夹**。用户说"收藏这个"、"加到收藏"、"我收藏了什么"、"取消收藏"时用。' +
      '收藏存在本地 data/user.json，纯本地不上传。' +
      'action=list 列出；action=add 添加（需要 fullName 或 url 或 title）；action=remove 按 key 删除。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove'], description: '操作类型，默认 list' },
        key: { type: 'string', description: 'remove 时的标识（通常是 fullName）' },
        title: { type: 'string', description: 'add 时必填，条目标题' },
        url: { type: 'string', description: 'add 时的链接' },
        fullName: { type: 'string', description: 'add 时的 owner/repo，有它最好' },
        module: { type: 'string', description: 'add 时所属模块' },
        kind: { type: 'string', description: 'add 时类型：repo 或 article' },
        note: { type: 'string', description: 'add 时可选的备注' }
      }
    }
  },
  {
    name: 'radar_watches',
    description:
      '**管理关注词**。用户说"帮我盯着 xx"、"有 xx 的新东西提醒我"、"取消关注 xx"时用。' +
      '关注词会在雷达招里匹配，命中就提示。action=list / add / remove；add 需要 word。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'remove', 'hits'], description: 'hits 会返回当前一期命中关注词的条目' },
        word: { type: 'string', description: 'add / remove 时的词' }
      }
    }
  },
  {
    name: 'radar_searches',
    description:
      '**用户的搜索历史**。用户问"我之前搜过什么"、或你想了解他的关注点时用。' +
      'action=list 返回最近搜索和热门词；action=clear 清空。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'clear'], description: '默认 list' }
      }
    }
  },
  {
    name: 'radar_media_search',
    description:
      '**搜索公开版权的影视 / 音乐 / 图片**。用户说"找个电影看"、"想听点古典乐"、"有没有免费素材"时用。' +
      '只索引公共领域和 CC 授权的公开资源（PeerTube / LibriVox / Wikimedia / Internet Archive），**不含盗版内容**。' +
      '返回结果里有 licence 字段标明授权方式。搜到后可以用 radar_media_download 下载到本地。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索词。中文命中率低，建议用英文（music / history / nature / jazz）' },
        limit: { type: 'number', description: '每个源取多少条，默认 5，最大 10' },
        wantsReview: { type: 'boolean', description: '是否用本机模型审一遍并给出推荐分（会消耗用户的 API Key，默认 false）' },
        wants: { type: 'string', description: '配合 wantsReview：描述用户想看什么，如"高质量自然纪录片，不要教程"' }
      },
      required: ['query']
    }
  },
  {
    name: 'radar_media_describe',
    description:
      '**给某条媒体写一段中文介绍**。用户问"这个是讲什么的"、或你想帮他判断值不值得看时用。' +
      '传入 radar_media_search 返回的一条 item，返回 40-70 字的中文简介。会消耗用户的 API Key。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'object', description: 'radar_media_search 返回的单个 item' }
      },
      required: ['item']
    }
  },
  {
    name: 'radar_media_download',
    description:
      '**把媒体下载到本地**。传入 radar_media_search 返回的某一条 item（整个对象），会异步下载到用户的媒体库。' +
      '立即返回 jobId；大文件需要时间，告诉用户稍等，之后用 radar_media_library 查看结果。',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'object', description: 'radar_media_search 返回的单个 item 对象' }
      },
      required: ['item']
    }
  },
  {
    name: 'radar_media_library',
    description:
      '**查看本地媒体库**。用户问"我下载了什么"、"本地有哪些片子"时用。' +
      'action=list 列出（默认）；action=play 用系统播放器播放；action=remove 删除。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'play', 'remove'], description: '默认 list' },
        id: { type: 'string', description: 'play / remove 时的媒体 id' }
      }
    }
  }
];

/* ---------- 在途请求计数：stdin 关闭后要等它们跑完 ---------- */
let pending = 0;
function pendingCount() { return pending; }
async function track(promise) {
  pending++;
  try { return await promise; } finally { pending--; }
}

function write(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function ok(id, payload) { write({ jsonrpc: '2.0', id: id, result: payload }); }
function text(id, body) {
  ok(id, { content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body, null, 2) }] });
}
function err(id, code, message) { write({ jsonrpc: '2.0', id: id, error: { code: code, message: message } }); }

async function handle(msg) {
  const id = msg.id;
  const method = msg.method;

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: {
        name: 'internet-radar',
        version: VERSION,
        instructions: [
          '互联网雷达：每天收录互联网热点、AI 新技术、GitHub 优质开源项目，并提供一键安装。',
          '',
          '【检索策略——请主动发挥你的判断力，不要只用一次搜索就下结论】',
          '1. 先调 radar_search，可以直接用用户的原话（它会自动拆词、扩展同义词）。',
          '2. 看返回的 relevance 和 matchedOn：如果分数普遍偏低（<3）或命中词不对，说明本地库里没有真正匹配的东西。',
          '3. 此时不要硬凑结果，改用 radar_discover：**由你（模型）自己想 2-6 个英文关键词**再去 GitHub 实时搜。',
          '   想关键词的方法见 radar_keyword_hints；用名词短语（"pdf converter"），不要用长句。',
          '4. 拿到候选后，**你要自己读摘要判断哪个真的符合用户需求**，不要只按星数排序。',
          '   用户说"轻量"就看语言和体积；说"好用"就看是否带 GUI；说"免费"就看 license。',
          '5. 安装前调 radar_install_plan 让用户确认，再用 radar_install。',
          '',
          '',
          '【什么时候要采集——这条最重要】',
          '雷达**不会自动更新**，库里是"上一次采集"的快照。每次采集要 30-120 秒、消耗 GitHub 限流额度，',
          '所以不要每轮都采，只在有明确必要时采：',
          '  a) radar_freshness 返回 hasTodayData=false 且用户问的是"今天/最近/最新"这类时效性问题；',
          '  b) 用户明确说"更新一下 / 采集 / 看看今天有什么"；',
          '  c) radar_search 明显搜不到，并且 radar_freshness 显示 staleDays >= 2（数据已经过期好几天）。',
          '反面例子（不要这么做）：用户随口问"有没有 PDF 工具"，直接 radar_search 就行，不需要采集。',
          '同一天已经采过（hasTodayData=true）就不要再采，重复采集没有任何新内容。',
          '',
          '【采集怎么调】',
          'radar_collect 是**异步**的：立即返回"已开始"，不会阻塞你。正确姿势：',
          '  1) 告诉用户"正在采集，约 1-2 分钟"；',
          '  2) 如果用户提到了具体方向（"最近有什么 PDF 工具"），把方向翻成 2-6 个英文名词短语',
          '     放进 radar_collect.keywords，这些词只对本次采集生效、不写进配置；',
          '  3) 采集期间不要空等——可以用 radar_discover 先现场搜一版给用户；',
          '  4) 之后调 radar_freshness 确认 hasTodayData 变成 true，再 radar_search 取正式结果。',
          '',
          '【MCP 渠道的 AI 分工——这条决定你怎么干】',
          '通过 MCP 调 radar_collect 时，**本机永远不调用任何 AI**（不花用户的 API Key）。',
          '所以下面三件事全部由你负责，别指望雷达自己做：',
          '',
          '  ① 想关键词：先理解用户到底要什么，自己设计 2-6 个英文名词短语，',
          '     通过 radar_collect.keywords 传进去；也可以传 prompt 用一句话描述方向。',
          '  ② 结果质检：采集完用 radar_search 取回，**逐条读摘要判断是否真的符合需求**，',
          '     不要只按星数或 relevance 排序就甩给用户。不合适就老实说"没找到合适的"。',
          '  ③ 写中文摘要：雷达只存原始标题和英文简介，中文速览由你在回复里写。',
          '',
          '用户那边的界面上有两个按钮：「本地化采集」（零 AI）和「AI 智能采集」（用他的 Key）。',
          '你走的是 MCP 渠道，等价于「AI 智能」但账单落在当前会话，不产生额外费用。',
          '这就是为什么 radar_ai_status 里的 collectMode 会显示 mcp。',
          '',
          '【本地兜底说明】',
          '即使用户什么都不做，雷达每天也会用固定脚本采集 100+ 条入库；你的检索和发现是在这个底座上做增强，',
          '不是替代它。所以：搜不到就如实告诉用户"本地暂无，但我现场找到了这几个"，不要编造。'
        ].join('\n')
      }
    });
  }
  if (method === 'notifications/initialized' || method === 'ping') return;
  if (method === 'tools/list') return ok(id, { tools: TOOLS });

  if (method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    try {
      if (name === 'radar_search') return text(id, searchItems(args));
      if (name === 'radar_discover') {
        if (!args.keywords || !args.keywords.length) return err(id, -32602, 'keywords 不能为空');
        return text(id, await discoverByKeywords(args.keywords, args));
      }
      if (name === 'radar_keyword_hints') {
        return text(id, keywordContext(listModules(), []));
      }
      if (name === 'radar_search_all') return text(id, searchAll(args));
      if (name === 'radar_editions') return text(id, listEditions());
      if (name === 'radar_modules') return text(id, listModules());
      if (name === 'radar_item') {
        const it = getItem(args.fullName || '');
        return it ? text(id, it) : err(id, -32000, '没有找到该仓库：' + args.fullName);
      }
      if (name === 'radar_install_plan') return text(id, await planTool(args.fullName || ''));
      if (name === 'radar_install') {
        const rec = await installTool(args.fullName || '');
        return text(id, '安装完成：' + rec.dir + '（方式：' + rec.strategy + '）');
      }
      if (name === 'radar_installed') return text(id, installedTools());
      if (name === 'radar_collect_cancel') {
        const running = collectingNow();
        if (!running) return text(id, { cancelled: false, reason: '当前没有正在运行的采集任务' });
        try {
          if (process.platform === 'win32') {
            const { spawnSync } = await import('node:child_process');
            spawnSync('taskkill', ['/F', '/T', '/PID', String(running.pid)], { windowsHide: true });
          } else {
            try { process.kill(running.pid, 'SIGTERM'); } catch (e) {}
          }
          try { fs.unlinkSync(LOCK_FILE); } catch (e) {}
          return text(id, { cancelled: true, pid: running.pid, ranSeconds: running.runningSeconds });
        } catch (e) {
          return err(id, -32000, '取消失败：' + e.message);
        }
      }
      if (name === 'radar_freshness') {
        return text(id, Object.assign({}, editionStatus(), { collecting: collectingNow() }));
      }
      if (name === 'radar_media_search') {
        const q = String((args && args.query) || '').trim();
        if (!q) return err(id, -32602, '缺少 query');
        const r = await searchMedia(q, { limit: args.limit || 5, max: 40 });
        // MCP 渠道下 AI 由调用方负责，默认不做本机审核；
        // 传 wantsReview=true 时才用本机 Key 审一遍（消耗用户 token，需明确要求）
        let review = null;
        if (args && args.wantsReview && r.items.length) {
          review = await reviewMedia(r.items, { query: q, wants: args.wants || '' });
        }
        return text(id, {
          query: r.query,
          total: r.items.length,
          okSources: r.okSources,
          mediaRoot: mediaRoot(),
          aiReview: review,
          hint: review
            ? '已用本机模型审过，aiScore/aiWhy 是推荐理由；选一条传给 radar_media_download'
            : '选一条传给 radar_media_download 即可下载。你也可以自己读摘要判断哪条最合适',
          items: r.items
        });
      }
      if (name === 'radar_media_download') {
        const item = args && args.item;
        if (!item || !item.source) return err(id, -32602, '缺少 item（请传 radar_media_search 返回的完整对象）');
        const target = await resolveDownload(item);
        // MCP 是 stdio 无状态，直接同步下载（大文件会等，提前告知用户）
        const res2 = await downloadMedia(item, {
          onEvent: function () {},
          config: loadConfig()
        });
        return text(id, {
          ok: true,
          file: res2.file,
          size: res2.size,
          sizeText: Math.round(res2.size / 1024) + ' KB',
          elapsed: res2.elapsed,
          message: '已下载到本地，可用 radar_media_library 播放'
        });
      }
      if (name === 'radar_media_library') {
        const act = (args && args.action) || 'list';
        if (act === 'play') {
          const r = await openMedia(args.id || '');
          return text(id, { ok: true, playing: r.file, title: r.title });
        }
        if (act === 'remove') {
          return text(id, removeMedia(args.id || ''));
        }
        const items = listMediaLib();
        return text(id, {
          total: items.length,
          mediaRoot: mediaRoot(),
          items: items.map(function (x) {
            return { id: x.id, title: x.title, source: x.sourceName, kind: x.kind, size: x.size, licence: x.licence, downloadedAt: x.downloadedAt };
          })
        });
      }
      if (name === 'radar_media_describe') {
        const item = args && args.item;
        if (!item) return err(id, -32602, '缺少 item');
        const d = await describeMedia(item);
        return text(id, d ? { describe: d.text, model: d.model } : { describe: '', unavailable: true, hint: '本机未配置 AI，你可以直接根据标题和摘要自己介绍' });
      }
      if (name === 'radar_favorites') {
        const act = (args && args.action) || 'list';
        if (act === 'add') {
          const r = addFavorite({
            key: args.fullName || args.url || args.title,
            title: args.title, url: args.url, fullName: args.fullName,
            module: args.module, kind: args.kind, note: args.note
          });
          return text(id, { ok: true, added: r.added, total: r.favorites.length, favorites: r.favorites });
        }
        if (act === 'remove') {
          const r = removeFavorite(args.key || '');
          return text(id, { ok: true, removed: r.removed, total: r.favorites.length, favorites: r.favorites });
        }
        return text(id, { favorites: listFavorites() });
      }
      if (name === 'radar_watches') {
        const act = (args && args.action) || 'list';
        if (act === 'add') {
          const r = addWatch(args.word || '');
          return text(id, { ok: true, added: r.added, watches: r.watches });
        }
        if (act === 'remove') {
          const r = removeWatch(args.word || '');
          return text(id, { ok: true, watches: r.watches });
        }
        if (act === 'hits') {
          const st2 = editionStatus();
          const d = st2.latestDate ? readJSON(path.join(DATA_DIR, 'history', st2.latestDate + '.json'), null) : null;
          if (!d) return text(id, { hits: [], total: 0 });
          const hits = matchWatches(d.items || []).map(function (h) {
            return { word: h.word, title: h.item.titleZh || h.item.title, url: h.item.url, module: h.item.module };
          });
          return text(id, { date: d.date, total: hits.length, hits: hits.slice(0, 50) });
        }
        return text(id, { watches: listWatches() });
      }
      if (name === 'radar_searches') {
        const act = (args && args.action) || 'list';
        if (act === 'clear') return text(id, clearSearches());
        return text(id, { searches: listSearches(), top: topSearches(10) });
      }
      if (name === 'radar_ai_status') {
        // MCP 进程本身不在采集子进程里，必须显式告诉它这是 mcp 渠道，
        // 否则 detectChannel() 会当成 server，报出错误的 collectMode
        return text(id, publicAiConfig(null, 'mcp'));
      }
      if (name === 'radar_collect') {
        return text(id, await startCollect(args));
      }
      return err(id, -32601, '未知工具：' + name);
    } catch (e) {
      return err(id, -32000, e && e.message ? e.message : String(e));
    }
  }
  if (id !== undefined) err(id, -32601, '未知方法：' + method);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', function (chunk) {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try { track(handle(JSON.parse(line))); } catch (e) { /* 忽略坏行 */ }
  }
});
/**
 * stdin 关闭后不要立刻退出。
 * 原因：radar_media_search / radar_collect 这类是异步的，如果 stdin 一关就 exit，
 * 正在跑的请求会被截断，外部看不到任何回复（这个坑很隐蔽）。
 * 改成：等所有 in-flight 请求结束再退出，最多等 150 秒兜底。
 */
process.stdin.on('end', function () {
  const started = Date.now();
  const timer = setInterval(function () {
    const busy = typeof pendingCount === 'function' ? pendingCount() : 0;
    if (busy === 0 || Date.now() - started > 150000) {
      clearInterval(timer);
      process.exit(0);
    }
  }, 200);
});

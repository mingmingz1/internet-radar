// 翻译与「中文速览」生成
// 1) 优先走 MyMemory 免费翻译（英文 → 中文），带本地缓存，减少重复请求
// 2) 术语后处理，修掉机翻常见的离谱译法
// 3) 失败时退回规则化摘要，保证站点不出现空白
import path from 'node:path';
import { DATA_DIR, ensureDir, fetchText, hasCJK, pool, readJSON, sleep, truncate, writeJSON } from './util.js';

const CACHE_FILE = path.join(DATA_DIR, 'translate-cache.json');
const cache = readJSON(CACHE_FILE, {}) || {};
let dirty = false;
let quotaExhausted = false;

export function flushTranslateCache() {
  if (dirty) {
    ensureDir(DATA_DIR);
    writeJSON(CACHE_FILE, cache);
    dirty = false;
  }
}

/** 手写中文速览：让重点项目的介绍读起来像人写的 */
const MANUAL = {
  'hugohe3/ppt-master': '把 Markdown 大纲一键变成精美 PPT 的开源工具，适合快速出汇报稿。',
  'op7418/guizang-ppt-skill': '歸藏的网页 PPT 生成技能包，横向翻页 + 杂志风排版，直接产出可演示的 HTML。',
  'slidevjs/slidev': '面向开发者的 Markdown 演示文稿框架，代码高亮、Vue 组件、一键导出。',
  'dream-num/univer': '开源的在线表格 / 文档引擎，可嵌入业务系统做类似飞书表格的能力。',
  'excalidraw/excalidraw': '手绘风格白板，画架构图和流程图的轻量选择。',
  'jgm/pandoc': '文档格式转换的万能瑞士军刀，Markdown / Word / PPT / PDF 互转。',
  'deepseek-ai/deepseek-harness': 'DeepSeek 官方开源的 Agent 运行框架（DSH），在终端里跑编码智能体的核心底座。',
  'farion1231/cc-switch': '一键切换 Claude Code / Codex 等 CLI 配置的桌面小工具。',
  'iOfficeAI/OfficeCLI': '在命令行里读写 Word / Excel / PPT 的办公自动化工具，适合批处理与脚本化。',
  'hugohe3/ppt-master': '把 Markdown 大纲一键变成精美 PPT 的开源工具，适合快速出汇报稿。',
};

/** 机翻常见误译修正 */
const GLOSSARY = [
  [/代理线束/g, 'Agent 框架'],
  [/线束/g, '框架'],
  [/人工智能/g, 'AI'],
  // 顺序要紧：必须先匹配「大语言模型」，再匹配「语言模型」。
  // 原来的 [/语言模型/g, '大模型'] 会把「大语言模型」里的「语言模型」换掉，
  // 而前面那个「大」被留下，拼成「大大模型」——这条规则是错译制造者，不是修错译的。
  [/大语言模型/g, '大模型'],
  [/大型语言模型/g, '大模型'],
  [/语言模型/g, '大模型'],
  [/应用程序接口/g, 'API'],
  [/命令行界面/g, '命令行'],
  [/数据库管理系统/g, '数据库'],
  [/存储库/g, '仓库'],
  [/代码库/g, '代码仓库'],
  [/拉取请求/g, 'PR'],
  [/持续集成/g, 'CI'],
  [/无服务器/g, 'Serverless'],
  [/提示工程/g, '提示词工程'],
  [/生成式预训练/g, '预训练'],
  [/代理商/g, 'Agent'],
  [/代理/g, 'Agent'],
  [/框架框架/g, '框架'],
  [/现已成为/g, '现已'],
  [/可供所有人使用/g, '面向所有人开放'],
  [/现面向所有人/g, '面向所有人开放'],
];

export function polishZh(text = '') {
  let s = String(text);
  for (const [re, rep] of GLOSSARY) s = s.replace(re, rep);
  return s
    .replace(/:\w+:/g, '')
    .replace(/\s+([，。；：！？])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const CJK_RE = /[\u4e00-\u9fff]/;

/** 简介质量闸门：拒绝「只是标题的机翻」这种伪简介 */
export function isWeakSummary(summaryZh, item) {
  const z = String(summaryZh || '').trim();
  // 低于 10 个字基本不可能构成有效简介（但中文短句也能说明白事，阈值不宜过高）
  if (z.length < 10) return true;

  // 模板兜底文案也算弱简介：它不含任何该条目的具体信息
  if (/^(Hacker News|[\u4e00-\u9fff]{2,8}) 的最新报道，点击查看原文。?$/.test(z)) return true;
  if (/点击查看原文/.test(z) && z.length < 40) return true;
  if (/该来源未提供摘要/.test(z)) return true;

  const title = String(item.titleZh || item.title || '').trim();
  const norm = (s) => s.toLowerCase().replace(/[\s\-–—_:：,，。.·"'“”‘’()\[\]{}【】]/g, '');
  const nz = norm(z), nt = norm(title);
  if (!nt) return false;

  // 完全相等 → 一定是标题复读
  if (nz === nt) return true;

  // 标题过短（多为产品名 / 项目名，如 "ArcDemo"）时，长度比对毫无意义，
  // 只要简介不是纯标题复读就放行
  if (nt.length < 12) {
    return nz.length < 12; // 简介也很短才判为伪简介
  }

  // 标题包含简介 或 简介包含标题：只有在「简介没比标题多出多少内容」时才算伪简介。
  // 真简介通常会显著更长（多出解释性文字），不能一棍子打死。
  if (nz.includes(nt) || nt.includes(nz)) {
    const longer = Math.max(nz.length, nt.length);
    const shorter = Math.min(nz.length, nt.length);
    // 多出的内容不足 12 个字 → 基本就是标题直译
    if (longer - shorter < 12) return true;
  }

  // 长度接近且没有句末标点 → 多半是标题直译
  if (Math.abs(nz.length - nt.length) <= 4 && !/[。！？]/.test(z)) return true;
  return false;
}

/**
 * 结构化简介：没有原始描述时，用真实信号拼一段有信息量的说明，
 * 而不是拿标题机翻充数。
 */
function structuredRepoSummary(item) {
  const bits = [];
  const lang = item.language ? `${item.language}` : '';
  const age = item.repoAge;
  const vel = item.starVelocity;

  // 是什么
  if (lang) bits.push(`${lang} 项目`);
  else bits.push('开源项目');

  // 有多新 / 多热（真实数据）
  const facts = [];
  if (age != null && age <= 7) facts.push('创建不足一周');
  else if (age != null && age <= 30) facts.push('创建不足一个月');
  if (vel >= 500) facts.push(`日均新增 ${vel} star，正在快速爆发`);
  else if (vel >= 150) facts.push(`日均新增 ${vel} star`);
  else if (item.stars >= 1000) facts.push(`已有 ${(item.stars / 1000).toFixed(1)}k star`);

  // 领域
  const topics = (item.topics || []).slice(0, 3);
  if (topics.length) facts.push(`涉及 ${topics.join(' / ')}`);

  return `${bits.join('')}${facts.length ? '，' + facts.join('，') : ''}。`;
}

function ruleSummary(item) {
  if (item.kind === 'repo') {
    return structuredRepoSummary(item);
  }

  // 文章：拿不到正文时，用真实可见的信号拼一段有信息量的说明，
  // 而不是「点击查看原文」这种废话
  const facts = [];
  if (item.points != null) {
    if (item.points >= 400) facts.push(`Hacker News 高热帖（${item.points} 分）`);
    else if (item.points >= 150) facts.push(`Hacker News 热议（${item.points} 分）`);
    else facts.push(`Hacker News ${item.points} 分`);
  }
  if (item.comments != null && item.comments >= 50) facts.push(`${item.comments} 条讨论`);
  if (item.topicCount >= 2) facts.push(`${item.topicCount} 家媒体同时报道`);

  const body = truncate(item.summary || '', 110);
  if (body && body.length >= 20) {
    return facts.length ? `${body}（${facts.join('，')}）` : body;
  }

  // 从标题推断话题，让简介不是空泛的模板
  const topic = inferTopic(item);
  if (facts.length) {
    return `${topic ? topic + '。' : ''}${facts.join('，')}${topic ? '' : '，原文未提供摘要'}。`;
  }
  const age = item.publishedAge;
  const when = age == null ? '' : age < 1 ? '今天' : `${age} 天前`;
  return `${topic ? topic + '。' : ''}${item.source}${when ? when + '发布' : ''}，该来源未提供摘要。`;
}

/** 从标题推断这大概是什么话题，用于没有正文时给读者一个抓手 */
function inferTopic(item) {
  const t = `${item.title || ''} ${item.titleZh || ''}`;
  if (/(model|模型|weights|权重|llm|参数|benchmark|评测)/i.test(t)) return '讨论模型能力与评测表现';
  if (/(release|launch|available|发布|上线|开放|推出)/i.test(t)) return '关于一项新产品或功能开放';
  if (/(security|privacy|vulnerab|攻击|安全|隐私|监控|权限)/i.test(t)) return '涉及安全与隐私议题';
  if (/(policy|law|regulation|监管|政策|法案|诉讼)/i.test(t)) return '涉及政策与行业监管';
  if (/(why|how|what|思考|为什么|如何)/i.test(t)) return '一篇观点性讨论';
  if (/(rust|go|python|javascript|typescript|compiler|runtime|database|数据库)/i.test(t)) return '偏工程实现的技术内容';
  return '';
}

/** 英译中，带缓存 */
export async function translate(text) {
  const src = String(text || '').trim();
  if (!src) return '';
  if (hasCJK(src)) return src;
  if (cache[src]) return polishZh(cache[src]);
  if (quotaExhausted) return '';
  const q = src.length > 480 ? src.slice(0, 480) : src;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=en|zh-CN`;
  try {
    const raw = await fetchText(url, { timeout: 12000, retries: 1 });
    const json = JSON.parse(raw);
    if (json?.quotaFinished) quotaExhausted = true;
    const out = json?.responseData?.translatedText;
    if (out && !/MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID/i.test(out) && CJK_RE.test(out)) {
      const cleaned = polishZh(out.replace(/\s+/g, ' '));
      cache[src] = cleaned;
      dirty = true;
      return cleaned;
    }
  } catch {
    /* 忽略，退回规则摘要 */
  }
  return '';
}

/** 为一批条目补齐 summaryZh（必要时补 titleZh） */
export async function enrichChinese(items, { budget = 60, concurrency = 3 } = {}) {
  const needSummary = [];
  const needTitle = [];

  // 标题短、信息密度高，优先翻译；仓库描述放后面
  for (const it of items) {
    if (it.kind === 'repo' && MANUAL[it.repo] && !it.summaryZh) {
      it.summaryZh = MANUAL[it.repo];
      continue;
    }
    const sourceText = it.kind === 'repo' ? it.description : it.summary || it.title;
    if (sourceText && hasCJK(sourceText)) {
      it.summaryZh = it.summaryZh || truncate(sourceText, 130);
    } else if (sourceText && !it.summaryZh) {
      needSummary.push(it);
    } else if (!it.summaryZh) {
      it.summaryZh = ruleSummary(it);
    }
    if (it.kind === 'article' && !it.titleZh && it.title && !hasCJK(it.title) && /[a-zA-Z]{4}/.test(it.title)) {
      needTitle.push(it);
    }
  }

  const jobs = [];

  // 1) 文章标题：全部翻（数量有限，收益最高）
  for (const it of needTitle) {
    jobs.push(async () => {
      const zh = await translate(it.title);
      if (zh && zh.length >= 4) it.titleZh = truncate(zh, 90);
      await sleep(100);
    });
  }

  // 2) 简介：翻译「描述正文」，而不是标题。
  //    翻完要做质量校验——只翻出个标题同义词的不算简介，改用结构化说明。
  const remaining = Math.max(0, budget - jobs.length);
  for (const it of needSummary.slice(0, remaining)) {
    jobs.push(async () => {
      const sourceText = it.kind === 'repo' ? it.description : it.summary || '';
      let zh = '';
      if (sourceText && sourceText.trim().length >= 25) {
        zh = await translate(truncate(sourceText, 400));
      }
      // 质量闸门：伪简介一律弃用
      if (zh && !isWeakSummary(zh, it)) {
        it.summaryZh = truncate(zh, 150);
        it.translated = true;
        it.summaryQuality = 'translated';
      } else {
        it.summaryZh = ruleSummary(it);
        it.summaryQuality = 'structured';
      }
      await sleep(100);
    });
  }

  await pool(jobs, (job) => job(), concurrency);

  // 收尾：仍然为空 / 仍然是伪简介的，全部换成结构化说明
  for (const it of items) {
    if (!it.summaryZh || isWeakSummary(it.summaryZh, it)) {
      const fallback = ruleSummary(it);
      // 结构化说明本身就带真实信息（星数 / 热度 / 时效），不再二次校验，
      // 否则会陷入「生成 → 判弱 → 再生成」的循环
      it.summaryZh = fallback || (it.description || it.summary || '');
      it.summaryQuality = 'structured';
    }
  }
  flushTranslateCache();
  return items;
}

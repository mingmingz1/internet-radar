// AI 能力（可选）：关键词生成、中文速览、相关性重排
// 设计原则：**没有 Key 也必须能跑**。所有函数在未配置时安静返回 null，
// 调用方一律保留原有规则路径作为回退，AI 只做增强，不做前置依赖。
import path from 'node:path';
import { CONFIG_DIR, fetchText, hasCJK, log, readJSON, truncate, writeJSON } from './util.js';

const CONFIG_FILE = path.join(CONFIG_DIR, 'ai.json');

/** 各家的默认端点与模型；baseUrl 一律填到「不带 /chat/completions」这一层 */
const PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', style: 'openai' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', style: 'openai' },  // OpenAI 需要 /v1
  moonshot: { baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', style: 'openai' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', style: 'openai' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', style: 'openai' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', style: 'openai' },
  anthropic: { baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-haiku-20241022', style: 'anthropic' }
};

export const DEFAULT_AI = {
  enabled: false,
  // 搜索模式，决定「谁的 token 出力」：
  //   mcp   = MCP 渠道。本机完全不调 AI，关键词/摘要/质检全交给调用方模型（不花用户 Key）
  //   local = 本地渠道。本机用配置的 Key 自动策划关键词、写摘要、做质检
  //   off   = 纯预制。两条渠道都不调 AI，只用内置查询 + 机翻（零成本兜底）
  //   auto  = 按渠道自动判断：MCP 拉起走 mcp，本地 server 走 local（默认）
  mode: 'auto',
  provider: 'deepseek',
  apiKey: '',
  baseUrl: '',
  model: '',
  temperature: 0.3,
  timeoutMs: 60000,
  maxTokens: 1800,
  // 分项开关：可以只开关键词、不开摘要（省钱）
  features: { keywords: true, summarize: true },
  // 单次采集最多用 AI 生成多少条中文速览，控制在预算内
  summarizeBudget: 40,
  // 一次采集最多追加多少条 AI 关键词查询（GitHub 搜索有限流，别贪多）
  maxKeywordQueries: 6
};

const MODE_LABEL = {
  mcp: 'MCP 模式（AI 全交给调用方）',
  local: '本地模式（本机 AI 全自动）',
  off: '纯预制模式（完全不用 AI）',
  auto: '自动模式（按渠道判断）'
};

const RESPONSIBILITY = {
  mcp: 'mcp：本机不调用 AI。关键词、结果质检、中文摘要全部由你（调用方模型）负责，不消耗用户的 API Key',
  local: 'local：本机会自动策划关键词、重写中文速览、做相关性质检，消耗用户的 API Key',
  off: 'off：两条渠道都不调 AI，只用内置查询与机翻，零成本兜底',
  auto: 'auto：按渠道自动判断（MCP 走 mcp，本地走 local）'
};

const VALID_MODES = ['mcp', 'local', 'off', 'auto'];
// 兼容旧值：agent 等价于 mcp
const MODE_ALIAS = { agent: 'mcp' };

/** 当前这次采集是从哪个渠道发起的：'mcp'（Agent 调用）或 'server'（网页/命令行） */
export function detectChannel() {
  if (process.env.RADAR_CHANNEL === 'mcp' || process.env.RADAR_CHANNEL === 'server') {
    return process.env.RADAR_CHANNEL;
  }
  // MCP 拉起的子进程一定带 RADAR_NO_AI 或 RADAR_CHANNEL=mcp
  if (process.env.RADAR_NO_AI === '1') return 'mcp';
  return 'server';
}

/**
 * 解析实际生效的模式。
 * 优先级：环境变量 RADAR_AI_MODE > 配置文件 mode > 默认 auto
 * auto 会按渠道展开：MCP → mcp，本地 → local
 */
export function resolveAiMode(cfg, channel) {
  const ch = channel || detectChannel();
  const raw = process.env.RADAR_AI_MODE || (cfg && cfg.mode) || 'auto';
  let mode = MODE_ALIAS[raw] || raw;
  if (VALID_MODES.indexOf(mode) === -1) mode = 'auto';
  if (mode === 'auto') mode = ch === 'mcp' ? 'mcp' : 'local';
  return mode;
}

/**
 * 本机是否应该真的调用 AI。
 * mcp / off 模式下一律 false —— 不读 Key、不发请求、不花钱。
 */
export function shouldUseLocalAi(cfg, channel) {
  const c = cfg || loadAiConfig();
  const mode = resolveAiMode(c, channel);
  if (mode === 'mcp' || mode === 'off') return false;
  if (!c.enabled) return false;
  return isAiReady(c);
}

export function loadAiConfig() {
  const saved = readJSON(CONFIG_FILE, null) || {};
  const cfg = Object.assign({}, DEFAULT_AI, saved, {
    features: Object.assign({}, DEFAULT_AI.features, saved.features || {})
  });
  const preset = PRESETS[cfg.provider] || PRESETS.deepseek;
  if (!cfg.baseUrl) cfg.baseUrl = preset.baseUrl;
  if (!cfg.model) cfg.model = preset.model;
  cfg.style = preset.style;
  // 环境变量优先级最高，避免把 Key 写进磁盘
  cfg.apiKey =
    process.env.RADAR_AI_KEY ||
    process.env.DEEPSEEK_API_KEY ||
    process.env.OPENAI_API_KEY ||
    cfg.apiKey ||
    '';
  return cfg;
}

export function saveAiConfig(patch) {
  const next = Object.assign({}, loadAiConfig(), patch || {});
  if (patch && patch.mode && ['local','agent','auto'].indexOf(patch.mode) === -1) delete patch.mode;
  next.features = Object.assign({}, DEFAULT_AI.features, next.features || {});
  // 从环境变量来的 Key 不回写磁盘，保持配置文件干净
  if (process.env.RADAR_AI_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY) {
    next.apiKey = (readJSON(CONFIG_FILE, {}) || {}).apiKey || '';
  }
  writeJSON(CONFIG_FILE, next);
  return publicAiConfig(next);
}

/** 给界面/MCP 用的脱敏视图：绝不返回 Key 明文 */
export function publicAiConfig(cfg, channel) {
  const c = cfg || loadAiConfig();
  const ch = channel || detectChannel();
  const mode = resolveAiMode(c, ch);
  const local = shouldUseLocalAi(c, ch);
  return {
    enabled: !!c.enabled,
    mode: mode,
    channel: ch,
    modeLabel: MODE_LABEL[mode] || mode,
    // 一句话告诉调用方：这次采集到底谁花 token
    responsibility: RESPONSIBILITY[mode] || '',
    localAiActive: local,
    provider: c.provider,
    model: c.model,
    baseUrl: c.baseUrl,
    style: c.style,
    features: c.features,
    summarizeBudget: c.summarizeBudget,
    maxKeywordQueries: c.maxKeywordQueries,
    hasKey: !!c.apiKey,
    keyFromEnv: !!(process.env.RADAR_AI_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY),
    reason: aiReadyReason(c),
    readyForCollection: shouldUseLocalAi(c)
  };
}

/** 明确说明「为什么现在用不了」，方便界面上直接给用户看 */
export function aiReadyReason(cfg) {
  if (!cfg) return '未配置';
  if (!cfg.enabled) return '未启用（设置里打开「启用 AI」后生效）';
  if (!cfg.apiKey) return '缺少 API Key';
  if (!cfg.model) return '缺少模型名';
  if (!cfg.baseUrl) return '缺少接入地址';
  return '';
}

export function isAiReady(cfg) {
  const c = cfg || loadAiConfig();
  return !aiReadyReason(c);
}

function extractJson(text) {
  if (!text) return null;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch (e) { /* 继续兜底解析 */ }
  const start = s.search(/[[{]/);
  if (start === -1) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(s.slice(start, i + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

/** 单轮对话：返回纯文本，失败抛异常（调用方负责降级） */
export async function chat(messages, opts) {
  const cfg = loadAiConfig();
  const o = opts || {};
  if (!isAiReady(cfg)) throw new Error(aiReadyReason(cfg));
  const timeout = o.timeoutMs || cfg.timeoutMs;
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system');

  if (cfg.style === 'anthropic') {
    const url = cfg.baseUrl.replace(/\/$/, '') + '/v1/messages';
    const body = JSON.stringify({
      model: cfg.model,
      max_tokens: o.maxTokens || cfg.maxTokens,
      temperature: cfg.temperature,
      system: system || undefined,
      messages: turns.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))
    });
    const raw = await fetchText(url, {
      method: 'POST',
      body,
      timeout,
      retries: 1,
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' }
    });
    const json = JSON.parse(raw);
    const part = (json.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    return { text: part, usage: json.usage || null };
  }

  const url = cfg.baseUrl.replace(/\/$/, '') + '/chat/completions';
  const body = JSON.stringify({
    model: cfg.model,
    temperature: cfg.temperature,
    max_tokens: o.maxTokens || cfg.maxTokens,
    messages: system ? [{ role: 'system', content: system }].concat(turns) : turns
  });
  const raw = await fetchText(url, {
    method: 'POST',
    body,
    timeout,
    retries: 1,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey }
  });
  const json = JSON.parse(raw);
  const choice = (json.choices || [])[0] || {};
  const text = (choice.message && choice.message.content) || '';
  return { text: String(text), usage: json.usage || null };
}

/** 轻量连通性测试，给设置页的「测试」按钮用 */
export async function testAi() {
  const started = Date.now();
  const r = await chat(
    [
      { role: 'system', content: '你是一个连通性测试端点，只回复 OK。' },
      { role: 'user', content: 'ping' }
    ],
    { maxTokens: 16, timeoutMs: 20000 }
  );
  return { ok: true, ms: Date.now() - started, reply: truncate(r.text, 60) };
}

/**
 * 让模型生成一批 GitHub 搜索关键词。
 * 返回 { queries: [{q, module, reason}], raw }
 * q 是**最终可直接执行**的 GitHub 搜索式（已拼好时间窗与星数门槛）。
 */
export async function suggestKeywords(input) {
  const cfg = loadAiConfig();
  if (!isAiReady(cfg)) return { queries: [], skipped: aiReadyReason(cfg) };
  const o = input || {};
  const modules = o.modules || [];
  const recent = (o.recentTitles || []).slice(0, 24);
  const days = Number(o.days || 30);
  const minStars = Number(o.minStars || 200);
  const max = Math.min(Number(o.max || cfg.maxKeywordQueries), 10);

  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const modList = modules.map((m) => (m.key ? m.key + '(' + m.name + ')' : String(m))).join('、');

  const sys = [
    '你是「互联网雷达」的关键词策划。雷达每天从 GitHub 抓取新项目，模块固定为：' + (modList || 'hot/ai/dsh/devtools/ppt/office/javaweb/tech'),
    '你的任务：根据已有收录情况，设计 5-8 个**英文** GitHub 搜索关键词，用来发现今天还没被收录、但值得一看的项目。',
    '关键词要求：',
    '1. 必须是英文名词短语，2-4 个词，直接对应「用户想找的能力」，例如 "pdf converter"、"screenshot ocr"、"markdown editor"；',
    '2. 不要写完整句子，不要加 "a tool that..." 之类的描述；',
    '3. 避开下面这些「最近已经收录过」的领域，尽量补充新角度；',
    '4. 优先考虑能立刻用起来的工具型项目，而不是教程/资料合集。',
    '只输出 JSON，不要任何解释文字，格式：',
    '{"keywords":[{"keyword":"pdf converter","module":"office","reason":"一句话说明为什么值得找"}]}'
  ].join('\n');

  const user = [
    '最近收录的标题（避免重复）：',
    recent.length ? recent.map((t, i) => (i + 1) + '. ' + t).join('\n') : '（暂无）',
    '',
    '请给出 5-8 个关键词。'
  ].join('\n');

  const r = await chat(
    [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ],
    { maxTokens: 900 }
  );
  const parsed = extractJson(r.text);
  const list = (parsed && (parsed.keywords || parsed)) || [];
  if (!Array.isArray(list)) return { queries: [], raw: r.text };

  const queries = [];
  for (const it of list.slice(0, max)) {
    const kw = typeof it === 'string' ? it : it.keyword || it.q || '';
    const clean = String(kw).trim();
    if (!clean || clean.length > 80) continue;
    // 模型偶尔会直接给完整搜索式；带 : 的原样用，否则补时间窗与星数
    const q = /[:"]/.test(clean)
      ? clean
      : '"' + clean.replace(/"/g, '') + '" created:>=' + since + ' stars:>=' + minStars;
    queries.push({
      q,
      module: (typeof it === 'object' && it.module) || 'tech',
      reason: (typeof it === 'object' && it.reason) || '',
      keyword: clean,
      fromAI: true
    });
  }
  return { queries, raw: r.text };
}

/**
 * 批量生成中文速览。只处理「没翻译好」的条目，一次请求 20 条。
 * 返回 Map<itemId, {summaryZh, titleZh?}>
 */
export async function summarizeItems(items, opts) {
  const cfg = loadAiConfig();
  if (!isAiReady(cfg)) return { map: new Map(), skipped: aiReadyReason(cfg) };
  // 单次请求太多会撞上 maxTokens 上限、输出被截断成非法 JSON，所以按批处理
  const list = (items || []).slice(0, Number(opts && opts.limit ? opts.limit : cfg.summarizeBudget));
  if (!list.length) return { map: new Map() };

  const sys = [
    '你是中文科技编辑，为「互联网雷达」写条目速览。',
    '规则：',
    '1. summaryZh 用中文，40-70 字，说清「这是什么、能干什么、凭什么值得看」，不要复述标题；',
    '2. 只能用给定信息，**不要编造**功能、数据、公司；信息不足就写已知的部分，保持克制；',
    '3. 不要出现「本文将」「该工具」这类模板腔，直接讲内容；',
    '4. 专有名词（如 Rust、MCP、DeepSeek）保留英文原样；',
    '5. 如果 title 是英文，titleZh 给一个自然的中文标题，不要逐字直译。',
    '只输出 JSON：{"items":[{"id":"<原样返回>","titleZh":"...","summaryZh":"..."}]}'
  ].join('\n');

  const payload = list.map((it, i) => ({
    id: it.id || 'idx-' + i,
    kind: it.kind,
    title: it.title,
    desc: truncate(it.kind === 'repo' ? it.description || '' : it.summary || it.description || '', 320),
    stars: it.stars || 0,
    lang: it.language || '',
    topics: (it.topics || []).slice(0, 4),
    source: it.source || ''
  }));

  // 分批请求：每批 8 条，避免输出被 maxTokens 截断导致 JSON 不完整。
  // 注意 maxTokens 要按「中文速览 + 思考 token」估，deepseek-flash 会先输出 reasoning_content，
  // 预算给小了就会只拿到半截 JSON（表现为 map.size === 0，很隐蔽）。
  const map = new Map();
  let rawAll = '';
  let usage = null;
  const BATCH = 8;
  for (let start = 0; start < list.length; start += BATCH) {
    const batch = list.slice(start, start + BATCH);
    const batchPayload = payload.slice(start, start + BATCH);
    try {
      const r = await chat(
        [
          { role: 'system', content: sys },
          { role: 'user', content: JSON.stringify({ items: batchPayload }) }
        ],
        { maxTokens: Math.min(8000, 260 * batch.length + 2000) }
      );
      rawAll += r.text;
      usage = r.usage || usage;
      const parsed = extractJson(r.text);
      const arr = (parsed && (parsed.items || parsed)) || [];
      if (!Array.isArray(arr)) continue;
      for (const row of arr) {
        if (!row || !row.id) continue;
        const s = String(row.summaryZh || '').trim();
        const t = String(row.titleZh || '').trim();
        if (!s && !t) continue;
        if (s && !hasCJK(s)) continue;
        map.set(String(row.id), { summaryZh: s, titleZh: t });
      }
    } catch (e) {
      // 单批失败不影响其它批次，继续
      continue;
    }
  }
  return { map, raw: rawAll, usage };
}

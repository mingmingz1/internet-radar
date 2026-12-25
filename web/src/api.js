const BASE = '/api';

async function req(path, options) {
  const opt = options || {};
  const res = await fetch(BASE + path, {
    method: opt.method || 'GET',
    headers: opt.body ? { 'content-type': 'application/json' } : undefined,
    body: opt.body ? JSON.stringify(opt.body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
  if (!res.ok) {
    const msg = data && data.error && data.error.message ? data.error.message : ('HTTP ' + res.status);
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  health: function () { return req('/health'); },
  mcpCatalog: function () { return req('/mcp/catalog'); },
  getConfig: function () { return req('/config'); },
  saveConfig: function (body) { return req('/config', { method: 'POST', body: body }); },
  // 选文件夹：后端弹 Windows 原生对话框，返回绝对路径
  // （浏览器原生 <input webkitdirectory> 只给文件名不给绝对路径，用不了）
  pickDir: function (initial) {
    return req('/fs/pick-dir', { method: 'POST', body: { initial: initial || '' } });
  },
  editions: function () { return req('/editions'); },
  edition: function (date) { return req('/edition' + (date ? '?date=' + encodeURIComponent(date) : '')); },
  installed: function () { return req('/installed'); },
  jobs: function () { return req('/jobs'); },
  job: function (id) { return req('/jobs/' + encodeURIComponent(id)); },
  collect: function (opts) {
    const o = opts || {};
    return req('/collect', { method: 'POST', body: { mode: o.mode || 'local', prompt: o.prompt || '', queries: o.queries || [] } });
  },
  collectStatus: function () { return req('/collect/status'); },

  // 本地用户数据（收藏 / 搜索历史 / 关注词）
  // 媒体资源模块
  mediaSources: function () { return req('/media/sources'); },
  mediaSearch: function (q, opts) {
    const o = opts || {};
    let u = '/media/search?q=' + encodeURIComponent(q);
    if (o.limit) u += '&limit=' + o.limit;
    if (o.wants) u += '&wants=' + encodeURIComponent(o.wants);
    if (o.noAi) u += '&ai=0';
    if (o.sources && o.sources.length) u += '&sources=' + encodeURIComponent(o.sources.join(','));
    return req(u);
  },
  mediaDescribe: function (item) { return req('/media/describe', { method: 'POST', body: { item: item } }); },

  // 影视资源（公共领域）
  movieSearch: function (q, opts) {
    const o = opts || {};
    let u = '/media/movies?q=' + encodeURIComponent(q || '');
    if (o.limit) u += '&limit=' + o.limit;
    if (o.sort) u += '&sort=' + o.sort;
    if (o.collections) u += '&collections=' + encodeURIComponent(o.collections);
    return req(u);
  },
  movieFiles: function (id) { return req('/media/movie-files?id=' + encodeURIComponent(id)); },
  movieCollections: function () { return req('/media/collections'); },
  jobDetail: function (id) { return req('/jobs/' + encodeURIComponent(id)); },
  mediaLibrary: function () { return req('/media/library'); },
  mediaDownload: function (item) { return req('/media/download', { method: 'POST', body: { item: item } }); },
  mediaRemove: function (id) { return req('/media/remove', { method: 'POST', body: { id: id } }); },
  mediaPlay: function (id) { return req('/media/play', { method: 'POST', body: { id: id } }); },

  trendsAnalysis: function () { return req('/trends/analysis'); },
  tags: function (date) { return req('/tags' + (date ? '?date=' + date : '')); },
  auditFile: function (file) { return req('/media/audit', { method: 'POST', body: { file: file } }); },

  getFavorites: function () { return req('/favorites'); },
  addFavorite: function (item) { return req('/favorites', { method: 'POST', body: item }); },
  removeFavorite: function (key) { return req('/favorites?key=' + encodeURIComponent(key), { method: 'DELETE' }); },
  getBriefs: function () { return req('/briefs'); },
  addBriefs: function (items) { return req('/briefs', { method: 'POST', body: Array.isArray(items) ? { items: items } : items }); },
  updateBrief: function (id, patch) { return req('/briefs', { method: 'PUT', body: Object.assign({ id: id }, patch || {}) }); },
  removeBrief: function (id) { return req('/briefs' + (id ? '?id=' + encodeURIComponent(id) : ''), { method: 'DELETE' }); },
  // 已读记录：本地存 data/user.json，用于「上次之后来了什么新的」
  getReads: function () { return req('/reads'); },
  markRead: function (items) { return req('/reads', { method: 'POST', body: { items: items } }); },
  unmarkRead: function (key) { return req('/reads?key=' + encodeURIComponent(key), { method: 'DELETE' }); },
  clearReads: function () { return req('/reads', { method: 'DELETE' }); },
  // 「我想要 RSS / 论文源」：纯本地记录，不做埋点服务
  wishes: function () { return req('/wishes'); },
  addWish: function (kind, note) { return req('/wishes', { method: 'POST', body: { kind: kind, note: note || '' } }); },
  getSearches: function () { return req('/searches'); },
  addSearch: function (q) { return req('/searches', { method: 'POST', body: { q: q } }); },
  clearSearches: function () { return req('/searches', { method: 'DELETE' }); },
  getWatches: function () { return req('/watches'); },
  addWatch: function (word) { return req('/watches', { method: 'POST', body: { word: word } }); },
  removeWatch: function (word) { return req('/watches?word=' + encodeURIComponent(word), { method: 'DELETE' }); },
  getWatchHits: function (date) { return req('/watches/hits' + (date ? '?date=' + date : '')); },
  cancelCollect: function () { return req('/collect/cancel', { method: 'POST', body: {} }); },
  getAi: function () { return req('/ai'); },
  saveAi: function (body) { return req('/ai', { method: 'POST', body: body }); },
  testAi: function () { return req('/ai/test', { method: 'POST', body: {} }); },
  suggestKeywords: function () { return req('/ai/keywords', { method: 'POST', body: {} }); },
  planDomain: function (name, desc) { return req('/ai/domain-plan', { method: 'POST', body: { name: name, desc: desc } }); },
  cancelJob: function (id) { return req('/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); },
  plan: function (fullName) { return req('/install/plan', { method: 'POST', body: { fullName: fullName } }); },
  install: function (fullName) { return req('/install', { method: 'POST', body: { fullName: fullName } }); },
  uninstall: function (fullName) { return req('/uninstall', { method: 'POST', body: { fullName: fullName } }); },
  reveal: function (dir) { return req('/reveal', { method: 'POST', body: { dir: dir } }); },
  createShortcut: function (fullName, targetDir) {
    return req('/shortcut', { method: 'POST', body: { fullName: fullName, targetDir: targetDir } });
  },
  run: function (fullName) { return req('/run', { method: 'POST', body: { fullName: fullName } }); },
  stats: function () { return req('/stats'); },
  trends: function () { return req('/trends'); },
  sources: function () { return req('/sources'); },
  aihot: function (what, opts) {
    const params = new URLSearchParams();
    if (what) params.set('what', what);
    const o = opts || {};
    if (o.date) params.set('date', o.date);
    if (o.id) params.set('id', o.id);
    const q = params.toString();
    return req('/aihot' + (q ? '?' + q : ''));
  },
  getKeywords: function () { return req('/keywords'); },
  saveKeywords: function (body) { return req('/keywords', { method: 'POST', body: body }); },

  // 领域配置（domains.json）与同义词表（synonyms.json）
  domains: function () { return req('/domains'); },
  addDomain: function (body) { return req('/domains', { method: 'POST', body: body }); },
  updateDomain: function (id, body) { return req('/domains/' + encodeURIComponent(id), { method: 'PATCH', body: body }); },
  removeDomain: function (id) { return req('/domains/' + encodeURIComponent(id), { method: 'DELETE' }); },
  addDomainKeyword: function (id, body) { return req('/domains/' + encodeURIComponent(id) + '/keywords', { method: 'POST', body: body }); },
  removeDomainKeyword: function (id, q) { return req('/domains/' + encodeURIComponent(id) + '/keywords?q=' + encodeURIComponent(q), { method: 'DELETE' }); },
  updateDomainKeyword: function (id, body) { return req('/domains/' + encodeURIComponent(id) + '/keywords', { method: 'PATCH', body: body }); },
  /** 批量添加关键词（试采「确认启用」用）：{ items: [{q, sort, perPage}] } → { added, skipped, failed, keywords } */
  addDomainKeywordsBatch: function (id, items) {
    return req('/domains/' + encodeURIComponent(id) + '/keywords/batch', { method: 'POST', body: { items: items } });
  },
  domainPatterns: function () { return req('/domains/meta/patterns'); },
  classifyPreview: function (body) { return req('/domains/classify', { method: 'POST', body: body }); },

  /**
   * 立即试采：只跑这个领域的 1-2 个关键词，30 秒硬超时。
   * 传 id 走已保存的领域；传 draft（{name, keywords, classify...}）可以直接试采还没保存的草稿。
   * 返回 { domain, keywords, items[], timedOut, elapsedMs, errors[], note, fromRoots, droppedChinese }
   */
  trialCollect: function (idOrDraft, opts) {
    const o = opts || {};
    const body = { limit: o.limit || 2 };
    if (idOrDraft && typeof idOrDraft === 'object') body.draft = idOrDraft;
    const id = typeof idOrDraft === 'string' ? idOrDraft : (idOrDraft && idOrDraft.id) || '';
    // 草稿没有 id 时用占位 id，后端会以 body.draft 为准
    return req('/domains/' + encodeURIComponent(id || '_draft') + '/trial', { method: 'POST', body: body });
  },

  /** 采集诊断：这个领域为什么采不到内容（6 个断点，用人话说明） */
  diagnoseDomain: function (id) { return req('/domains/' + encodeURIComponent(id) + '/diagnose'); },

  /** 关键词效果统计：{ empty, total, summary, items[] }。empty=true 是正常状态（还没采集过） */
  keywordEffectiveness: function () { return req('/keywords/effectiveness'); },

  /** AI 扩展关键词；无 Key 时返回词根表候选（不是错误） */
  aiExpandKeywords: function (body) { return req('/keywords/ai-expand', { method: 'POST', body: body || {} }); },

  synonyms: function () { return req('/synonyms'); },
  saveSynonyms: function (body) { return req('/synonyms', { method: 'PUT', body: body }); },

  /* ---------- 资讯源（config/feeds.json） ---------- */
  /** 列出所有源 + 健康度 + 领域名查表 */
  feeds: function () { return req('/feeds'); },
  addFeed: function (body) { return req('/feeds', { method: 'POST', body: body }); },
  updateFeed: function (id, body) { return req('/feeds/' + encodeURIComponent(id), { method: 'PATCH', body: body }); },
  removeFeed: function (id) { return req('/feeds/' + encodeURIComponent(id), { method: 'DELETE' }); },
  /** 给一个网址自动发现 RSS/Atom；返回 { ok, candidates: [{url,title,type}], reason, advice } */
  discoverFeed: function (target) { return req('/feeds/discover', { method: 'POST', body: { url: target } }); },
  /** 立即测试单个源能不能拉通 */
  testFeed: function (id) { return req('/feeds/' + encodeURIComponent(id) + '/test', { method: 'POST', body: {} }); },
  /** 把内置源恢复到出厂默认（名称 / 归属领域 / 上限），保留用户的启用禁用选择 */
  restoreFeeds: function () { return req('/feeds/restore', { method: 'POST', body: {} }); },
  /** 健康度总览：{ total, enabled, ok, failing, unknown, disabled, statusOf } */
  feedHealth: function () { return req('/feeds/health'); },
  /** 批量重新验证（「重新验证全部」）：{ total, ok, failing, results[], overview } */
  verifyAllFeeds: function (body) { return req('/feeds/verify-all', { method: 'POST', body: body || {} }); },

  /* ---------- 每日简报 ---------- */
  /** 不带 date：返回 { dates, latest, today, aiReady, digest } */
  digestIndex: function () { return req('/digest'); },
  /** 带 date：取某天日报（没有时后端按需生成） */
  digest: function (date) { return req('/digest' + (date ? '?date=' + encodeURIComponent(date) : '')); },
  generateDigest: function (body) { return req('/digest/generate', { method: 'POST', body: body || {} }); },
  digestAiMaterial: function (date) { return req('/digest/ai-material' + (date ? '?date=' + encodeURIComponent(date) : '')); },
  saveAiDigest: function (body) { return req('/digest/save-ai', { method: 'POST', body: body || {} }); },

  /* ---------- 领域推荐源（config/domain-feeds.json） ---------- */
  /**
   * 给某个领域推荐订阅源。
   * 传已保存领域的 id；传草稿时用 name/desc 查询（向导里还没保存也能看推荐）。
   * 返回 { domain, matched, matchedBy, feeds[], message, verifiedAt }
   */
  suggestedFeeds: function (id, draft) {
    let u = '/domains/' + encodeURIComponent(id || '_draft') + '/suggested-feeds';
    if (draft && draft.name) {
      u += '?name=' + encodeURIComponent(draft.name)
        + (draft.desc ? '&desc=' + encodeURIComponent(draft.desc) : '');
    }
    return req(u);
  },
  /** 把勾选的推荐源批量订阅到该领域：{ urls: [...] } → { added, skipped, failed, feeds[] } */
  applySuggestedFeeds: function (id, urls) {
    return req('/domains/' + encodeURIComponent(id) + '/feeds/apply', { method: 'POST', body: { urls: urls } });
  },
  /** 重新验证推荐源配置里所有源的可用性（维护用，防配置腐烂） */
  verifyDomainFeeds: function (body) { return req('/domain-feeds/verify', { method: 'POST', body: body || {} }); },
  domainFeeds: function () { return req('/domain-feeds'); },
  /**
   * 相近领域借源（Round 5 空态第 ② 步）。
   * 传已保存领域 id，或草稿的 name/desc。
   * 返回 { matched, family, familyLabel, hint, items:[{domain,label,feeds[],why}] }
   */
  relatedDomains: function (draft) {
    const d = draft || {};
    let u = '/domains/related?';
    if (d.id) u += 'id=' + encodeURIComponent(d.id);
    else u += 'name=' + encodeURIComponent(d.name || '');
    if (d.desc) u += '&desc=' + encodeURIComponent(d.desc);
    return req(u);
  },

  /* ---------- HN 搜索词派生 ---------- */
  hnQueries: function (limit) { return req('/hn/queries' + (limit ? '?limit=' + limit : '')); },

  /* ---------- 我的工作台 ---------- */
  workbench: function () { return req('/workbench'); },
  saveWorkbench: function (body) { return req('/workbench', { method: 'PUT', body: body }); },
  resetWorkbench: function () { return req('/workbench/reset', { method: 'POST', body: {} }); },
  exportBackup: function () { return req('/workbench/backup'); },
  restoreBackup: function (body) { return req('/workbench/restore', { method: 'POST', body: body }); },
  mcpStatus: function () { return req('/workbench/mcp-status'); },
  setupMcp: function () { return req('/workbench/setup-mcp', { method: 'POST', body: {} }); },
  routineStatus: function () { return req('/workbench/routine'); },
  runRoutine: function (force) { return req('/workbench/routine', { method: 'POST', body: force ? { force: true } : {} }); },
  oneShotSetup: function () { return req('/workbench/one-shot', { method: 'POST', body: {} }); },

  /* ---------- 我的文件 ---------- */
  workfiles: function (dir) { return req('/workfiles' + (dir ? '?dir=' + encodeURIComponent(dir) : '')); },
  workfileAction: function (body) { return req('/workfiles', { method: 'POST', body: body }); },
  workfileContent: function (p) { return req('/workfiles/content?path=' + encodeURIComponent(p)); },
  workfileOpen: function (p) { return req('/workfiles/open', { method: 'POST', body: { path: p } }); },
  workfileDownloadUrl: function (p) { return '/api/workfiles/download?path=' + encodeURIComponent(p); }
};

export function watchJob(jobId, onEvent, onEnd) {
  const es = new EventSource(BASE + '/jobs/' + encodeURIComponent(jobId) + '/events');
  let ended = false;
  let closedManually = false;
  let result = null;
  es.onmessage = function (e) {
    if (e.data === '[DONE]') {
      es.close();
      if (!ended) {
        ended = true;
        if (onEnd) onEnd(result || { ok: false, error: '任务异常结束，未收到完成标记' });
      }
      return;
    }
    try {
      const data = JSON.parse(e.data);
      // 服务端最后一帧是 { phase:'end', ok, error }，随后才是 [DONE]：
      // 解析它作为回调结果，但不要当成普通日志塞进 onEvent（它没有 message）
      if (data && data.phase === 'end' && typeof data.ok === 'boolean') {
        result = { ok: data.ok, error: data.error || null };
        return;
      }
      onEvent(data);
    } catch (err) { /* 忽略坏帧 */ }
  };
  es.onerror = function () {
    es.close();
    if (!ended && !closedManually) {
      ended = true;
      if (onEnd) onEnd(result || { ok: false, error: '任务连接中断，请稍候在「任务」页查看结果' });
    }
  };
  return function () { closedManually = true; es.close(); };
}

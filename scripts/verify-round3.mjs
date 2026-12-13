// Round 3 回归验证：资讯源 CRUD + 日报双路径 + HN 搜索
// 用法：node scripts/verify-round3.mjs
//
// 覆盖本轮的三条硬性约束：
//   1. 零 Key 全链路可用：RSS CRUD、feed 发现、日报模板路径都不依赖 AI
//   2. AI 失败不中断：日报在 AI 不可达 / 返回垃圾时必须有兜底产物
//   3. 不破坏既有回归：sources.json 的 rss 数组仍能兜底推导
//
// 本脚本**不联网**（feed 发现只测纯函数），所以可以随时跑。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name);
    console.log('  ✗ ' + name + (extra != null ? '  → ' + String(extra).slice(0, 300) : ''));
  }
}
function section(t) { console.log('\n' + t + '\n' + '─'.repeat(60)); }

const FEEDS_FILE = path.join(ROOT, 'config', 'feeds.json');
const SOURCES_FILE = path.join(ROOT, 'config', 'sources.json');
const DIGEST_DIR = path.join(ROOT, 'data', 'digest');
const AI_FILE = path.join(ROOT, 'config', 'ai.json');

/* ---------- 备份 / 恢复：脚本不能污染用户配置 ---------- */
const backups = new Map();
function backup(file) {
  if (fs.existsSync(file) && !backups.has(file)) backups.set(file, fs.readFileSync(file));
}
function restoreAll() {
  for (const [file, buf] of backups) {
    try { fs.writeFileSync(file, buf); } catch { /* 忽略 */ }
  }
}
backup(FEEDS_FILE);
backup(SOURCES_FILE);
backup(AI_FILE);

/** 每个用例重新 import 一份干净模块，避免 mtime 缓存互相干扰 */
async function fresh(rel) {
  const abs = new URL('../' + rel.replace(/^\.\//, ''), import.meta.url).href;
  return import(abs + '?t=' + Date.now() + Math.random());
}

const S = await fresh('./src/lib/sources.js');
const F = await fresh('./src/lib/feeds.js');
const DG = await fresh('./src/lib/digest.js');
const D = await fresh('./src/lib/domains.js');

try {
  /* ================= 1. 资讯源：迁移与兜底 ================= */
  section('1. 资讯源配置：迁移 / 兜底 / 永不抛异常');

  const legacy = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
  const legacyRss = Array.isArray(legacy.rss) ? legacy.rss : [];

  const cfg0 = S.loadFeeds();
  ok('loadFeeds() 返回 feeds 数组', Array.isArray(cfg0.feeds) && cfg0.feeds.length > 0);
  ok('version 为 1', cfg0.version === 1);
  ok('sources.json 的 rss 源全部迁入（数量一致）',
    cfg0.feeds.filter((f) => f.builtin).length === legacyRss.length,
    cfg0.feeds.length + ' vs ' + legacyRss.length);
  // 注意：不能写成 filter(...).every(...)——如果一个 builtin 都没有，
  // filter 得空数组，[].every() 恒为 true，这条断言就永远绿（恒真断言）。
  // 必须先断言「确实存在内置源」，再断言它们都标了 builtin。
  const builtinFeeds = cfg0.feeds.filter((f) => f.builtin);
  ok('确实存在内置源（防止后续 every 恒真）', builtinFeeds.length > 0, String(builtinFeeds.length));
  ok('内置源都标 builtin: true',
    builtinFeeds.length > 0 && builtinFeeds.every((f) => f.builtin === true));
  ok('每个源都有健康度字段', cfg0.feeds.every((f) => f.health && typeof f.health.consecutiveFailures === 'number'));
  ok('每个源都有 limit 默认值', cfg0.feeds.every((f) => Number.isFinite(f.limit) && f.limit > 0));

  // 删掉 feeds.json → 必须能从 sources.json 重建
  fs.rmSync(FEEDS_FILE, { force: true });
  const rebuilt = S.loadFeeds();
  ok('删除 feeds.json 后自动从 sources.json 重建', fs.existsSync(FEEDS_FILE) && rebuilt.feeds.length === legacyRss.length);

  // 损坏文件不抛异常
  fs.writeFileSync(FEEDS_FILE, '{ 这不是合法 JSON ');
  let crashed = false;
  let broken = null;
  try { broken = S.loadFeeds(); } catch { crashed = true; }
  ok('feeds.json 损坏时不抛异常', !crashed);
  ok('损坏时退回从 sources.json 推导', !crashed && broken && broken.feeds.length === legacyRss.length);

  // 结构非法（没有 feeds 字段）
  fs.writeFileSync(FEEDS_FILE, JSON.stringify({ foo: 1 }));
  ok('结构非法时退回从 sources.json 推导', S.loadFeeds().feeds.length === legacyRss.length);

  // 空数组是合法状态（用户删光了），不能被「重建」回 14 个
  fs.writeFileSync(FEEDS_FILE, JSON.stringify({ version: 1, feeds: [] }));
  ok('用户清空（feeds: []）时尊重空配置，不强行重建', S.loadFeeds().feeds.length === 0);

  // 恢复
  if (backups.has(FEEDS_FILE)) fs.writeFileSync(FEEDS_FILE, backups.get(FEEDS_FILE));

  /* ================= 2. URL 规范化与安全边界 ================= */
  section('2. URL 规范化：补协议 / 拒绝非 http');

  ok('裸域名补 https', S.normalizeFeedUrl('sspai.com/feed') === 'https://sspai.com/feed');
  ok('已是 https 的原样返回', S.normalizeFeedUrl('https://a.com/feed') === 'https://a.com/feed');
  ok('拒绝 javascript: 伪协议', S.normalizeFeedUrl('javascript:alert(1)') === '');
  ok('拒绝 file:// 协议', S.normalizeFeedUrl('file:///etc/passwd') === '');
  ok('拒绝 ftp:// 协议', S.normalizeFeedUrl('ftp://a.com/feed') === '');
  ok('拒绝空串', S.normalizeFeedUrl('') === '');
  ok('拒绝没有点的主机名', S.normalizeFeedUrl('localhost') === '');

  /* ================= 3. feed 识别（纯函数） ================= */
  section('3. feed 识别：内容嗅探 / HTML 解析 / 常见路径');

  ok('RSS 内容识别为 feed', S.looksLikeFeed('<?xml version="1.0"?><rss version="2.0"><channel>'));
  ok('Atom 内容识别为 feed', S.looksLikeFeed('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">'));
  ok('裸 <rss> 无声明也能识别', S.looksLikeFeed('<rss version="2.0">'));
  ok('HTML 不被误判为 feed', !S.looksLikeFeed('<!DOCTYPE html><html><head>'));
  ok('<?xml 但根元素不是 rss/feed 时不误判',
    !S.looksLikeFeed('<?xml version="1.0"?><sitemapindex><sitemap></sitemap></sitemapindex>'));

  const html = '<html><head><title>我的博客</title>'
    + '<link rel="alternate" type="application/rss+xml" title="RSS" href="/feed.xml">'
    + '<link rel="alternate" type="application/atom+xml" href="https://x.test/atom.xml">'
    + '<link rel="stylesheet" href="/a.css">'
    + '<link rel="alternate" type="application/json" href="/feed.json">'
    + '</head></html>';
  const links = S.extractFeedLinks(html, 'https://x.test/blog/');
  ok('从 <link rel=alternate> 找到 RSS', links.some((l) => l.url === 'https://x.test/feed.xml'));
  ok('相对路径被补成绝对地址', links.some((l) => l.url === 'https://x.test/feed.xml'));
  ok('找到 Atom 类型', links.some((l) => l.type === 'atom'));
  ok('不把 stylesheet 当 feed', !links.some((l) => /a\.css/.test(l.url)));
  ok('不把 application/json 当 feed', !links.some((l) => /feed\.json/.test(l.url)));
  ok('同一地址不重复返回', new Set(links.map((l) => l.url)).size === links.length);

  const probes = S.commonPathCandidates('https://x.test/blog/post/1');
  ok('常见路径覆盖 /feed', probes.some((p) => p.url === 'https://x.test/feed'));
  ok('常见路径覆盖 /rss', probes.some((p) => p.url === 'https://x.test/rss'));
  ok('常见路径覆盖 /feed.xml', probes.some((p) => p.url === 'https://x.test/feed.xml'));
  ok('常见路径覆盖 /atom.xml', probes.some((p) => p.url === 'https://x.test/atom.xml'));
  ok('常见路径覆盖 /index.xml', probes.some((p) => p.url === 'https://x.test/index.xml'));
  ok('常见路径覆盖 /rss.xml', probes.some((p) => p.url === 'https://x.test/rss.xml'));
  ok('常见路径探测到 origin 层（不带子路径）',
    probes.every((p) => p.url.startsWith('https://x.test/')));

  /* ================= 4. 失败原因必须具体 ================= */
  section('4. 失败原因：必须是具体原因，不是笼统的「失败」');

  const cases = [
    ['HTTP 404', /不存在|404/],
    ['HTTP 403', /拒绝|403/],
    ['HTTP 429', /限流|429/],
    ['HTTP 500', /服务器|500/],
    ['getaddrinfo ENOTFOUND x.test', /域名解析|找不到/],
    ['connect ECONNREFUSED 1.2.3.4:80', /拒绝/],
    ['The operation was aborted due to timeout', /超时/],
    ['fetch failed', /连不上|网络/],
  ];
  for (const [input, re] of cases) {
    const ex = S.explainFetchError(input);
    ok('「' + input.slice(0, 34) + '」给出具体原因', re.test(ex.reason), ex.reason);
    ok('「' + input.slice(0, 34) + '」附带下一步建议', typeof ex.advice === 'string' && ex.advice.length > 6);
  }

  // Node fetch 把真实原因藏在 err.cause 里，必须解包
  const wrapped = Object.assign(new Error('fetch failed'), {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND nope.test'), { code: 'ENOTFOUND', hostname: 'nope.test' }),
  });
  const flat = S.explainFetchError(wrapped);
  ok('★解开 err.cause 拿到真实原因（不是只显示 fetch failed）',
    /域名解析/.test(flat.reason), flat.reason);

  /* ================= 5. CRUD ================= */
  section('5. 资讯源 CRUD');

  const baseCount = S.loadFeeds().feeds.length;
  const added = S.addFeed({ name: '测试源', url: 'https://example.com/feed.xml', domain: 'tech' });
  ok('新增返回完整对象', !!added.id && added.name === '测试源');
  ok('新增源 builtin=false', added.builtin === false);
  ok('新增后总数 +1', S.loadFeeds().feeds.length === baseCount + 1);
  ok('新增源默认启用', added.enabled === true);

  let dupErr = '';
  try { S.addFeed({ name: '重复', url: 'https://example.com/feed.xml' }); } catch (e) { dupErr = e.message; }
  ok('重复 URL 被拒绝', /已经添加过/.test(dupErr), dupErr);

  const upd = S.updateFeed(added.id, { enabled: false, name: '改名了' });
  ok('PATCH 能改名称', upd.name === '改名了');
  ok('PATCH 能改启用状态', upd.enabled === false);
  ok('PATCH 后 id 不变', upd.id === added.id);
  ok('禁用后不在启用列表里', S.listEnabledFeeds().every((f) => f.id !== added.id));

  let badUrlErr = '';
  try { S.updateFeed(added.id, { url: 'not a url at all' }); } catch (e) { badUrlErr = e.message; }
  ok('PATCH 非法 URL 被拒绝', /不合法/.test(badUrlErr), badUrlErr);

  const builtin = S.loadFeeds().feeds.find((f) => f.builtin);
  let delErr = '';
  try { S.removeFeed(builtin.id); } catch (e) { delErr = e.message; }
  ok('★内置源删除被拒绝', /不能删除/.test(delErr), delErr);
  ok('拒绝后内置源仍在', !!S.getFeed(builtin.id));

  const builtinUpd = S.updateFeed(builtin.id, { enabled: false });
  ok('内置源可以禁用', builtinUpd.enabled === false);
  ok('内置源禁用后 builtin 标记仍在', builtinUpd.builtin === true);
  S.updateFeed(builtin.id, { enabled: true });

  /* --- C5：内置源 URL 必须锁定，否则「只能禁用不能删除」的保护形同虚设 --- */
  const originalUrl = builtin.url;
  let urlLockErr = '';
  try { S.updateFeed(builtin.id, { url: 'https://example.com/hijacked.xml' }); } catch (e) { urlLockErr = e.message; }
  ok('★★内置源不能修改 URL（C5）', /不能修改地址/.test(urlLockErr), urlLockErr || '(未被拒绝)');
  ok('★被拒后 URL 未被改动', S.getFeed(builtin.id).url === originalUrl, S.getFeed(builtin.id).url);
  const renamed = S.updateFeed(builtin.id, { name: '被改名的内置源' });
  ok('内置源可以改名', renamed.name === '被改名的内置源');
  ok('改名不影响 builtin 标记', renamed.builtin === true);

  // 方案 B：恢复默认必须能还原名称，但保留用户的禁用选择
  S.updateFeed(builtin.id, { enabled: false });
  const restoreRes = S.restoreBuiltinFeeds();
  const afterRestore = S.getFeed(builtin.id);
  ok('★★恢复默认把内置源名称还原（C5 方案 B）',
    afterRestore.name === builtin.name, afterRestore.name + ' vs ' + builtin.name);
  ok('★恢复默认保留用户的禁用选择', afterRestore.enabled === false);
  ok('恢复默认不删除用户自建源', (function () {
    const c = S.addFeed({ name: '自建源', url: 'https://example.com/mine.xml' });
    const r = S.restoreBuiltinFeeds();
    const still = S.getFeed(c.id);
    S.removeFeed(c.id);
    return r.feeds.some((f) => f.id === c.id) && !!still;
  })());
  ok('恢复默认返回改动计数', typeof restoreRes.restored === 'number' && typeof restoreRes.added === 'number');
  S.updateFeed(builtin.id, { enabled: true });

  S.removeFeed(added.id);
  ok('删除自定义源成功', S.loadFeeds().feeds.length === baseCount);
  ok('删除后 getFeed 返回 null', S.getFeed(added.id) === null);

  let notFoundErr = '';
  try { S.removeFeed('f-does-not-exist'); } catch (e) { notFoundErr = e.message; }
  ok('删除不存在的源给出明确错误', /不存在/.test(notFoundErr), notFoundErr);

  // PATCH 不能篡改 id / builtin
  const custom = S.addFeed({ name: 'X', url: 'https://example.com/x.xml' });
  const hacked = S.updateFeed(custom.id, { id: 'f-hacked', builtin: true });
  ok('★PATCH 不能篡改 id', hacked.id === custom.id, hacked.id);
  ok('★PATCH 不能把自定义源标成 builtin', hacked.builtin === false);
  S.removeFeed(custom.id);

  /* ================= 5.5 全禁用必须被尊重（C1） ================= */
  section('5.5 全禁用：用户的关闭意图必须被尊重（C1）');

  // 这是 PM 实测出的 P0：14 个源全设 enabled:false 后，collectRSS 仍抓回 201 条。
  // 根因是把「enabled 为空」误判成「配置读不到」，于是回退到 sources.json 的 14 个源。
  // 断言方式：真调 collectRSS，看它到底请求了几个源（不联网也能验证——
  // 全禁用时它必须在发起任何 HTTP 之前就返回空）。
  const feedsBeforeDisable = S.loadFeeds().feeds.map(function (f) {
    return { id: f.id, enabled: f.enabled };
  });
  const allDisabled = S.loadFeeds();
  allDisabled.feeds.forEach(function (f) { f.enabled = false; });
  S.saveFeeds(allDisabled);

  const cfgFile = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
  const rssResult = await F.collectRSS(cfgFile);
  ok('★★全部禁用时 collectRSS 返回 0 条（C1 核心断言）',
    rssResult.items.length === 0, '抓到 ' + rssResult.items.length + ' 条');
  ok('★全部禁用时 feedStats 为空（没有请求任何源）',
    rssResult.feedStats.length === 0, 'feedStats=' + rssResult.feedStats.length);
  ok('全部禁用时不产生错误（这不是失败，是用户的选择）',
    rssResult.errors.length === 0, JSON.stringify(rssResult.errors));

  // 只启用一个源时，只该请求那一个
  const oneEnabled = S.loadFeeds();
  oneEnabled.feeds.forEach(function (f, i) { f.enabled = i === 0; });
  S.saveFeeds(oneEnabled);
  const oneEnabledDetail = S.loadFeedsDetailed();
  ok('★只启用 1 个源时，启用列表只有 1 个',
    oneEnabledDetail.feeds.filter(function (f) { return f.enabled !== false; }).length === 1);

  // 区分「配置存在但全禁用」与「配置不存在」——两者行为必须不同
  ok('★配置存在时 _source === "file"', S.loadFeedsDetailed()._source === 'file',
    S.loadFeedsDetailed()._source);
  const cfgExistedSnapshot = fs.readFileSync(FEEDS_FILE);
  fs.rmSync(FEEDS_FILE, { force: true });
  const missingDetail = S.loadFeedsDetailed();
  ok('★★配置不存在时 _source === "legacy"（该兜底）',
    missingDetail._source === 'legacy', missingDetail._source);
  ok('★配置不存在时从 sources.json 兜底出源',
    missingDetail.feeds.length === legacyRss.length, String(missingDetail.feeds.length));
  fs.writeFileSync(FEEDS_FILE, cfgExistedSnapshot);

  // 恢复原来的启用状态
  const restoredEnabled = S.loadFeeds();
  restoredEnabled.feeds.forEach(function (f) {
    const before = feedsBeforeDisable.find(function (x) { return x.id === f.id; });
    if (before) f.enabled = before.enabled;
  });
  S.saveFeeds(restoredEnabled);
  ok('测试后启用状态已还原',
    S.loadFeeds().feeds.filter(function (f) { return f.enabled !== false; }).length
    === feedsBeforeDisable.filter(function (f) { return f.enabled !== false; }).length);

  /* ================= 6. 健康度回写 ================= */
  section('6. 健康度回写');
  const f6 = S.addFeed({ name: '健康度测试', url: 'https://example.com/h.xml' });
  S.recordFeedHealth([{ id: f6.id, ok: true, itemCount: 12 }]);
  let h = S.getFeed(f6.id).health;
  ok('成功回写 lastStatus=ok', h.lastStatus === 'ok');
  ok('成功回写 itemCount', h.itemCount === 12);
  ok('成功回写失败计数归零', h.consecutiveFailures === 0);
  ok('成功回写 lastFetchAt 非空', !!h.lastFetchAt);

  S.recordFeedHealth([{ id: f6.id, ok: false, error: 'HTTP 500' }]);
  h = S.getFeed(f6.id).health;
  ok('失败回写 lastStatus=error', h.lastStatus === 'error');
  ok('失败回写错误原因', /500/.test(h.lastError));
  ok('失败累计 consecutiveFailures=1', h.consecutiveFailures === 1);
  S.recordFeedHealth([{ id: f6.id, ok: false, error: 'HTTP 500' }]);
  ok('再失败一次累计到 2', S.getFeed(f6.id).health.consecutiveFailures === 2);
  S.recordFeedHealth([{ id: f6.id, ok: true, itemCount: 3 }]);
  ok('恢复成功后失败计数清零', S.getFeed(f6.id).health.consecutiveFailures === 0);

  ok('回写未知 id 不抛异常', (function () {
    try { S.recordFeedHealth([{ id: 'f-nope', ok: true }]); return true; } catch { return false; }
  })());
  ok('回写空数组不抛异常', (function () {
    try { S.recordFeedHealth([]); return true; } catch { return false; }
  })());
  S.removeFeed(f6.id);

  /* ================= 7. HN 搜索词派生 ================= */
  section('7. HN 搜索词：从领域派生');

  const domainsCfg = D.loadDomains();
  const q8 = F.deriveHNQueries(domainsCfg, 8);
  ok('能派生出搜索词', q8.length > 0);
  ok('不超过请求的上限', q8.length <= 8);
  ok('每条都有 q 字段', q8.every((x) => x && typeof x.q === 'string' && x.q.trim()));
  ok('每条都有 domain 字段', q8.every((x) => typeof x.domain === 'string'));
  ok('★不含中文词（HN 标题几乎全英文）', q8.every((x) => !/[\u4e00-\u9fff]/.test(x.q)));
  ok('★不重复', new Set(q8.map((x) => x.q.toLowerCase())).size === q8.length);
  ok('★领域名（en 字段）没被拿去搜（那是界面标签，搜不到东西）',
    !q8.some((x) => /^(AI Frontier|Dev Tools|Buzz|Slides|Productivity|New Tech)$/i.test(x.q)),
    q8.map((x) => x.q).join(','));

  // 轮转：多个领域都要有代表，不能一个领域占满
  const q4 = F.deriveHNQueries(domainsCfg, 4);
  ok('★按领域轮转取词（4 个位置覆盖 ≥3 个领域）',
    new Set(q4.map((x) => x.domain)).size >= 3, JSON.stringify(q4));

  /* --- C2 回归：词数上限不能饿死排在后面的领域 --- */
  // 这条是 PM 实测出的缺陷：searchQueryCount=6 而启用领域 8 个，
  // 于是 hot / tech / 用户自建领域永远轮不到，mode:"both" 的存在理由失效。
  // 断言必须用**生产参数**（配置里的 6），不能用 12 —— 用 12 会让缺陷重新藏起来。
  const PROD_COUNT = 6; // 与 config/sources.json 的 hn.searchQueryCount 一致
  const resolved6 = F.resolveHNQueryCount(domainsCfg, PROD_COUNT);
  ok('★生产参数下 resolvedCount 不小于「有英文词的启用领域数」',
    resolved6 >= domainsCfg.domains.filter((d) => d.enabled !== false
      && (d.classify && d.classify.strong || []).some((w) => /^[a-z][a-z0-9 .+#-]{2,}$/i.test(String(w || '').trim()))).length - 1,
    'resolved=' + resolved6);

  const qProd = F.deriveHNQueries(domainsCfg, PROD_COUNT);
  const covered = new Set(qProd.map((x) => x.domain));
  const enabledWithWords = domainsCfg.domains.filter((d) => d.enabled !== false
    && Array.isArray(d.classify && d.classify.strong)
    && d.classify.strong.some((w) => /^[a-z][a-z0-9 .+#-]{2,}$/i.test(String(w || '').trim())
      && String(w).trim().split(/\s+/).length <= 2));
  ok('★★生产参数 6 下，每个「有英文词的启用领域」都被覆盖（C2 核心断言）',
    enabledWithWords.every((d) => covered.has(d.id)),
    '覆盖 ' + [...covered].join(',') + ' / 应有 ' + enabledWithWords.map((d) => d.id).join(','));
  ok('★生产参数 6 下覆盖的领域数 ≥ 6（不是只覆盖前几个）',
    covered.size >= 6, String(covered.size));

  // 用户自建领域也要能进 HN 搜索——同样用生产参数 6
  const userDom = D.addDomain({
    name: '岩土工程', en: 'Geotech', icon: '🏗️', color: '#8a7a5c',
    keywords: [],
    classify: { strong: ['geotechnical', 'slope stability', 'tunneling'], weak: ['土工'] },
    exclude: [], minScore: 1.5, quota: { article: 6, repo: 8 },
  });
  // ★ 用生产参数 6（不是 12）：PM 指出用 12 等于用非生产参数回避了真实缺陷
  const qUser = F.deriveHNQueries(D.loadDomains(), PROD_COUNT);
  ok('★★生产参数 6 下用户自建领域能进入 HN 搜索词（C2 验收标准）',
    qUser.some((x) => x.domain === userDom.id),
    '覆盖 ' + JSON.stringify(qUser.map((x) => x.domain)));
  ok('用户领域的英文词被选中',
    qUser.some((x) => /geotechnical|slope stability|tunneling/i.test(x.q)),
    qUser.map((x) => x.q).join(','));
  ok('★生产参数 6 下 resolvedCount 因新领域而放大',
    F.resolveHNQueryCount(D.loadDomains(), PROD_COUNT) > PROD_COUNT,
    String(F.resolveHNQueryCount(D.loadDomains(), PROD_COUNT)));
  D.removeDomain(userDom.id);
  ok('临时领域已清理', !D.loadDomains().domains.some((d) => d.id === userDom.id));

  ok('领域全禁用时返回空数组而不是崩溃', (function () {
    try { return Array.isArray(F.deriveHNQueries({ domains: [] }, 6)); } catch { return false; }
  })());
  ok('传入 null 不抛异常', (function () {
    try { return Array.isArray(F.deriveHNQueries(null, 6)); } catch { return false; }
  })());

  /* ================= 8. HN 采集模式 ================= */
  section('8. HN 采集：mode 向后兼容（不联网，只验配置解析）');

  const src = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'feeds.js'), 'utf8');
  ok('collectHN 支持 mode: "top"', /mode === 'top' \|\| mode === 'both'/.test(src));
  ok('collectHN 支持 mode: "search"', /mode === 'search' \|\| mode === 'both'/.test(src));
  ok('默认模式是 top（老配置不迁移也能跑）', /opt\.mode \|\| hn\.mode \|\| 'top'/.test(src));
  ok('★Algolia 排序走路径而不是 sortBy 参数（sortBy 会被 400 拒绝）',
    !/sortBy=' \+ sortBy/.test(src) && /search_by_date/.test(src));
  ok('搜索带时间窗过滤', /created_at_i>/.test(src));
  ok('搜索带 points 门槛', /points>=/.test(src));
  ok('结果按 points 排序', /b\.points \|\| 0\) - \(a\.points \|\| 0\)/.test(src));
  ok('hn 节点缺失时保持原行为（不发请求）', /if \(!hn \|\| hn\.enabled === false\)/.test(src));

  /* ================= 9. 日报：结构 ================= */
  section('9. 日报：结构与字段');

  // 【合成数据】下面这批条目是手工构造的，不是真实采集结果。
  // 域名统一用 *.test（保留域名，永不会真的被解析），数字也是编的。
  // 目的：验证「给定这批输入，日报的挑选 / 排序 / why 拼装 / 统计」这些**行为**是否正确。
  // 真实数据的日报质量另见第 12 节（读 data/history 的真实历史数据）。
  const fakeItems = [
    { id: 'a1', kind: 'repo', module: 'ai', title: 'fast-llm', url: 'https://g.test/a', stars: 5000, starVelocity: 100, language: 'Python', score: 0.9, importance: 'top', importanceSignals: ['星速爆发'] },
    { id: 'a2', kind: 'repo', module: 'ai', title: 'agent-kit', url: 'https://g.test/b', stars: 800, starVelocity: 10, language: 'Go', score: 0.6, importance: 'normal', importanceSignals: [] },
    { id: 'a3', kind: 'article', module: 'ai', title: '模型监管新进展', url: 'https://n.test/c', points: 400, comments: 120, source: 'Hacker News', score: 0.85, importance: 'high', importanceSignals: ['高热度'] },
    { id: 'a4', kind: 'article', module: 'hot', title: '某热点新闻', url: 'https://n.test/d', points: 90, comments: 5, source: 'IT之家', score: 0.5, importance: 'normal', importanceSignals: [] },
    { id: 'a5', kind: 'repo', module: 'hot', title: 'hot-repo', url: 'https://g.test/e', stars: 100, score: 0.4, importance: 'normal', importanceSignals: [] },
  ];
  // 【合成数据】领域配置也是手工构造的（只留 2 个领域，便于断言顺序与配额）
  const modulesCfg = { order: ['ai', 'hot'], modules: { ai: { name: 'AI 前沿' }, hot: { name: '互联网热点' } } };

  const tpl = DG.buildTemplateDigest({ date: '2026-01-01', items: fakeItems, modulesConfig: modulesCfg, topN: 3 });
  ok('★模板日报 generatedBy=template', tpl.generatedBy === 'template');
  ok('有导语', typeof tpl.lead === 'string' && tpl.lead.length > 10, tpl.lead);
  ok('导语包含总条数', /5 条/.test(tpl.lead), tpl.lead);
  ok('有分节', Array.isArray(tpl.sections) && tpl.sections.length === 2);
  ok('分节按 order 排序（ai 在前）', tpl.sections[0].domain === 'ai', tpl.sections.map((s) => s.domain).join(','));
  ok('分节带中文标题', tpl.sections[0].title === 'AI 前沿');
  ok('分节 count 是该领域总数', tpl.sections[0].count === 3, String(tpl.sections[0].count));
  ok('每节条数不超过 topN', tpl.sections.every((s) => s.items.length <= 3));
  ok('每条都有 title / url / why',
    tpl.sections.every((s) => s.items.every((i) => i.title && i.url && i.why)));
  ok('★why 不为空（兜底不是残废）', tpl.sections.every((s) => s.items.every((i) => i.why.length >= 4)));
  ok('why 用了 importanceSignals（星速爆发）',
    tpl.sections[0].items[0].why.includes('星速爆发'), tpl.sections[0].items[0].why);
  ok('why 带了真实星数', /★/.test(tpl.sections[0].items[0].why), tpl.sections[0].items[0].why);
  ok('stats.total 正确', tpl.stats.total === 5);
  ok('stats.repos 正确', tpl.stats.repos === 3);
  ok('stats.articles 正确', tpl.stats.articles === 2);

  // 空数据：不是空列表，而是引导
  const empty = DG.buildTemplateDigest({ date: '2026-01-01', items: [], modulesConfig: modulesCfg });
  ok('★空数据时导语是引导而不是空串', empty.lead.length > 10 && /采集|检查/.test(empty.lead), empty.lead);
  ok('空数据时 sections 是空数组而不是 undefined', Array.isArray(empty.sections));

  /* ================= 10. 日报：双路径如实标注 ================= */
  section('10. 日报：generatedBy 必须如实标注');

  ok('未知 generatedBy 归一为 template',
    DG.sanitizeDigest({ date: '2026-01-01', generatedBy: 'magic', sections: [] }).generatedBy === 'template');
  ok('generatedBy=ai 保留',
    DG.sanitizeDigest({ date: '2026-01-01', generatedBy: 'ai', sections: [] }).generatedBy === 'ai');
  ok('缺 generatedBy 时归为 template（不冒充 AI）',
    DG.sanitizeDigest({ date: '2026-01-01', sections: [] }).generatedBy === 'template');
  ok('非法日期返回 null', DG.sanitizeDigest({ date: 'x', sections: [] }) === null);
  ok('非对象返回 null', DG.sanitizeDigest(null) === null);

  // 无 AI 时必须走模板
  const noAi = await DG.generateDigest({
    date: '2026-01-01', items: fakeItems, modulesConfig: modulesCfg, useAi: false,
  });
  ok('★useAi:false 时 generatedBy=template', noAi.generatedBy === 'template');
  ok('★useAi:false 时仍有完整分节', noAi.sections.length === 2);
  ok('★useAi:false 时每条仍有 why', noAi.sections.every((s) => s.items.every((i) => i.why)));

  /* --- C3：AI 没贡献任何 why 时，不许标 generatedBy='ai' --- */
  // PM 实测：模型只要回一句中文 lead，哪怕 picks 编号全越界（applied=0），
  // 原实现也标 'ai'，于是界面显示「本日报由 AI 生成」而 40 条理由全是模板拼的。
  // 这里用本地 mock 端点精确控制模型返回，把两种「假 AI」场景都跑一遍。
  section('10.5 generatedBy 如实标注：AI 无贡献时不许冒充（C3）');

  const aiCfgSnapshot = fs.existsSync(AI_FILE) ? fs.readFileSync(AI_FILE) : null;
  const mockServer = http.createServer(function (req, res) {
    let body = '';
    req.on('data', function (c) { body += c; });
    req.on('end', function () {
      let content = '{}';
      try {
        const payload = JSON.parse(body || '{}');
        const userMsg = (payload.messages || [])
          .filter(function (m) { return m.role === 'user'; })
          .map(function (m) { return m.content; }).join('\n');
        if (/c3-all-out-of-range/.test(mockMode)) {
          // 场景 A：lead 是中文，但 picks 编号全部越界 → applied 必须为 0
          content = JSON.stringify({
            lead: '今天内容不多，但有几条值得留意。',
            sections: [{ domain: 'ai', picks: [{ i: 99, why: '越界的编号' }, { i: 0, why: '零号越界' }] }],
          });
        } else if (/c3-empty-sections/.test(mockMode)) {
          // 场景 B：只有 lead，sections 为空 → applied 必须为 0
          content = JSON.stringify({ lead: '今天内容不多。', sections: [] });
        } else if (/c3-english-why/.test(mockMode)) {
          // 场景 C：why 全是英文 → 中文界面应丢弃，回落到模板 why
          content = JSON.stringify({
            lead: '今日要闻速览。',
            sections: [{ domain: 'ai', picks: [{ i: 1, why: 'This is a very important project.' }] }],
          });
        } else if (/c3-real/.test(mockMode)) {
          // 场景 D：正常返回中文 picks → applied > 0，应标 ai
          content = JSON.stringify({
            lead: '今日最值得关注的是 AI 领域的几个新项目。',
            sections: [{ domain: 'ai', picks: [{ i: 1, why: '这条是今天星速最快的新项目，值得先看一眼。' }] }],
          });
        } else {
          content = '{}';
        }
      } catch { content = '{}'; }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        id: 'mock', object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }));
    });
  });
  let mockMode = 'none';
  await new Promise(function (resolve) { mockServer.listen(0, '127.0.0.1', resolve); });
  const mockPort = mockServer.address().port;

  // 把 ai.json 指向本地 mock（脚本结束会 restoreAll 还原）
  fs.writeFileSync(AI_FILE, JSON.stringify({
    enabled: true, provider: 'deepseek', apiKey: 'sk-mock',
    baseUrl: 'http://127.0.0.1:' + mockPort + '/v1', model: 'mock-model',
    temperature: 0.3, timeoutMs: 8000, maxTokens: 1000,
    features: { keywords: true, summarize: true },
  }, null, 2));

  async function runWith(mode) {
    mockMode = mode;
    return DG.generateDigest({
      date: '2026-01-01', items: fakeItems, modulesConfig: modulesCfg, topN: 3,
    });
  }

  const c3a = await runWith('c3-all-out-of-range');
  ok('★★picks 编号全越界时 generatedBy=template（不冒充 AI）',
    c3a.generatedBy === 'template', c3a.generatedBy);
  ok('★编号全越界时 note 说明了导语来自 AI',
    /导语由 AI 撰写/.test(c3a.meta.note), c3a.meta.note);
  ok('★编号全越界时条目理由仍是模板拼装（未被污染）',
    c3a.sections.every(function (s) { return s.items.every(function (i) { return i.why && !/越界/.test(i.why); }); }));

  const c3b = await runWith('c3-empty-sections');
  ok('★★只有 lead、sections 为空时 generatedBy=template（C3 核心断言）',
    c3b.generatedBy === 'template', c3b.generatedBy);

  const c3c = await runWith('c3-english-why');
  ok('★英文 why 被丢弃，generatedBy 回落 template',
    c3c.generatedBy === 'template', c3c.generatedBy);
  ok('★英文 why 没有出现在日报里（中文界面）',
    c3c.sections.every(function (s) {
      return s.items.every(function (i) { return !/This is a very important/.test(i.why); });
    }));

  const c3d = await runWith('c3-real');
  ok('★★AI 真的贡献了 why 时才标 generatedBy=ai（正向对照）',
    c3d.generatedBy === 'ai', c3d.generatedBy);
  ok('★标 ai 时确实有 AI 写的 why 被采用',
    c3d.sections.some(function (s) {
      return s.items.some(function (i) { return /星速最快的新项目/.test(i.why); });
    }));

  await new Promise(function (resolve) { mockServer.close(resolve); });
  if (aiCfgSnapshot) fs.writeFileSync(AI_FILE, aiCfgSnapshot);

  /* ================= 11. 日报：Markdown 产出 ================= */
  section('11. 日报：Markdown 产出');

  const md = DG.digestToMarkdown(tpl);
  ok('有标题行', /^# 互联网雷达/m.test(md));
  ok('标明了生成方式', /本日报由规则生成/.test(md));
  ok('有分节标题', /## AI 前沿/.test(md));
  ok('条目是 Markdown 链接', /\[fast-llm\]\(https:\/\/g\.test\/a\)/.test(md));
  ok('包含 why 行', /星速爆发/.test(md));
  const mdAi = DG.digestToMarkdown({ ...tpl, generatedBy: 'ai' });
  ok('AI 路径的 Markdown 标明「由 AI 生成」', /本日报由 AI 生成/.test(mdAi));

  /* ================= 12. 日报：落盘与读回 ================= */
  section('12. 日报：落盘 / 读回 / 列表');

  const savedDate = '2000-01-01';
  const saved = DG.saveDigest({ ...tpl, date: savedDate });
  ok('落盘返回整理后的对象', saved.date === savedDate);
  ok('JSON 文件已写入', fs.existsSync(DG.digestPath(savedDate)));
  ok('Markdown 文件已写入', fs.existsSync(DG.digestMarkdownPath(savedDate)));
  const back = DG.loadDigest(savedDate);
  ok('读回结构与写入一致', back && back.generatedBy === tpl.generatedBy && back.sections.length === tpl.sections.length);
  ok('读回后 lead 一致', back.lead === tpl.lead);
  ok('日期列表包含刚写的', DG.listDigestDates().includes(savedDate));
  ok('读不存在的日期返回 null', DG.loadDigest('1999-01-01') === null);
  ok('非法日期路径抛异常（不会写到奇怪的位置）', (function () {
    try { DG.digestPath('../../etc/passwd'); return false; } catch { return true; }
  })());
  fs.rmSync(DG.digestPath(savedDate), { force: true });
  fs.rmSync(DG.digestMarkdownPath(savedDate), { force: true });
  ok('清理后日期列表不含临时文件', !DG.listDigestDates().includes(savedDate));

  /* ================= 13. 接口路由存在性 ================= */
  section('13. 接口路由：契约要求的 5 + 2 个端点都在');

  const srv = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  ok('GET /api/feeds', /p === '\/api\/feeds'/.test(srv));
  ok('POST /api/feeds', /method === 'POST' && p === '\/api\/feeds'/.test(srv));
  ok('POST /api/feeds/discover', /p === '\/api\/feeds\/discover'/.test(srv));
  ok('POST /api/feeds/:id/test', /\\\/test\$/.test(srv));
  ok('PATCH /api/feeds/:id', /feedM/.test(srv) && /method === 'PATCH'/.test(srv));
  ok('DELETE /api/feeds/:id', /method === 'DELETE'/.test(srv));
  ok('GET /api/digest', /p === '\/api\/digest'/.test(srv));
  ok('POST /api/digest/generate', /p === '\/api\/digest\/generate'/.test(srv));
  ok('★discover 路由在 /:id 之前（否则 "discover" 会被当成 id）',
    srv.indexOf("p === '/api/feeds/discover'") < srv.indexOf('const feedM = p.match'));
  ok('GET /api/hn/queries', /p === '\/api\/hn\/queries'/.test(srv));

  /* ================= 14. 采集集成：日报失败不影响采集 ================= */
  section('14. 采集集成：日报失败不能中断主流程');

  const runSrc = fs.readFileSync(path.join(ROOT, 'src', 'run.js'), 'utf8');
  ok('★run.js 调用了日报生成', /generateDigestForDate/.test(runSrc));
  ok('★日报生成包在 try/catch 里', /try \{[\s\S]{0,400}generateDigestForDate[\s\S]{0,600}catch/.test(runSrc));
  // 注意：要比较「调用点」，不能用 indexOf('generateDigestForDate')——
  // 那个字符串第一次出现是在文件顶部的 import 语句里，永远排在写盘之前。
  ok('★日报在历史数据落盘之后才生成（挂了也不丢当天数据）',
    runSrc.indexOf('writeJSON(path.join(HISTORY_DIR') < runSrc.indexOf('await generateDigestForDate'),
    'write@' + runSrc.indexOf('writeJSON(path.join(HISTORY_DIR') + ' digest@' + runSrc.indexOf('await generateDigestForDate'));
  ok('run.js 从 domains 派生 HN 搜索词', /deriveHNQueries/.test(runSrc));
  ok('run.js 读取 feeds.json（资讯源唯一事实来源）', /loadFeeds/.test(runSrc));

  /* ================= 15. AI 失败兜底 ================= */
  section('15. AI 失败：必须有兜底产物');

  const dgSrc = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'digest.js'), 'utf8');
  // 同样要定位「调用点」，不能定位到函数定义（定义在调用之前，中间隔着别的函数）
  // AI 调用必须落在某个 try 块里，且该 try 块之后有 catch（catch 才是兜底产物所在）
  const aiCallIdx = dgSrc.indexOf('await aiEnhance(');
  const tryIdx = aiCallIdx === -1 ? -1 : dgSrc.lastIndexOf('try {', aiCallIdx);
  const catchIdx = aiCallIdx === -1 ? -1 : dgSrc.indexOf('} catch (e)', aiCallIdx);
  ok('★AI 调用包在 try/catch 里（try 在前、catch 在后）',
    aiCallIdx !== -1 && tryIdx !== -1 && catchIdx > aiCallIdx,
    'try@' + tryIdx + ' call@' + aiCallIdx + ' catch@' + catchIdx);
  ok('★try 与调用之间没有夹着别的 catch（确实是同一个块）',
    tryIdx !== -1 && aiCallIdx !== -1 && dgSrc.slice(tryIdx, aiCallIdx).indexOf('catch') === -1);
  ok('★catch 分支返回 generatedBy=template（有兜底产物）',
    /catch \(e\)[\s\S]{0,700}generatedBy: 'template'/.test(dgSrc));
  ok('AI 返回非 JSON 时降级', /模型返回的不是合法 JSON/.test(dgSrc));
  ok('AI 返回英文 why 时丢弃并回落到模板 why', /hasCJK\(why\)/.test(dgSrc));
  ok('AI 不可用时给出具体原因', /aiReadyReason/.test(dgSrc));
  ok('基线日报在 AI 之前就算好（AI 只增强不前置）',
    dgSrc.indexOf('buildTemplateDigest') < dgSrc.indexOf('aiEnhance'));

  /* ================= 16. 不破坏既有回归 ================= */
  section('16. 既有能力未被破坏');

  ok('sources.json 的 rss 数组仍保留（作为兜底）', Array.isArray(legacy.rss) && legacy.rss.length > 0);
  ok('sources.json 的 hn 节点保留原有字段',
    legacy.hn && typeof legacy.hn.minPoints === 'number' && typeof legacy.hn.enabled === 'boolean');
  ok('hn 新增配置项都有默认值', (function () {
    const h = legacy.hn || {};
    return typeof h.mode === 'string'
      && typeof h.searchPerQuery === 'number'
      && typeof h.searchMinPoints === 'number'
      && typeof h.searchWindowDays === 'number'
      && Array.isArray(h.searchQueries);
  })());
  ok('domains.json 仍是 8 个内置领域', D.loadDomains().domains.length === 8);

  // 真调 parseFeed（而不是断言一段自己写的字面量里含 '<item>'）
  const { parseFeed } = await fresh('./src/lib/rss.js');
  const rssXml = '<?xml version="1.0"?><rss version="2.0"><channel><title>测试频道</title>'
    + '<item><title>第一篇</title><link>https://a.test/1</link>'
    + '<pubDate>Wed, 10 Dec 2026 10:00:00 GMT</pubDate>'
    + '<description>这是摘要</description></item>'
    + '<item><title>第二篇</title><link>https://a.test/2</link></item>'
    + '</channel></rss>';
  const parsedRss = parseFeed(rssXml, { name: '测试源', module: 'tech' });
  ok('parseFeed 能解析 RSS（真调函数，非字面量断言）',
    Array.isArray(parsedRss) && parsedRss.length === 2, '得到 ' + (parsedRss && parsedRss.length) + ' 条');
  ok('parseFeed 解析出正确标题', parsedRss[0] && parsedRss[0].title === '第一篇', parsedRss[0] && parsedRss[0].title);
  ok('parseFeed 解析出正确链接', parsedRss[0] && parsedRss[0].url === 'https://a.test/1', parsedRss[0] && parsedRss[0].url);
  ok('parseFeed 解析出发布时间', parsedRss[0] && !!parsedRss[0].publishedAt, parsedRss[0] && parsedRss[0].publishedAt);
  ok('parseFeed 带上 feed 的 name / module',
    parsedRss[0] && parsedRss[0].source === '测试源' && parsedRss[0].module === 'tech');

  const atomXml = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">'
    + '<title>Atom 频道</title><entry><title>Atom 条目</title>'
    + '<link href="https://b.test/1"/><updated>2026-12-10T10:00:00Z</updated></entry></feed>';
  const parsedAtom = parseFeed(atomXml, { name: 'Atom 源' });
  ok('parseFeed 能解析 Atom（真调函数）',
    Array.isArray(parsedAtom) && parsedAtom.length === 1, '得到 ' + (parsedAtom && parsedAtom.length) + ' 条');
  ok('parseFeed 对垃圾输入返回空数组而不是抛异常',
    Array.isArray(parseFeed('<html>不是 feed</html>', { name: 'x' }))
    && parseFeed('<html>不是 feed</html>', { name: 'x' }).length === 0);

  /* ================= 17. 机翻词表：不许制造错译 ================= */
  section('17. 机翻词表（translate.js GLOSSARY）');

  // 既有 bug：「大语言模型」被 [/语言模型/g,'大模型'] 从中间切开，
  // 前面那个「大」被留下，拼成「大大模型」。这条规则是错译制造者，不是修错译的。
  const { polishZh } = await fresh('./src/lib/translate.js');
  ok('★★「大语言模型」不被切成「大大模型」', polishZh('大语言模型') === '大模型', polishZh('大语言模型'));
  ok('★「开源大语言模型」正确变成「开源大模型」',
    polishZh('开源大语言模型') === '开源大模型', polishZh('开源大语言模型'));
  ok('「大型语言模型」仍正确', polishZh('大型语言模型') === '大模型', polishZh('大型语言模型'));
  ok('「语言模型」单独出现时仍正确', polishZh('语言模型') === '大模型', polishZh('语言模型'));
  ok('句子中间的「大语言模型」也正确',
    polishZh('这是一个大语言模型的测试') === '这是一个大模型的测试',
    polishZh('这是一个大语言模型的测试'));
  ok('任何输入都不产生「大大」这种叠词',
    !/大大/.test(polishZh('大语言模型 大型语言模型 开源大语言模型')),
    polishZh('大语言模型 大型语言模型 开源大语言模型'));

  /* ================= 17.5 日报 why 质量（D1） ================= */
  section('17.5 日报 why 质量：不许有重复、空泛、半截括号（D1）');

  // 【合成数据】这些 item 是按真实数据里出现过的坏例子构造的。
  ok('HN 分数与信号重复时不叠加',
    (function () {
      const w = DG.whyOf({
        kind: 'article', source: 'Hacker News', points: 398, comments: 182,
        importanceSignals: ['Hacker News 热议（398 分）', '182 条讨论'],
      });
      // 只应出现一次「398」
      return (w.match(/398/g) || []).length === 1;
    })(), DG.whyOf({ kind: 'article', source: 'Hacker News', points: 398, comments: 182, importanceSignals: ['Hacker News 热议（398 分）', '182 条讨论'] }));

  ok('★纯模板 summaryZh（只有分数+未提供摘要）不被当成理由',
    (function () {
      const w = DG.whyOf({
        kind: 'article', source: 'Hacker News', points: 398, comments: 182,
        summaryZh: 'Hacker News 热议（398 分），182 条讨论，原文未提供摘要。',
      });
      return !/未提供摘要/.test(w) && /398/.test(w);
    })(), DG.whyOf({ kind: 'article', source: 'Hacker News', points: 398, comments: 182, summaryZh: 'Hacker News 热议（398 分），182 条讨论，原文未提供摘要。' }));

  ok('★why 里括号必须配平（截断不能切出半个括号）',
    (function () {
      const w = DG.whyOf({
        kind: 'article', source: 'Hacker News', points: 197, comments: 142,
        summaryZh: '这是一段很长的正文（里面还有（嵌套括号）的东西），然后继续写很多很多字直到超过七十个字符的上限被截断掉。',
      });
      return (w.match(/（/g) || []).length === (w.match(/）/g) || []).length;
    })());

  ok('why 里不出现 HTML 实体转义',
    (function () {
      const w = DG.whyOf({
        kind: 'article', source: 'Hacker News', points: 197, comments: 142,
        summaryZh: '参见 https:&#x2F;&#x2F;lwn.net&#x2F;Articles&#x2F;1113166&#x2F; 这篇文章。',
      });
      return !/&#/.test(w);
    })(), DG.whyOf({ kind: 'article', source: 'Hacker News', points: 197, comments: 142, summaryZh: '参见 https:&#x2F;&#x2F;lwn.net&#x2F;Articles&#x2F;1113166&#x2F; 这篇文章。' }));

  ok('★why 不能退化成「来自 X。」这种空泛句',
    (function () {
      const w = DG.whyOf({ kind: 'article', source: '少数派', summaryZh: '今天聊聊时间管理。' });
      return w.length > 8 && !/^来自 [^，。]{1,20}。$/.test(w);
    })(), DG.whyOf({ kind: 'article', source: '少数派', summaryZh: '今天聊聊时间管理。' }));

  ok('摘要里已含来源名时不再重复「来自 X」',
    (function () {
      const w = DG.whyOf({ kind: 'article', source: 'IT之家', summaryZh: 'IT之家 12 月 13 日消息，新品今日开售。' });
      return (w.match(/IT之家/g) || []).length === 1;
    })(), DG.whyOf({ kind: 'article', source: 'IT之家', summaryZh: 'IT之家 12 月 13 日消息，新品今日开售。' }));

  ok('repo 的 why 带真实星数与语言',
    (function () {
      const w = DG.whyOf({ kind: 'repo', stars: 893, starVelocity: 682, language: 'Python', importanceSignals: ['星速爆发'] });
      return /★/.test(w) && /Python/.test(w) && /星速爆发/.test(w);
    })());

  /* ================= 18. 频道前缀提取（D2） ================= */

  // 【合成数据】下面这段 HTML 是手工构造的，用来验证 channelPrefixesOf 的提取规则。
  const chanHtml = [
    '<a href="/news/1.html">a</a>', '<a href="/news/2.html">b</a>', '<a href="/news">c</a>',
    '<a href="/blog/x">d</a>', '<a href="/blog/y">e</a>', '<a href="/blog/z">f</a>',
    '<a href="/login">g</a>', '<a href="/123">h</a>', '<a href="https://other.com/news">i</a>',
    '<a href="/static/a.css">j</a>',
  ].join('\n');
  const prefixes = S.channelPrefixesOf(chanHtml, 'https://www.oschina.net');
  ok('★从内链提取出 /news', prefixes.includes('https://www.oschina.net/news'), JSON.stringify(prefixes));
  ok('★从内链提取出 /blog', prefixes.includes('https://www.oschina.net/blog'));
  ok('排除 login 这类功能页', !prefixes.some((p) => /login/.test(p)));
  ok('排除纯数字 id', !prefixes.some((p) => /\/\d+$/.test(p)));
  ok('排除外站链接', !prefixes.some((p) => /other\.com/.test(p)));
  ok('排除静态资源', !prefixes.some((p) => /static/.test(p)));
  ok('空 HTML 返回空数组（不抛异常）', S.channelPrefixesOf('', 'https://a.com').length === 0);
  ok('非法 baseUrl 返回空数组（不抛异常）', S.channelPrefixesOf('<a href="/x/y">z</a>', 'not-a-url').length === 0);

  /* ================= 收尾 ================= */
  restoreAll();
  console.log('\n' + '─'.repeat(60));
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  if (fail) {
    console.log('\n失败项：');
    for (const f of failures) console.log('  · ' + f);
    process.exitCode = 1;
  } else {
    console.log('Round 3 回归：全部通过');
  }
} catch (e) {
  restoreAll();
  console.error('\n验证脚本自身出错：', e);
  process.exitCode = 1;
}

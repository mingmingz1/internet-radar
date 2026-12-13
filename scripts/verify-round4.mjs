// Round 4 回归验证：领域推荐源（Domain Feed Recommendations）
// 用法：node scripts/verify-round4.mjs
//
// 覆盖本轮的硬性约束：
//   1. domain-feeds.json 结构合法、所有 URL 都是 https、verified 源都有真实 itemCount
//   2. 领域匹配：岩土工程 → earth、医学影像 → med、岩土工程 不匹配 tech
//   3. 匹配不到时返回空数组 + 人话说明（不是空列表装成功）
//   4. apply 的 added / skipped / failed 语义
//   5. 反向断言：推荐源**不能**把 14 个内置源全塞进来
//   6. 零 Key 可用：整条链路不碰 AI 配置
//
// 关于测试数据真实性（契约 6.1）：
//   本脚本只对**真实配置文件**做断言，不造假数据。
//   需要构造的临时状态（临时领域、临时源）在结束时全部清理，
//   并且每个被改动的文件都在开头备份、结束时还原。
//
// 关于断言有效性（契约 6.1.1）：本脚本刻意避开三类无效断言：
//   - filter(...).every(...)：空数组恒真 → 先断言「确实存在 N 个」，再断言属性
//   - 字面量 includes：'abc'.includes('b') 恒真 → 只断言运行时的真实返回值
//   - 只断言「有返回」：必须断言具体数值/具体字段内容
//
// 本脚本**不联网**（verify 接口的联网部分不在这里测），所以可以随时跑。
import fs from 'node:fs';
import path from 'node:path';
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

const DOMAIN_FEEDS_FILE = path.join(ROOT, 'config', 'domain-feeds.json');
const FEEDS_FILE = path.join(ROOT, 'config', 'feeds.json');
const DOMAINS_FILE = path.join(ROOT, 'config', 'domains.json');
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
backup(DOMAIN_FEEDS_FILE);
backup(FEEDS_FILE);
backup(DOMAINS_FILE);
backup(AI_FILE);

/** 每个用例重新 import 一份干净模块，避免 mtime 缓存互相干扰 */
async function fresh(rel) {
  const abs = new URL('../' + rel.replace(/^\.\//, ''), import.meta.url).href;
  return import(abs + '?t=' + Date.now() + Math.random());
}

const M = await fresh('./src/lib/domain-feeds.js');
const S = await fresh('./src/lib/sources.js');
const D = await fresh('./src/lib/domains.js');

const created = [];

try {
  /* ================= 1. 配置文件结构 ================= */
  section('1. config/domain-feeds.json 结构合法性');

  ok('配置文件存在', fs.existsSync(DOMAIN_FEEDS_FILE));

  const raw = JSON.parse(fs.readFileSync(DOMAIN_FEEDS_FILE, 'utf8'));
  ok('顶层有 version 且为 1', raw.version === 1, String(raw.version));
  ok('顶层有 verifiedAt 且是 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(String(raw.verifiedAt)),
    String(raw.verifiedAt));
  ok('mappings 是非空数组', Array.isArray(raw.mappings) && raw.mappings.length > 0,
    String(raw.mappings && raw.mappings.length));

  // 逐条检查结构（不用 every，避免空数组恒真；下面已断言非空）
  const badDomain = raw.mappings.filter(function (m) {
    return !m || typeof m.domain !== 'string' || !m.domain.trim();
  });
  ok('每个映射都有非空 domain', badDomain.length === 0,
    JSON.stringify(badDomain.map(function (m) { return m && m.domain; })));

  const badFeeds = raw.mappings.filter(function (m) {
    return !Array.isArray(m.feeds) || m.feeds.length === 0;
  });
  ok('每个映射都有至少 1 个源（空映射应该被删掉）', badFeeds.length === 0,
    JSON.stringify(badFeeds.map(function (m) { return m && m.domain; })));

  // 所有 URL 必须是 https
  const allFeeds = [];
  for (const m of raw.mappings) {
    for (const f of (m.feeds || [])) allFeeds.push({ domain: m.domain, feed: f });
  }
  ok('至少收集到 10 个源（防止后续断言在空集上恒真）', allFeeds.length >= 10, String(allFeeds.length));

  const nonHttps = allFeeds.filter(function (x) {
    return !/^https:\/\//.test(String(x.feed.url || ''));
  });
  ok('所有源 URL 都是 https', nonHttps.length === 0,
    JSON.stringify(nonHttps.map(function (x) { return x.feed.url; })));

  const noName = allFeeds.filter(function (x) { return !String(x.feed.name || '').trim(); });
  ok('所有源都有 name', noName.length === 0, String(noName.length));

  // verified 的源必须有真实 itemCount（>0）——这是「不编数据」的硬约束
  const verifiedFeeds = allFeeds.filter(function (x) { return x.feed.verified === true; });
  ok('至少有一个 verified 的源（否则下面两条恒真）', verifiedFeeds.length > 0,
    String(verifiedFeeds.length));
  const verifiedNoCount = verifiedFeeds.filter(function (x) {
    return !(Number(x.feed.itemCount) > 0);
  });
  ok('★ 所有 verified 的源都有真实 itemCount > 0（不允许编造）',
    verifiedNoCount.length === 0,
    JSON.stringify(verifiedNoCount.map(function (x) { return x.feed.url; })));

  const unverified = allFeeds.filter(function (x) { return x.feed.verified !== true; });
  ok('★ 没有「未验证却仍留在配置里」的源（没实测就不该出现）',
    unverified.length === 0,
    JSON.stringify(unverified.map(function (x) { return x.feed.url; })));

  // 别名：中文领域要能匹配上，所以至少有一些中文别名
  const cjkAliases = [];
  for (const m of raw.mappings) {
    for (const a of (m.aliases || [])) if (/[\u4e00-\u9fff]/.test(a)) cjkAliases.push(a);
  }
  ok('★ 存在中文别名（用户只填中文名也能匹配）', cjkAliases.length >= 20, String(cjkAliases.length));
  ok('中文别名包含「岩土」', cjkAliases.indexOf('岩土') !== -1,
    JSON.stringify(cjkAliases.slice(0, 10)));

  /* ================= 2. 领域匹配（核心） ================= */
  section('2. 领域匹配：中文名 → 对口的源');

  const r1 = M.suggestFeedsForDomain({ id: 'd-t1', name: '岩土工程', desc: '边坡监测、基坑支护' });
  ok('★「岩土工程」匹配到 earth', r1.matched === 'earth', r1.matched + ' / ' + r1.matchedBy);
  ok('★「岩土工程」的 matchedBy 是中文别名（不是内部 id）',
    /^alias:/.test(r1.matchedBy) && /[\u4e00-\u9fff]/.test(r1.matchedBy), r1.matchedBy);
  ok('★「岩土工程」拿到了 3 个源（配置里 earth 就是 3 个）',
    r1.feeds.length === 3, String(r1.feeds.length));
  ok('每个推荐源都带真实条目数（全部 > 0）',
    r1.feeds.filter(function (f) { return !(f.itemCount > 0); }).length === 0,
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; })));
  ok('推荐源顺序与配置一致（60 / 30 / 8）',
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; })) === JSON.stringify([60, 30, 8]),
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; })));
  ok('返回了 verifiedAt（界面要显示「最后验证」）', /^\d{4}-\d{2}-\d{2}$/.test(r1.verifiedAt),
    r1.verifiedAt);

  const r2 = M.suggestFeedsForDomain({ id: 'd-t2', name: '医学影像', desc: '' });
  ok('★「医学影像」匹配到 med', r2.matched === 'med', r2.matched + ' / ' + r2.matchedBy);
  ok('「医学影像」拿到了源（不是空数组）', r2.feeds.length >= 2, String(r2.feeds.length));

  // 反向断言：岩土工程不能被技术类抢走
  ok('★「岩土工程」不匹配到 tech（反向断言）', r1.matched !== 'tech', r1.matched);
  ok('★「岩土工程」的源里不含 Lobste.rs / Hacker News（技术类源）',
    r1.feeds.filter(function (f) { return /lobste\.rs|hnrss\.org/.test(f.url); }).length === 0,
    JSON.stringify(r1.feeds.map(function (f) { return f.url; })));

  // 更狠的一条：「边坡安全监测」里有「安全」，不能因此被技术类抢走
  const rSafety = M.suggestFeedsForDomain({ id: 'd-t3', name: '边坡安全监测', desc: '' });
  ok('★「边坡安全监测」匹配到 earth 而不是 tech（「安全」不能抢走垂直领域）',
    rSafety.matched === 'earth', rSafety.matched + ' / ' + rSafety.matchedBy);

  // 英文线索也能匹配
  const rEn = M.suggestFeedsForDomain({ id: 'd-t4', name: 'Geotechnical Engineering', desc: '' });
  ok('英文名「Geotechnical Engineering」也能匹配到 earth', rEn.matched === 'earth', rEn.matched);

  // 领域 id 直接等于映射名
  const rId = M.suggestFeedsForDomain({ id: 'earth', name: '随便什么名字', desc: '' });
  ok('领域 id 与映射同名时直接命中（matchedBy=domain:earth）',
    rId.matched === 'earth' && rId.matchedBy === 'domain:earth', rId.matchedBy);

  /* ---- 英文别名必须走词边界（契约原则 2 的第 2 个易错点） ---- */
  // 子串匹配会误命中：ai→email、dam→amsterdam、ml→html、container→container（花园）。
  // 这四条是变异测试抓出来的漏洞：去掉词边界后它们曾经全部「通过」。
  const wbCases = [
    { name: 'Email 邮件营销', desc: 'newsletter campaign tool', why: 'ai 不能命中 email' },
    { name: 'Amsterdam 旅游', desc: '', why: 'dam 不能命中 amsterdam' },
    { name: 'HTML 模板', desc: '', why: 'ml 不能命中 html' },
  ];
  for (const c of wbCases) {
    const r = M.suggestFeedsForDomain({ id: 'd-wb', name: c.name, desc: c.desc });
    ok('★ 英文别名走词边界：' + c.why + '（「' + c.name + '」不应匹配）',
      r.matched === '', r.matched + ' / ' + r.matchedBy);
  }
  // 反过来：真正的独立英文词必须能命中（否则词边界收得太紧，等于功能失效）
  const rBound = M.suggestFeedsForDomain({ id: 'd-wb2', name: 'Earth science', desc: '' });
  ok('★ 独立的英文词「Earth science」仍能命中 earth（词边界没有收过头）',
    rBound.matched === 'earth', rBound.matched + ' / ' + rBound.matchedBy);
  // 复数形式也要能命中（tail 里的 (?:s|es)?）。
  // 用配置里真实存在的英文别名 landslides ← landslide，不凭空假设某个词是别名。
  const hasLandslide = (function () {
    const m = M.loadDomainFeeds().mappings.find(function (x) { return x.domain === 'earth'; });
    return !!m && m.aliases.indexOf('landslide') !== -1;
  })();
  ok('前置条件：earth 的别名里确实有 landslide（否则下面那条恒真）', hasLandslide);
  const rPlural = M.suggestFeedsForDomain({ id: 'd-wb3', name: 'Landslides', desc: '' });
  ok('英文复数形式能命中（landslide → Landslides）', rPlural.matched === 'earth',
    rPlural.matched + ' / ' + rPlural.matchedBy);

  /* ================= 3. 匹配不到 ================= */
  section('3. 匹配不到：空数组 + 人话说明（不能装成功）');

  const rNone = M.suggestFeedsForDomain({ id: 'd-t5', name: '跨境电商', desc: '选品、独立站' });
  ok('★「跨境电商」匹配不到（配置里确实没有这个领域）',
    rNone.matched === '', rNone.matched + ' / ' + rNone.matchedBy);
  ok('★ 匹配不到时 feeds 是空数组', Array.isArray(rNone.feeds) && rNone.feeds.length === 0,
    JSON.stringify(rNone.feeds));
  ok('★ 匹配不到时给出说明文字（不是静默空列表）',
    typeof rNone.message === 'string' && rNone.message.length > 10, rNone.message);
  ok('★ 说明文字是人话：提到「暂时没有预置资讯源」',
    /暂时没有预置资讯源/.test(rNone.message), rNone.message);
  ok('说明文字里不出现内部标识符（d-t5 / earth / alias:）',
    rNone.message.indexOf('d-t5') === -1 && rNone.message.indexOf('alias:') === -1,
    rNone.message);

  const rNone2 = M.suggestFeedsForDomain({ id: 'd-t6', name: '宠物殡葬', desc: '' });
  ok('另一个对不上的领域也返回空 + 说明', rNone2.feeds.length === 0 && !!rNone2.message,
    rNone2.matched + ' / ' + rNone2.message);

  // 空领域不能崩
  let emptyCrashed = false;
  let rEmpty = null;
  try { rEmpty = M.suggestFeedsForDomain({}); } catch { emptyCrashed = true; }
  ok('空领域对象不抛异常', !emptyCrashed);
  ok('空领域对象返回空数组 + 说明', rEmpty && rEmpty.feeds.length === 0 && !!rEmpty.message);
  let nullCrashed = false;
  try { M.suggestFeedsForDomain(null); } catch { nullCrashed = true; }
  ok('null 领域不抛异常', !nullCrashed);

  /* ================= 4. 反向断言：不能把内置源全塞进来 ================= */
  section('4. 反向断言：推荐源不能「什么都推」');

  const builtinFeeds = S.loadFeeds().feeds.filter(function (f) { return f.builtin; });
  ok('确实存在内置源（否则下面的反向断言恒真）', builtinFeeds.length >= 10,
    String(builtinFeeds.length));
  const builtinUrls = new Set(builtinFeeds.map(function (f) { return f.url.toLowerCase(); }));

  // 对配置里每一个领域都算一遍，任何一个都不能把内置源全塞进来
  const cfg = M.loadDomainFeeds();
  ok('配置里有 10 个以上的领域映射（覆盖面）', cfg.mappings.length >= 10, String(cfg.mappings.length));

  let maxRecommended = 0;
  const leaked = [];
  for (const m of cfg.mappings) {
    const r = M.suggestFeedsForDomain({ id: 'd-probe', name: m.aliases[0] || m.domain, desc: '' });
    maxRecommended = Math.max(maxRecommended, r.feeds.length);
    for (const f of r.feeds) {
      if (builtinUrls.has(f.url.toLowerCase())) leaked.push({ domain: m.domain, url: f.url });
    }
  }
  // 单个领域最多推荐 4 个：14 个内置源全塞进来会远超这个数
  ok('★ 任何单个领域最多只推荐 4 个源（不是把 14 个内置源全塞进来）',
    maxRecommended <= 4, '实际最多 ' + maxRecommended + ' 个');
  ok('★ 推荐源里不包含任何「14 个内置科技媒体源」',
    leaked.length === 0, JSON.stringify(leaked.slice(0, 5)));
  ok('★ 推荐源数量远少于内置源总数（反向：全塞进来就会 >= ' + builtinFeeds.length + '）',
    maxRecommended < builtinFeeds.length, maxRecommended + ' vs ' + builtinFeeds.length);

  // 全局：整个配置覆盖的源数量应该是一个有限集合，不是「全部内置源」
  const summary = M.domainFeedsSummary();
  ok('配置概览：覆盖 20 个领域', summary.domains === 20, String(summary.domains));
  ok('配置概览：唯一 URL 数在 30-40 之间（有限集合，不是全量塞）',
    summary.uniqueUrls >= 30 && summary.uniqueUrls <= 40, String(summary.uniqueUrls));
  // Dev.to 曾被写进配置，实测时连接超时被 /api/domain-feeds/verify 抓出来并移除。
  // 这条断言防止它（或任何「已知不可用」的源）被重新加回去。
  const allUrls = [];
  for (const m of cfg.mappings) for (const f of m.feeds) allUrls.push(f.url);
  ok('★ 配置里不含已知不可用的源（dev.to / reddit / arxiv / eurekalert）',
    allUrls.filter(function (u) {
      return /dev\.to|reddit\.com|arxiv\.org|eurekalert\.org/i.test(u);
    }).length === 0,
    JSON.stringify(allUrls.filter(function (u) {
      return /dev\.to|reddit\.com|arxiv\.org|eurekalert\.org/i.test(u);
    })));

  /* ================= 5. apply 的 added / skipped / failed 语义 ================= */
  section('5. apply：added / skipped / failed 语义');

  const dom = D.addDomain({
    name: '岩土工程回归测试',
    desc: '边坡监测',
    icon: '🏗️',
    color: '#8a7a5c',
    keywords: [],
    classify: { strong: ['岩土', 'geotech'], weak: [] },
    quota: { article: 2, repo: 2 },
  });
  created.push(dom.id);
  ok('临时领域创建成功（测试结束后会删除）', !!dom.id, dom.id);

  const earthUrls = r1.feeds.map(function (f) { return f.url; });
  ok('测试用 URL 来自真实推荐（3 个）', earthUrls.length === 3, String(earthUrls.length));

  const a1 = M.applySuggestedFeeds(dom.id, earthUrls);
  ok('★ 首次 apply：added = 3', a1.added === 3, JSON.stringify({ added: a1.added, skipped: a1.skipped, failed: a1.failed }));
  ok('★ 首次 apply：skipped = 0', a1.skipped === 0, String(a1.skipped));
  ok('★ 首次 apply：failed = 0', a1.failed === 0, String(a1.failed));
  ok('apply 返回的 feeds 有 3 条', a1.feeds.length === 3, String(a1.feeds.length));

  // 新加的源必须归属到该领域，且 builtin=false
  const after1 = S.loadFeeds().feeds.filter(function (f) {
    return earthUrls.indexOf(f.url) !== -1;
  });
  ok('★ 新加的 3 个源都进了 feeds.json', after1.length === 3, String(after1.length));
  const wrongDomain = after1.filter(function (f) { return f.domain !== dom.id; });
  ok('★ 新加的源 domain 字段 = 该领域 id', wrongDomain.length === 0,
    JSON.stringify(wrongDomain.map(function (f) { return f.domain; })));
  const wrongBuiltin = after1.filter(function (f) { return f.builtin !== false; });
  ok('★ 新加的源 builtin = false', wrongBuiltin.length === 0,
    JSON.stringify(wrongBuiltin.map(function (f) { return f.builtin; })));
  const wrongEnabled = after1.filter(function (f) { return f.enabled !== true; });
  ok('新加的源默认启用', wrongEnabled.length === 0, String(wrongEnabled.length));

  // 再 apply 一次同样的 URL：全部 skipped，不是错误
  const a2 = M.applySuggestedFeeds(dom.id, earthUrls);
  ok('★ 重复 apply：added = 0', a2.added === 0, String(a2.added));
  ok('★ 重复 apply：skipped = 3（已存在的算跳过，不算错误）', a2.skipped === 3, String(a2.skipped));
  ok('★ 重复 apply：failed = 0（跳过不是失败）', a2.failed === 0, String(a2.failed));

  // 混合：1 个已在 + 1 个不在推荐列表 + 1 个非法 URL
  const a3 = M.applySuggestedFeeds(dom.id, [
    earthUrls[0],                                   // 已存在 → skipped
    'https://example.com/not-a-recommended-feed',   // 不在推荐列表 → failed
    'not a url',                                     // 非法 → failed
  ]);
  ok('★ 混合 apply：skipped = 1（已存在的那个）', a3.skipped === 1, String(a3.skipped));
  ok('★ 混合 apply：failed = 2（不在推荐列表 + 非法地址）', a3.failed === 2, String(a3.failed));
  ok('★ 混合 apply：added = 0', a3.added === 0, String(a3.added));
  ok('部分失败不影响其他：失败项各自带原因',
    a3.failedItems.length === 2 && a3.failedItems.filter(function (x) { return !x.reason; }).length === 0,
    JSON.stringify(a3.failedItems));

  // 不属于推荐列表的 URL 不能被偷偷加进来（apply 的语义是「订阅推荐」）
  const smuggled = S.loadFeeds().feeds.filter(function (f) {
    return f.url === 'https://example.com/not-a-recommended-feed';
  });
  ok('★ 不在推荐列表里的 URL 不会被 apply 加进去', smuggled.length === 0, String(smuggled.length));

  // 部分成功：1 个新的 + 1 个坏的
  const otherUrls = M.suggestFeedsForDomain({ id: 'x', name: '医学影像', desc: '' })
    .feeds.map(function (f) { return f.url; });
  const a4 = M.applySuggestedFeeds(dom.id, [otherUrls[0], 'ht!tp://bad']);
  ok('★ 部分成功：added = 1 且 failed = 1（不因一个失败就全不做）',
    a4.added === 1 && a4.failed === 1,
    JSON.stringify({ added: a4.added, failed: a4.failed }));
  ok('部分成功的那个源确实落盘了',
    S.loadFeeds().feeds.filter(function (f) { return f.url === otherUrls[0]; }).length === 1);

  // 不存在的领域 → 抛错（不是静默成功）
  let notFoundThrew = false;
  try { M.applySuggestedFeeds('d-does-not-exist-xyz', earthUrls); } catch (e) {
    notFoundThrew = e.code === 'DOMAIN_NOT_FOUND' || /领域不存在/.test(e.message);
  }
  ok('★ 给不存在的领域 apply 会报错（不静默成功）', notFoundThrew);

  // 空 urls：全 0，不崩
  const a5 = M.applySuggestedFeeds(dom.id, []);
  ok('空 urls 返回 0/0/0 且不抛异常',
    a5.added === 0 && a5.skipped === 0 && a5.failed === 0);

  // alreadyAdded 标记：已加过的源要被标出来，前端才能置灰
  const rAfter = M.suggestFeedsForDomain({ id: dom.id, name: '岩土工程', desc: '' });
  const stillNotAdded = rAfter.feeds.filter(function (f) { return !f.alreadyAdded; });
  ok('★ 已订阅的源在推荐里被标记 alreadyAdded（前端据此置灰）',
    stillNotAdded.length === 0, JSON.stringify(stillNotAdded.map(function (f) { return f.url; })));

  /* ================= 6. 兜底：文件缺失 / 损坏 ================= */
  section('6. 兜底：配置缺失 / 损坏时功能不中断');

  fs.rmSync(DOMAIN_FEEDS_FILE, { force: true });
  const M2 = await fresh('./src/lib/domain-feeds.js');
  const rebuilt = M2.loadDomainFeeds();
  ok('★ 删除 domain-feeds.json 后自动用内置表重建并落盘',
    fs.existsSync(DOMAIN_FEEDS_FILE) && rebuilt.mappings.length >= 5,
    String(rebuilt.mappings.length));
  const rRebuilt = M2.suggestFeedsForDomain({ id: 'd-x', name: '岩土工程', desc: '' });
  ok('重建后「岩土工程」仍能匹配到 earth（兜底不是残废）',
    rRebuilt.matched === 'earth', rRebuilt.matched);
  ok('重建后仍返回真实条目数', rRebuilt.feeds.length > 0 && rRebuilt.feeds[0].itemCount > 0,
    JSON.stringify(rRebuilt.feeds.map(function (f) { return f.itemCount; })));

  fs.writeFileSync(DOMAIN_FEEDS_FILE, '{ 这不是合法 JSON ');
  const M3 = await fresh('./src/lib/domain-feeds.js');
  let brokenCrashed = false;
  let brokenCfg = null;
  try { brokenCfg = M3.loadDomainFeeds(); } catch { brokenCrashed = true; }
  ok('★ domain-feeds.json 损坏时不抛异常', !brokenCrashed);
  ok('损坏时退回内置表（仍有映射）', !brokenCrashed && brokenCfg.mappings.length >= 5,
    String(brokenCfg && brokenCfg.mappings.length));
  const rBroken = M3.suggestFeedsForDomain({ id: 'd-x', name: '岩土工程', desc: '' });
  ok('损坏时「岩土工程」仍能拿到推荐源', rBroken.matched === 'earth' && rBroken.feeds.length > 0,
    rBroken.matched);

  // 结构非法（mappings 不是数组）
  fs.writeFileSync(DOMAIN_FEEDS_FILE, JSON.stringify({ foo: 1 }));
  const M4 = await fresh('./src/lib/domain-feeds.js');
  ok('结构非法时退回内置表', M4.loadDomainFeeds().mappings.length >= 5);

  // 映射里全是非法 URL → 该映射被丢弃，不返回点了会失败的源
  fs.writeFileSync(DOMAIN_FEEDS_FILE, JSON.stringify({
    version: 1,
    verifiedAt: '2026-12-13',
    mappings: [
      { domain: 'bogus', aliases: ['测试领域xyz'], feeds: [{ name: '坏源', url: 'ftp://nope' }] },
      { domain: 'earth', aliases: ['岩土'], feeds: [{ name: '好源', url: 'https://www.sciencedaily.com/rss/earth_climate.xml', verified: true, itemCount: 60 }] },
    ],
  }));
  const M5 = await fresh('./src/lib/domain-feeds.js');
  const c5 = M5.loadDomainFeeds();
  ok('非法 URL 的映射被丢弃（只剩 1 个有效映射）', c5.mappings.length === 1,
    String(c5.mappings.length));
  const rBogus = M5.suggestFeedsForDomain({ id: 'd-x', name: '测试领域xyz', desc: '' });
  ok('★ 只有非法源时返回空 + 说明（不返回点了就失败的假源）',
    rBogus.feeds.length === 0 && !!rBogus.message, rBogus.message);

  // 还原真实配置，后面的断言都基于真实文件
  fs.writeFileSync(DOMAIN_FEEDS_FILE, backups.get(DOMAIN_FEEDS_FILE));

  /* ================= 7. 零 Key：不依赖 AI ================= */
  section('7. 零 Key：推荐源完全不依赖 AI');

  const aiCfg = JSON.parse(fs.readFileSync(AI_FILE, 'utf8'));
  const aiWasEnabled = aiCfg.enabled;
  aiCfg.enabled = false;
  fs.writeFileSync(AI_FILE, JSON.stringify(aiCfg, null, 2));

  const M6 = await fresh('./src/lib/domain-feeds.js');
  const rZeroKey = M6.suggestFeedsForDomain({ id: 'd-x', name: '岩土工程', desc: '' });
  ok('★ AI 关闭时推荐源照常工作（matched=earth）', rZeroKey.matched === 'earth', rZeroKey.matched);
  ok('★ AI 关闭时条目数仍是真实值', rZeroKey.feeds.length === 3,
    JSON.stringify(rZeroKey.feeds.map(function (f) { return f.itemCount; })));

  // 源码层面确认没有引入 AI 模块
  const srcOfFeeds = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'domain-feeds.js'), 'utf8');
  ok('★ domain-feeds.js 没有 import ai.js（零 Key 的结构性保证）',
    !/from\s+['"]\.\/ai\.js['"]/.test(srcOfFeeds));

  aiCfg.enabled = aiWasEnabled;
  fs.writeFileSync(AI_FILE, JSON.stringify(aiCfg, null, 2));

  /* ================= 8. 服务器路由存在性 ================= */
  section('8. server.js 路由接线');

  const srvSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  ok('GET /api/domains/:id/suggested-feeds 路由存在',
    /suggested-feeds\$/m.test(srvSrc) || /\\\/suggested-feeds/.test(srvSrc));
  ok('POST /api/domains/:id/feeds/apply 路由存在',
    /feeds\\\/apply/.test(srvSrc));
  ok('POST /api/domain-feeds/verify 路由存在',
    /p === '\/api\/domain-feeds\/verify'/.test(srvSrc));
  ok('GET /api/domains 内联 feedCount（卡片显示 N 个资讯源）',
    /feedCount: feedCounts\[d\.id\]/.test(srvSrc));
  // 卡片数字必须与点进去看到的行数一致：统计「全部源」而不是「只算启用的」。
  // 否则禁用一个源后卡片显示 2、列表却是 3 行，用户会以为哪边算错了。
  //
  // 注意写法：不能用 slice(indexOf('const feedCounts'), indexOf('const domains = cfg.domains.map'))
  // ——后者在文件里更早出现时 slice 会得到空串，任何 !test 断言都会「通过」（恒真断言）。
  // 这里改成取从 feedCounts 声明起固定 700 字符的窗口，并先断言窗口非空且确实包含计数语句。
  const fcAt = srvSrc.indexOf('const feedCounts');
  const fcWindow = fcAt === -1 ? '' : srvSrc.slice(fcAt, fcAt + 700);
  ok('前置条件：能取到 feedCount 计算代码块（否则下面两条恒真）',
    fcWindow.length > 100 && /feedCounts\[f\.domain\]/.test(fcWindow),
    String(fcWindow.length));
  ok('★ feedCount 统计语句存在', /feedCounts\[f\.domain\] = \(feedCounts\[f\.domain\] \|\| 0\) \+ 1/.test(fcWindow));
  ok('★ feedCount 口径 = 该领域全部源（含已禁用），与列表行数一致',
    !/if \(f\.enabled === false\) continue/.test(fcWindow));
  ok('suggested-feeds 支持草稿查询（?name=），向导未保存也能看推荐',
    /searchParams\.get\('name'\)/.test(srvSrc));

  // 前端：第 2 步确实调用了推荐接口
  const dmSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'DomainManager.vue'), 'utf8');
  ok('前端 DomainManager 调用 suggestedFeeds', /api\.suggestedFeeds\(/.test(dmSrc));
  ok('前端 DomainManager 调用 applySuggestedFeeds', /api\.applySuggestedFeeds\(/.test(dmSrc));
  ok('前端显示真实条目数（itemCount）', /f\.itemCount/.test(dmSrc));
  ok('前端有「暂时没有预置资讯源」的空态文案', /暂时没有预置资讯源/.test(dmSrc));
  ok('前端领域卡片显示资讯源数量', /d\.feedCount/.test(dmSrc));

  // 无障碍：第 2 步里的每个勾选框都必须有 aria-label。
  // 这里刻意不用「每个 input 标签里找 aria-label」的正则——属性值里会出现 `>`（如
  // `pickedFeeds.length > 0`），按 `[^>]*` 截断会误判。改成数个数：
  // 第 2 步模板里有 N 个勾选框，就必须有至少 N 个 aria-label。
  const step2Start = dmSrc.indexOf('<!-- 第 2 步：想从哪找 -->');
  const step2End = dmSrc.indexOf('<!-- 第 3 步');
  ok('能在模板里定位到第 2 步（否则下面的断言无意义）',
    step2Start !== -1 && step2End > step2Start, step2Start + '/' + step2End);
  const step2 = dmSrc.slice(step2Start, step2End);
  const boxCount = (step2.match(/type="checkbox"/g) || []).length;
  const ariaCount = (step2.match(/aria-label=/g) || []).length;
  ok('第 2 步确实有 3 个勾选框（GitHub / 全选 / 单个源）', boxCount === 3, String(boxCount));
  ok('★ 第 2 步每个勾选框都有 aria-label（数量不少于勾选框数）',
    ariaCount >= boxCount, ariaCount + ' 个 aria-label vs ' + boxCount + ' 个勾选框');

  /* ================= 收尾 ================= */
  section('清理');
  for (const id of created) {
    try { D.removeDomain(id); } catch (e) { console.log('  清理 ' + id + ' 失败：' + e.message); }
  }
  const leftover = D.loadDomains().domains.filter(function (d) { return created.indexOf(d.id) !== -1; });
  ok('临时领域已全部删除', leftover.length === 0,
    JSON.stringify(leftover.map(function (d) { return d.id; })));

  // 测试加进去的源要删掉（契约：测试完从 feeds.json 里删掉）
  const testUrls = earthUrls.concat(otherUrls);
  const cur = S.loadFeeds();
  const before = cur.feeds.length;
  const keep = cur.feeds.filter(function (f) { return testUrls.indexOf(f.url) === -1 || f.builtin; });
  if (keep.length !== before) {
    fs.writeFileSync(FEEDS_FILE, JSON.stringify({ version: cur.version, feeds: keep }, null, 2));
  }
  const stillThere = S.loadFeeds().feeds.filter(function (f) {
    return testUrls.indexOf(f.url) !== -1 && !f.builtin;
  });
  ok('测试加进去的资讯源已清理', stillThere.length === 0,
    JSON.stringify(stillThere.map(function (f) { return f.url; })));

  // domains.json 恢复为内置领域
  const finalDomains = D.loadDomains().domains;
  ok('domains.json 只剩内置领域（8 个）',
    finalDomains.filter(function (d) { return !d.builtin; }).length === 0,
    JSON.stringify(finalDomains.filter(function (d) { return !d.builtin; }).map(function (d) { return d.id; })));

  restoreAll();
  console.log('\n' + '─'.repeat(60));
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  if (fail) {
    console.log('\n失败项：');
    for (const f of failures) console.log('  · ' + f);
    process.exitCode = 1;
  } else {
    console.log('Round 4 回归：全部通过');
  }
} catch (e) {
  restoreAll();
  console.error('\n验证脚本自身出错：', e);
  process.exitCode = 1;
}

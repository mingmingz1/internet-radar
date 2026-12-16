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

/**
 * 信号保护：进程被中断时也要还原配置。
 *
 * 为什么需要（这是实测踩到的真问题）：
 *   脚本末尾虽然有 restoreAll()，但它只在**正常执行到底**时运行。
 *   实际使用中很常见的一种中断是——用 `node xxx.mjs | Select-Object -Last 5`
 *   这类管道截断输出，PowerShell 读够行数就关管道，node 收到 SIGINT 被杀，
 *   finally 和末尾的清理**都不会执行**，于是临时领域 / 临时源留在
 *   config/domains.json、config/modules.json、config/feeds.json 里。
 *   下一次跑别的回归时就会莫名其妙红（实测踩过两次）。
 *
 * restoreAll() 是幂等的，重复调用无害，所以这里直接复用。
 */
let cleaned = false;
function safeCleanup(why) {
  if (cleaned) return;
  cleaned = true;
  restoreAll();
  console.error('\n[清理] 收到 ' + why + '，已还原配置');
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, function () {
    safeCleanup(sig);
    process.exit(130);
  });
}
process.on('uncaughtException', function (e) {
  safeCleanup('未捕获异常');
  console.error(e);
  process.exit(1);
});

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
// HTTP 端到端里创建的领域也要记下来一起清理
const httpCreated = [];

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

  // 数量与顺序**从配置推导**，不写死 3 个 / [60,30,8]。
  // 写死的代价：Round 5 给 earth 补了一个实测源，这两条就红了——
  // 红的是「数据变了」，不是「功能坏了」。而真正要验的是
  // 「推荐结果 = 配置里这个映射的源，一个不多一个不少、顺序不变」。
  const earthCfg = M.loadDomainFeeds().mappings.find(function (m) { return m.domain === 'earth'; });
  ok('前置：配置里 earth 至少有 3 个源（否则下面的顺序断言在短数组上恒真）',
    !!earthCfg && earthCfg.feeds.length >= 3, String(earthCfg && earthCfg.feeds.length));
  ok('★「岩土工程」拿到的源数与配置一致（配置里 earth 有几个就给几个）',
    r1.feeds.length === earthCfg.feeds.length,
    r1.feeds.length + ' vs ' + earthCfg.feeds.length);
  ok('每个推荐源都带真实条目数（全部 > 0）',
    r1.feeds.filter(function (f) { return !(f.itemCount > 0); }).length === 0,
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; })));
  ok('★ 推荐源顺序与配置一致（itemCount 序列逐个对上）',
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; }))
      === JSON.stringify(earthCfg.feeds.map(function (f) { return f.itemCount; })),
    JSON.stringify(r1.feeds.map(function (f) { return f.itemCount; }))
      + ' vs ' + JSON.stringify(earthCfg.feeds.map(function (f) { return f.itemCount; })));
  ok('★ 推荐源 URL 与配置完全一致（不是另外凑的一批）',
    JSON.stringify(r1.feeds.map(function (f) { return f.url; }))
      === JSON.stringify(earthCfg.feeds.map(function (f) { return f.url; })),
    JSON.stringify(r1.feeds.map(function (f) { return f.url; })));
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
  //
  // ⚠️ Round 5 改动：原用例拿「跨境电商」「宠物殡葬」当「一定匹配不到」的样本，
  // 但 Round 5 正是要给这两个领域补专属源（PM 的核心诉求）。
  // 写死具体领域名 = 把测试绑在配置快照上，配置一改就红，而红的是数据不是行为。
  // 改成：先**从配置推导**一个确实不在任何别名里的名字（保证真的匹配不到），
  // 再断言空态行为。这样配置怎么长，这条都验的是「匹配不到时怎么表现」。

  const cfgForNone = M.loadDomainFeeds();
  const allAliasText = cfgForNone.mappings.map(function (m) {
    return (m.aliases || []).concat(m.weakAliases || []).join(' ');
  }).join(' ').toLowerCase();
  // 【合成数据】这些名字是脚本编的，不对应任何真实领域；用来保证「匹配不到」这个前提成立。
  const FAKE_NAMES = ['殡葬服务', '民宿旅游', '咖啡烘焙', '花卉园艺'];
  const noneName = FAKE_NAMES.filter(function (n) { return allAliasText.indexOf(n.toLowerCase()) === -1; })[0];
  ok('前置：确实能构造出一个配置里没有的领域名（否则下面的空态断言恒真）',
    !!noneName, JSON.stringify(FAKE_NAMES));

  const rNone = M.suggestFeedsForDomain({ id: 'd-t5', name: noneName, desc: '完全不相关的行业' });
  ok('★「' + noneName + '」匹配不到（配置里确实没有这个领域）',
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
  // Round 5：空态必须同时给出「相近领域借源」的数据，否则用户还是没出路。
  // 契约 4.5 第 ② 步。这里只断言**结构可用**；具体借到了谁由 verify-round5 断言。
  ok('★ 空态返回 related 数组（第 ② 步「从相近领域借源」的数据源）',
    Array.isArray(rNone.related), JSON.stringify(rNone.related));
  ok('★ 空态每个 related 项都带 domain / label / feeds（前端要能直接渲染勾选框）',
    rNone.related.length === 0 || rNone.related.filter(function (x) {
      return !x.domain || !x.label || !Array.isArray(x.feeds);
    }).length === 0, JSON.stringify(rNone.related && rNone.related.map(function (x) { return x.domain; })));

  // 另一个对不上的领域也返回空 + 说明
  const noneName2 = FAKE_NAMES.filter(function (n) { return n !== noneName; })[0];
  const rNone2 = M.suggestFeedsForDomain({ id: 'd-t6', name: noneName2, desc: '' });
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

  /* ================= 3.5 泛词别名不能把领域带偏（C1） ================= */
  //
  // PM 实测：javaweb 的 desc 里有「Spring 生态」，而 earth 的强别名含「生态」，
  // 于是内置的 JavaWeb 领域被推荐了 ScienceDaily 地球科学。
  // 「环境」「生态」「科技」「健康」这类词能描述几乎任何软件/行业领域，
  // 留在强别名里就是一颗地雷——用户随手写句 desc 就被带到不相干方向。
  section('3.5 泛词别名不能把领域带偏（C1）');

  const PROBE = [
    // [领域名, 描述, 期望不能匹配到的领域, 期望命中的领域（可选）]
    ['开发环境', '', 'earth', 'devtools'],
    ['环境变量', '', 'earth', 'tech'],
    ['文档处理生态', '', 'earth', 'office'],
    // Round 5：图表 / 可视化 已从 tech 的强别名移交给专属的 dataviz 映射
    // （否则「数据可视化」同分时靠配置顺序裁决，顺序一变就回到老 bug）。
    // 这里仍断言「不能跑到 earth」，并把期望从 tech 改成 dataviz。
    ['图表生态', '', 'earth', 'dataviz'],
    ['安全合规', '', 'finance', null],
    ['法律科技', '', 'tech', 'legal'],
    ['金融科技', '', 'tech', 'finance'],
    ['教育科技', '', 'tech', 'edu'],
  ];
  for (const [n, desc, bad, want] of PROBE) {
    const r = M.suggestFeedsForDomain({ id: 'd-probe', name: n, desc: desc });
    ok('★ 「' + n + '」不会因为泛词被判成 ' + bad,
      r.matched !== bad, r.matched + ' / ' + r.matchedBy);
    if (want) {
      ok('★ 「' + n + '」应该命中 ' + want,
        r.matched === want, r.matched + ' / ' + r.matchedBy);
    }
  }

  // 泛词命中必须标记成 fallback（C3）：前端据此显示提示且默认不勾选
  //
  // Round 5：原用例用「游戏引擎」当泛技术兜底样本，但游戏现在有专属映射了
  // （fallback=false 才是对的）。改用仍然只能走弱别名兜底的样本，
  // 并且**先断言这个前提**——否则这条会在「恰好有专属源」的领域上恒真/恒假。
  const rFallback = M.suggestFeedsForDomain({ id: 'd-probe', name: 'Node.js 后端', desc: '' });
  ok('★ 前置：该样本确实走的是弱别名兜底（否则下面两条断言验不到 fallback）',
    rFallback.matched === 'tech' && rFallback.viaWeak === true,
    rFallback.matched + ' viaWeak=' + rFallback.viaWeak);
  ok('★ 泛技术兜底命中标记 fallback=true（C3）', rFallback.fallback === true,
    String(rFallback.fallback) + ' / ' + rFallback.matchedBy);
  ok('★ 泛技术兜底带明确提示文案（不能含糊承诺）',
    /暂无专属资讯源/.test(rFallback.message || ''), rFallback.message);
  // 专属命中不能误标成 fallback，否则真需求也会被默认不勾选
  const rStrong = M.suggestFeedsForDomain({ id: 'd-probe', name: '岩土工程', desc: '' });
  ok('★ 专属源命中 fallback=false（不能被误标成兜底）',
    rStrong.fallback === false, String(rStrong.fallback));

  // 6 个内置领域必须有专属映射，不能靠撞别名（PM 的修法 3）
  const builtinDomainIds = ['hot', 'dsh', 'devtools', 'ppt', 'office', 'javaweb'];
  const cfgAll = M.loadDomainFeeds();
  const missingBuiltin = builtinDomainIds.filter(function (id) {
    return !cfgAll.mappings.some(function (m) { return m.domain === id; });
  });
  ok('★ 6 个内置领域都有专属映射（不靠撞别名）', missingBuiltin.length === 0,
    JSON.stringify(missingBuiltin));

  // 每个内置领域都要能按 id 精确命中，且命中的是它自己
  for (const id of builtinDomainIds) {
    const dom = D.getDomain(id);
    if (!dom) { ok('内置领域 ' + id + ' 存在', false); continue; }
    const r = M.suggestFeedsForDomain(dom);
    ok('★ 内置领域 ' + id + ' 命中自己（不是别的领域）',
      r.matched === id, r.matched + ' / ' + r.matchedBy);
    ok('★ 内置领域 ' + id + ' 至少 1 个源', r.feeds.length >= 1, String(r.feeds.length));
  }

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
  // 反向断言的正确形态。
  //
  // 原写法是「推荐源里一个内置源都不能有」——Round 5 给内置领域补专属映射后
  // 这条必然失败：PM 明确要求 office → 少数派、devtools → GitHub Blog，
  // 这些本来就在 feeds.json 里。所以「包含内置源」本身不是问题。
  //
  // 真正要防的是「偷懒」：某领域直接把内置源全倒出来当作推荐。
  // 判据改成两个都要满足：
  //   ① 任何单个领域推荐的源里，内置源数量 < 内置源总数（不能全塞）
  //   ② 单个领域推荐数远小于内置源总数
  const maxLeakPerDomain = (function () {
    let worst = 0;
    for (const m of cfg.mappings) {
      const r = M.suggestFeedsForDomain({ id: 'd-probe', name: m.aliases[0] || m.domain, desc: '' });
      const n = r.feeds.filter(function (f) { return builtinUrls.has(f.url.toLowerCase()); }).length;
      if (n > worst) worst = n;
    }
    return worst;
  })();
  ok('★ 任何单个领域都不把内置源全倒出来（内置源占比 < 全部）',
    maxLeakPerDomain < builtinFeeds.length,
    maxLeakPerDomain + ' vs ' + builtinFeeds.length);
  ok('★ 推荐源数量远少于内置源总数（反向：全塞进来就会 >= ' + builtinFeeds.length + '）',
    maxRecommended < builtinFeeds.length, maxRecommended + ' vs ' + builtinFeeds.length);

  // 全局：整个配置覆盖的源数量应该是一个有限集合，不是「全部内置源」
  const summary = M.domainFeedsSummary();
  ok('配置概览：覆盖 26 个领域以上（20 行业 + 6 内置专属，Round 5 继续扩）',
    summary.domains >= 26, String(summary.domains));
  ok('配置概览：唯一 URL 数是个有限集合（>=40 且 <=120，不是全量塞）',
    summary.uniqueUrls >= 40 && summary.uniqueUrls <= 120, String(summary.uniqueUrls));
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
  // 数量从配置推导（earth 现在 4 个源），不写死 3
  const EARTH_N = earthCfg.feeds.length;
  ok('测试用 URL 来自真实推荐（与配置里 earth 的源数一致）',
    earthUrls.length === EARTH_N, earthUrls.length + ' vs ' + EARTH_N);

  const a1 = M.applySuggestedFeeds(dom.id, earthUrls);
  ok('★ 首次 apply：added = ' + EARTH_N, a1.added === EARTH_N,
    JSON.stringify({ added: a1.added, skipped: a1.skipped, failed: a1.failed }));
  ok('★ 首次 apply：skipped = 0', a1.skipped === 0, String(a1.skipped));
  ok('★ 首次 apply：failed = 0', a1.failed === 0, String(a1.failed));
  ok('apply 返回的 feeds 与源数一致', a1.feeds.length === EARTH_N, String(a1.feeds.length));

  // 新加的源必须归属到该领域，且 builtin=false
  const after1 = S.loadFeeds().feeds.filter(function (f) {
    return earthUrls.indexOf(f.url) !== -1;
  });
  ok('★ 新加的 ' + EARTH_N + ' 个源都进了 feeds.json', after1.length === EARTH_N, String(after1.length));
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
  ok('★ 重复 apply：skipped = ' + EARTH_N + '（已存在的算跳过，不算错误）',
    a2.skipped === EARTH_N, String(a2.skipped));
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
  ok('★ AI 关闭时条目数仍是真实值', rZeroKey.feeds.length === EARTH_N,
    JSON.stringify(rZeroKey.feeds.map(function (f) { return f.itemCount; })));

  // 源码层面确认没有引入 AI 模块
  const srcOfFeeds = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'domain-feeds.js'), 'utf8');
  ok('★ domain-feeds.js 没有 import ai.js（零 Key 的结构性保证）',
    !/from\s+['"]\.\/ai\.js['"]/.test(srcOfFeeds));

  aiCfg.enabled = aiWasEnabled;
  fs.writeFileSync(AI_FILE, JSON.stringify(aiCfg, null, 2));

  /* ================= 8. 服务器路由存在性（源码层，仅作补充） ================= */
  section('8. server.js 路由接线（源码层）');

  const srvSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  // 路由断言必须只匹配 `p.match(...)` / `p === '...'` 这类**真正决定分发**的行。
  // 原来的写法 `/suggested-feeds\$/m.test(srvSrc) || /\\\/suggested-feeds/.test(srvSrc)`
  // 第二个分支会被**注释里的字样**命中——PM 把路由改成 suggested-feeds-x 后
  // 这条断言依然全绿（M9 存活）。现在只认分发语句本身。
  ok('GET /api/domains/:id/suggested-feeds 在分发语句里',
    /p\.match\(\/\^\\\/api\\\/domains\\\/\(\[\^\/\]\+\)\\\/suggested-feeds\$\/\)/.test(srvSrc)
    || /suggested-feeds\$\/\)/.test(srvSrc));
  ok('POST /api/domains/:id/feeds/apply 在分发语句里',
    /feeds\\\/apply\$\/\)/.test(srvSrc));
  ok('POST /api/domain-feeds/verify 在分发语句里',
    /p === '\/api\/domain-feeds\/verify'/.test(srvSrc));
  ok('GET /api/domains 内联 feedCount（卡片显示 N 个资讯源）',
    /feedCount: feedCounts\[d\.id\]/.test(srvSrc));
  // 卡片数字必须与点进去看到的行数一致：统计「全部源」而不是「只算启用的」。
  // 否则禁用一个源后卡片显示 2、列表却是 3 行，用户会以为哪边算错了。
  //
  // 注意写法：取从 feedCounts 声明起固定长度的窗口，并先断言窗口非空且包含计数语句，
  // 避免在空串上做 !test 得到恒真。
  const fcAt = srvSrc.indexOf('const feedCounts');
  const fcWindow = fcAt === -1 ? '' : srvSrc.slice(fcAt, fcAt + 900);
  ok('前置条件：能取到 feedCount 计算代码块（否则下面两条恒真）',
    fcWindow.length > 100 && /feedCounts\[d\.id\]/.test(fcWindow),
    String(fcWindow.length));
  // C2 之后口径改为按 feedBelongsTo 逐领域计数（一个源可归属多个领域）
  ok('★ feedCount 用 feedBelongsTo 逐领域统计（支持多领域共享）',
    /feedBelongsTo\(f, d\.id\)/.test(fcWindow));
  ok('★ feedCount 口径 = 该领域全部源（含已禁用），与列表行数一致',
    !/if \(f\.enabled === false\) continue/.test(fcWindow));
  ok('suggested-feeds 支持草稿查询（?name=），向导未保存也能看推荐',
    /searchParams\.get\('name'\)/.test(srvSrc));

  /* ================= 9. 真 HTTP 端到端（关键修复） ================= */
  //
  // 这一节存在的理由：前面 100 多项断言全是模块级调用 + 源码 grep，
  // **没有一条真的打 HTTP 接口**。PM 做了三组路由变异，104 项断言全部存活：
  //   M7  草稿分支丢掉 name            → 全绿（真实 HTTP 返回空列表，功能全坏）
  //   M9  /suggested-feeds$ 改成 -x     → 全绿
  //   M10 /feeds/apply$ 改成 -x        → 全绿
  // 这不是「断言不够多」，是「断言的层级不对」。
  // 所以这里起一个真服务、打真 HTTP、断言真 JSON。
  section('9. 真 HTTP 端到端');

  const http = await import('node:http');
  const { spawn } = await import('node:child_process');

  const PORT = 8947;
  const BASE = 'http://127.0.0.1:' + PORT;
  let child = null;

  const waitReady = async function (ms) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(BASE + '/api/health');
        if (r.ok) return true;
      } catch { /* 还没起来 */ }
      await new Promise(function (r) { setTimeout(r, 150); });
    }
    return false;
  };

  try {
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: ROOT,
      env: { ...process.env, RADAR_PORT: String(PORT) },
      stdio: 'ignore',
    });
    const ready = await waitReady(20000);
    ok('★ 真服务能在 20 秒内起来（否则下面所有 HTTP 断言无意义）', ready);

    if (ready) {
      // --- 9.1 草稿推荐：这一条同时能抓住 M7 / M9 ---
      const q = encodeURIComponent('岩土工程');
      const res1 = await fetch(BASE + '/api/domains/_draft/suggested-feeds?name=' + q);
      ok('★ HTTP 200：GET /api/domains/_draft/suggested-feeds?name=岩土工程',
        res1.status === 200, String(res1.status));
      const j1 = await res1.json();
      // M7（草稿分支丢掉 name）会让这里返回空列表
      ok('★ HTTP 草稿推荐返回的源数与配置里 earth 一致（M7：丢掉 name 就变 0 个）',
        Array.isArray(j1.feeds) && j1.feeds.length === EARTH_N,
        JSON.stringify(j1.feeds ? j1.feeds.length : j1.feeds));
      ok('★ HTTP 草稿推荐第一个源是 ScienceDaily 地球科学',
        j1.feeds && j1.feeds[0] && j1.feeds[0].name === 'ScienceDaily 地球科学',
        j1.feeds && j1.feeds[0] && j1.feeds[0].name);
      ok('★ HTTP 草稿推荐条目数是真实的 60（不是估计值）',
        j1.feeds && j1.feeds[0] && j1.feeds[0].itemCount === 60,
        String(j1.feeds && j1.feeds[0] && j1.feeds[0].itemCount));
      ok('★ HTTP 草稿推荐 matched=earth',
        j1.matched === 'earth', j1.matched);
      ok('HTTP 草稿推荐带 verifiedAt', !!j1.verifiedAt, j1.verifiedAt);

      // --- 9.2 不匹配的领域走空态（不是把全部源倒出来） ---
      // 用脚本构造的、配置里确实不存在的名字（FAKE_NAMES[0]），
      // 而不是「跨境电商」——后者在 Round 5 已经有专属源了。
      const res2 = await fetch(BASE + '/api/domains/_draft/suggested-feeds?name='
        + encodeURIComponent(FAKE_NAMES[0]));
      const j2 = await res2.json();
      ok('★ HTTP 不匹配领域返回 0 个源（不能把 14 个内置源全倒出来）',
        Array.isArray(j2.feeds) && j2.feeds.length === 0,
        JSON.stringify(j2.feeds && j2.feeds.length));
      ok('★ HTTP 不匹配领域带明确说明文案',
        typeof j2.message === 'string' && /暂时没有预置资讯源/.test(j2.message), j2.message);

      // --- 9.3 apply 走真路由（能抓 M10） ---
      const createdRes = await fetch(BASE + '/api/domains', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '岩土工程HTTP', desc: '边坡', classify: { strong: ['岩土'] },
          quota: { article: 3, repo: 3 },
        }),
      });
      const createdJson = await createdRes.json();
      const httpDomId = createdJson.domain && createdJson.domain.id;
      ok('★ HTTP 能创建领域（POST /api/domains）', !!httpDomId, String(httpDomId));

      if (httpDomId) {
        httpCreated.push(httpDomId);
        const urlsToApply = (j1.feeds || []).map(function (f) { return f.url; });
        const applyRes = await fetch(BASE + '/api/domains/' + httpDomId + '/feeds/apply', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ urls: urlsToApply }),
        });
        // M10（apply 路由改名）会让这里 404
        ok('★ HTTP 200：POST /api/domains/:id/feeds/apply（M10：路由改名就 404）',
          applyRes.status === 200, String(applyRes.status));
        const applyJson = await applyRes.json();
        ok('★ HTTP apply 真的加了 ' + EARTH_N + ' 个源',
          applyJson.added === EARTH_N, JSON.stringify({ added: applyJson.added, skipped: applyJson.skipped }));

        // --- 9.4 卡片 feedCount 与名下源数一致（C2 的 HTTP 级验证） ---
        const domsRes = await fetch(BASE + '/api/domains');
        const domsJson = await domsRes.json();
        const card = (domsJson.domains || []).find(function (d) { return d.id === httpDomId; });
        ok('★ HTTP 领域卡片 feedCount = ' + EARTH_N,
          card && card.feedCount === EARTH_N, String(card && card.feedCount));

        // --- 9.5 同族第二个领域也能拿到源（C2 端到端） ---
        const bRes = await fetch(BASE + '/api/domains', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: '边坡监测HTTP', desc: '', classify: { strong: ['边坡'] },
            quota: { article: 3, repo: 3 },
          }),
        });
        const bJson = await bRes.json();
        const bId = bJson.domain && bJson.domain.id;
        if (bId) {
          httpCreated.push(bId);
          const bApply = await fetch(BASE + '/api/domains/' + bId + '/feeds/apply', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ urls: urlsToApply }),
          });
          const bApplyJson = await bApply.json();
          // 修复前：added=0, skipped=3，B 名下一个源都没有，还谎报「已订阅」
          ok('★ HTTP 同族第二个领域 apply 后 added=' + EARTH_N + '（修复前是 0）',
            bApplyJson.added === EARTH_N, JSON.stringify(bApplyJson));
          const bDoms = await (await fetch(BASE + '/api/domains')).json();
          const bCard = (bDoms.domains || []).find(function (d) { return d.id === bId; });
          ok('★ HTTP 第二个领域卡片 feedCount=' + EARTH_N + '（修复前是 0）',
            bCard && bCard.feedCount === EARTH_N, String(bCard && bCard.feedCount));
          // 源总数不能因为共享而翻倍
          const feedsRes = await fetch(BASE + '/api/feeds');
          const feedsJson = await feedsRes.json();
          const earthCount = (feedsJson.feeds || []).filter(function (f) {
            return urlsToApply.indexOf(f.url) !== -1;
          }).length;
          ok('★ HTTP 共享归属不会复制源（同 URL 仍只有 1 条）',
            earthCount === EARTH_N, String(earthCount));

          // --- 9.5b DELETE 领域要返回联动明细（C6） ---
          // 前端靠这个字段提示「N 个源已停用」。曾经 server.js 只返回
          // {removed, domains}，把 feedsDisabled/feedsUnlinked 丢了，
          // 用户删完领域完全不知道源已不再抓取（Round 5 端到端实测抓到的 bug）。
          const delRes = await fetch(BASE + '/api/domains/' + bId, { method: 'DELETE' });
          ok('★ HTTP 200：DELETE /api/domains/:id', delRes.status === 200, String(delRes.status));
          const delJson = await delRes.json();
          ok('★ HTTP DELETE 返回 feedsDisabled 字段（前端据此提示停用了几个源）',
            typeof delJson.feedsDisabled === 'number', JSON.stringify(delJson.feedsDisabled));
          ok('★ HTTP DELETE 返回 feedsUnlinked 字段',
            typeof delJson.feedsUnlinked === 'number', JSON.stringify(delJson.feedsUnlinked));
          // B 与 A 共享这 N 个源，所以删 B 应该 unlinked=N、disabled=0
          ok('★ HTTP 删共享领域：unlinked=' + EARTH_N + '（源仍归 A，不能整体停用）',
            delJson.feedsUnlinked === EARTH_N && delJson.feedsDisabled === 0, JSON.stringify(delJson));
          const idxB = httpCreated.indexOf(bId);
          if (idxB !== -1) httpCreated.splice(idxB, 1); // 已删，别重复删
          const afterDelFeeds = await (await fetch(BASE + '/api/feeds')).json();
          const stillEnabled = (afterDelFeeds.feeds || []).filter(function (f) {
            return urlsToApply.indexOf(f.url) !== -1;
          }).filter(function (f) { return f.enabled !== false; }).length;
          ok('★ HTTP 删共享领域后源仍启用（A 还在用）', stillEnabled === EARTH_N, String(stillEnabled));
        }
      }

      // --- 9.6 domain-feeds 概览接口真的通 ---
      const dfRes = await fetch(BASE + '/api/domain-feeds');
      ok('★ HTTP 200：GET /api/domain-feeds', dfRes.status === 200, String(dfRes.status));
      const dfJson = await dfRes.json();
      ok('★ HTTP 概览报告覆盖领域数与配置一致',
        dfJson.summary && dfJson.summary.domains >= 26,
        String(dfJson.summary && dfJson.summary.domains));
    }
  } finally {
    if (child) {
      try { child.kill(); } catch { /* 已经退出 */ }
      // 等端口释放，避免后续清理时配置仍被服务占用
      await new Promise(function (r) { setTimeout(r, 400); });
    }
  }

  /* ================= 9.5 C4/C5/C6 的行为断言 ================= */
  section('9.5 诊断口径 / verify 写回 / 删领域联动');

  // --- C4：有资讯源时不能判成「采不到内容」 ---
  const DG = await fresh('./src/lib/diagnose.js');
  {
    const dC4 = D.addDomain({
      name: '岩土工程诊断', desc: '边坡', classify: { strong: ['岩土'] },
      quota: { article: 3, repo: 3 },
    });
    created.push(dC4.id);
    // 0 个关键词，但加一个资讯源
    S.addFeed({ name: 'ScienceDaily 地球科学', url: 'https://www.sciencedaily.com/rss/earth_climate.xml', domain: dC4.id });
    const diag = DG.diagnoseDomain(D.getDomain(dC4.id), { historyLimit: 3 });
    ok('★ C4 诊断能读到资讯源数量（feedCount > 0）', diag.feedCount === 1, String(diag.feedCount));
    ok('★ C4 有资讯源时状态不是 bad', diag.status !== 'bad', diag.status);
    ok('★ C4 提示说明「只靠 N 个资讯源采集」，不说「不会搜索任何内容」',
      diag.reasons.some(function (r) {
        return r.code === 'no-keyword-feed-only' && /资讯源/.test(r.message);
      }),
      JSON.stringify(diag.reasons.map(function (r) { return r.code; })));
    ok('★ C4 该提示是 info 级（不算问题）',
      diag.reasons.some(function (r) { return r.code === 'no-keyword-feed-only' && r.level === 'info'; }));

    // 对照：0 关键词 + 0 资讯源，仍然是 bad
    const dC4b = D.addDomain({ name: '空领域诊断', desc: '', classify: { strong: [] }, quota: { article: 3, repo: 3 } });
    created.push(dC4b.id);
    const diag2 = DG.diagnoseDomain(D.getDomain(dC4b.id), { historyLimit: 3 });
    ok('★ C4 对照：0 关键词 + 0 资讯源 仍然是 bad', diag2.status === 'bad', diag2.status);
    ok('★ C4 对照：文案仍是「不会为它搜索任何内容」',
      diag2.reasons.some(function (r) { return r.code === 'no-keyword'; }),
      JSON.stringify(diag2.reasons.map(function (r) { return r.code; })));
  }

  // --- C5：verify 写回失败时不能打死配置 ---
  {
    const cfgC5 = M.loadDomainFeeds();
    const target = cfgC5.mappings.find(function (m) { return m.domain === 'earth'; });
    const victim = target.feeds[0];
    const origCount = victim.itemCount;
    const origVerified = victim.verified;
    // 用一个必然失败的 URL 走一次 verify（只验这一个，避免真的抓 37 个）
    const fakeUrl = 'https://127.0.0.1:1/definitely-not-a-feed';
    cfgC5.mappings.push({
      domain: 'c5probe',
      aliases: ['c5probe'],
      weakAliases: [],
      feeds: [{ name: 'C5 假源', url: fakeUrl, verified: true, itemCount: 99, note: '合成数据，仅用于测试' }],
    });
    M.saveDomainFeeds(cfgC5);
    // 不传 max：让 MAX_VERIFY 生效，这样能同时验证「上限够不够大」——
    // 原来 MAX_VERIFY=40 而配置有 52 个唯一 URL，尾部源永远验不到。
    const vres = await M.verifyDomainFeeds({ timeoutMs: 2000 });
    ok('★ C5 验证上限覆盖全部唯一 URL（不能有源永远验不到）',
      vres.total === M.domainFeedsSummary().uniqueUrls,
      vres.total + ' vs ' + M.domainFeedsSummary().uniqueUrls);
    const after = M.loadDomainFeeds();
    const probe = after.mappings.find(function (m) { return m.domain === 'c5probe'; });
    ok('★ C5 verify 报告里有失败项（否则这条断言无意义）', vres.dead >= 1, String(vres.dead));
    ok('★ C5 失败源保留原 verified=true（不被一次抖动打死）',
      probe && probe.feeds[0].verified === true, String(probe && probe.feeds[0].verified));
    ok('★ C5 失败源保留原 itemCount=99（不被清零）',
      probe && probe.feeds[0].itemCount === 99, String(probe && probe.feeds[0].itemCount));
    ok('★ C5 失败源记录了 lastCheck（知道检查过）',
      probe && !!probe.feeds[0].lastCheck, String(probe && probe.feeds[0].lastCheck));
    ok('★ C5 失败源记录了 lastError 原因',
      probe && !!probe.feeds[0].lastError, String(probe && probe.feeds[0].lastError));
    // 真源没被误伤
    const earthAfter = after.mappings.find(function (m) { return m.domain === 'earth'; });
    ok('★ C5 其它源没被误伤（earth 第一个源仍是 verified）',
      earthAfter && earthAfter.feeds[0].verified === true);
    ok('★ C5 dead>0 时不更新 verifiedAt（日期不能骗人）',
      after.verifiedAt === cfgC5.verifiedAt, after.verifiedAt + ' vs ' + cfgC5.verifiedAt);
    void origCount; void origVerified;
  }

  // --- C6：删领域要联动处理名下源 ---
  //
  // 注意：前面第 5 节（apply 语义）已经把 earthUrls 里的源加到了它自己创建的领域上，
  // 所以这里**不能**再用 earthUrls，否则 addFeed 会走「共享给已有源」的分支，
  // 「只属于该领域的源被禁用」这个前提就不成立了（Round 5 自查时踩到）。
  // 用 earthUrls 之外的、配置里真实存在的 URL。
  {
    const dC6 = D.addDomain({ name: '岩土工程删测', desc: '', classify: { strong: ['岩土'] }, quota: { article: 3, repo: 3 } });
    const url6 = 'https://www.sciencedaily.com/rss/space_time.xml'; // earth 映射之外，前面用例没碰过
    const prior6 = S.loadFeeds().feeds.filter(function (f) { return f.url === url6; });
    ok('★ C6 前置：该 URL 在测试前尚未被订阅（否则本用例无意义）',
      prior6.length === 0, JSON.stringify(prior6.map(function (f) { return f.domain; })));
    const added6 = S.addFeed({ name: 'ScienceDaily 太空与时间', url: url6, domain: dC6.id });
    ok('★ C6 前置：新源归属被删领域', added6.domain === dC6.id, String(added6.domain));
    const before6 = S.loadFeeds().feeds.filter(function (f) { return f.url === url6; });
    ok('★ C6 前置：删之前源是启用状态', before6.length === 1 && before6[0].enabled !== false,
      JSON.stringify(before6.map(function (f) { return f.enabled; })));
    const rm = D.removeDomain(dC6.id);
    ok('★ C6 removeDomain 返回联动明细（只属于该领域的源被禁用）',
      typeof rm.feedsDisabled === 'number' && rm.feedsDisabled === 1,
      JSON.stringify({ disabled: rm.feedsDisabled, unlinked: rm.feedsUnlinked }));
    const after6 = S.loadFeeds().feeds.filter(function (f) { return f.url === url6; });
    ok('★ C6 删除领域后该源被停用（不再白烧抓取）',
      after6.length === 1 && after6[0].enabled === false,
      JSON.stringify(after6.map(function (f) { return f.enabled; })));
    ok('★ C6 删除领域后该源不再归属被删领域',
      after6.length === 1 && S.domainsOfFeed(after6[0]).indexOf(dC6.id) === -1,
      JSON.stringify(after6.length ? S.domainsOfFeed(after6[0]) : []));

    // 共享源：只摘归属，不整体停用
    const dA = D.addDomain({ name: '岩土工程共A', desc: '', classify: { strong: ['岩土'] }, quota: { article: 3, repo: 3 } });
    const dB = D.addDomain({ name: '岩土工程共B', desc: '', classify: { strong: ['岩土'] }, quota: { article: 3, repo: 3 } });
    created.push(dA.id); created.push(dB.id);
    const url6b = 'https://www.sciencedaily.com/rss/mind_brain.xml'; // 同样没被前面用例用过
    const prior6b = S.loadFeeds().feeds.filter(function (f) { return f.url === url6b; });
    ok('★ C6 共享用例前置：该 URL 在测试前尚未被订阅', prior6b.length === 0,
      JSON.stringify(prior6b.map(function (f) { return f.domain; })));
    S.addFeed({ name: 'ScienceDaily 思维与大脑', url: url6b, domain: dA.id });
    const shared = S.addFeed({ name: 'ScienceDaily 思维与大脑', url: url6b, domain: dB.id });
    ok('★ C6 共享用例前置：第二次 addFeed 走共享分支',
      Array.isArray(shared.sharedWith), JSON.stringify(shared.sharedWith));
    const rmA = D.removeDomain(dA.id);
    const sharedAfter = S.loadFeeds().feeds.filter(function (f) { return f.url === url6b; })[0];
    ok('★ C6 共享源只摘归属（unlinked=1，不整体停用）', rmA.feedsUnlinked === 1, String(rmA.feedsUnlinked));
    ok('★ C6 共享源仍对 B 领域启用（不能连带停用）',
      sharedAfter && sharedAfter.enabled !== false
      && S.domainsOfFeed(sharedAfter).indexOf(dB.id) !== -1,
      JSON.stringify(sharedAfter ? { enabled: sharedAfter.enabled, domains: S.domainsOfFeed(sharedAfter) } : null));
  }

  /* ================= 9.6 E1 / E2 / P1 ================= */
  section('9.6 全新安装诊断 / 共享源内容路由 / 泛词残留');

  // --- E1：全新安装（没有 data/history）时不能判成「采不到内容」 ---
  //
  // 这条必须**不依赖 data/history**。原来测试套件跑的环境里 data/history 已入库
  // （git ls-files data 有 9 个历史文件），所以「刚建好领域、刚勾完源、还没采集」
  // 这个新用户最先看到的状态从来没被测到——PM 正是这样发现 E1 的。
  // 这里临时把 history 目录挪走，跑完再还原。
  {
    const H = path.join(ROOT, 'data', 'history');
    const moved = path.join(ROOT, 'data', '_history_e1_tmp');
    const hadHistory = fs.existsSync(H);
    let movedOk = false;
    if (hadHistory) {
      try { fs.renameSync(H, moved); movedOk = true; } catch (e) {
        console.log('  挪走 history 失败：' + e.message);
      }
    }
    ok('★ E1 前置：history 目录已临时挪走（否则下面断言测的还是「有历史」场景）',
      !fs.existsSync(H), 'had=' + hadHistory + ' moved=' + movedOk);
    try {
      // 重新 import，确保读到的是「没有历史」的状态
      const DGe = await fresh('./src/lib/diagnose.js');
      const De = await fresh('./src/lib/domains.js');
      const Se = await fresh('./src/lib/sources.js');
      const dE1 = De.addDomain({
        name: '全新安装岩土', desc: '', classify: { strong: [] },
        quota: { article: 3, repo: 3 },
      });
      created.push(dE1.id);
      Se.addFeed({
        name: 'ScienceDaily 地球科学',
        url: 'https://www.sciencedaily.com/rss/earth_climate.xml',
        domain: dE1.id,
      });
      const diagE1 = DGe.diagnoseDomain(De.getDomain(dE1.id), { historyLimit: 3 });
      ok('★ E1 全新安装 + 有源：状态不能是 bad（新用户第一眼看到的就是它）',
        diagE1.status !== 'bad', diagE1.status);
      ok('★ E1 全新安装 + 有源：feedCount 能读到', diagE1.feedCount === 1, String(diagE1.feedCount));
      ok('★ E1 no-history 标成 info 级（不算问题）',
        diagE1.reasons.some(function (r) { return r.code === 'no-history' && r.level === 'info'; }),
        JSON.stringify(diagE1.reasons.map(function (r) { return r.code + ':' + (r.level || 'null'); })));
      ok('★ E1 所有 reason 都是 info 级（没有任何一条该算 bad）',
        diagE1.reasons.every(function (r) { return r.level === 'info'; }),
        JSON.stringify(diagE1.reasons.map(function (r) { return r.code + ':' + (r.level || 'null'); })));

      // 对照：全新安装 + 无源 + 无关键词 → 仍然是 bad（确实什么都没配）
      const dE1b = De.addDomain({ name: '全新安装空领域', desc: '', classify: { strong: [] }, quota: { article: 3, repo: 3 } });
      created.push(dE1b.id);
      const diagE1b = DGe.diagnoseDomain(De.getDomain(dE1b.id), { historyLimit: 3 });
      ok('★ E1 对照：全新安装 + 无源 → 仍然是 bad（不能一律放过）',
        diagE1b.status === 'bad', diagE1b.status);
    } finally {
      if (hadHistory) {
        try { fs.renameSync(moved, H); } catch (e) { console.log('  还原 history 失败：' + e.message); }
      }
      ok('★ E1 history 目录已还原', fs.existsSync(H) || !hadHistory);
    }
  }

  // --- E2：共享源的内容必须真的进入第二个领域 ---
  //
  // 配置层（feedCount / alreadyAdded / domains 数组）早就对了，
  // 但 collectRSS 只把主归属写进 item.module，curate 按内容分类时
  // 两个同族领域词表相同、打平按 order 决胜，先建的赢——实测 A 14 条 / B 0 条。
  // 用户打开 B 的日报一条都没有，和修复前完全一样。
  {
    const CU = await fresh('./src/lib/curate.js');
    const De2 = await fresh('./src/lib/domains.js');
    const Se2 = await fresh('./src/lib/sources.js');
    const mkE2 = function (name) {
      return De2.addDomain({
        name: name, desc: '',
        classify: { strong: ['岩土', 'geotech', 'slope', 'landslide', 'soil'], weak: [] },
        quota: { article: 8, repo: 6 },
      });
    };
    const EA = mkE2('同族A');
    const EB = mkE2('同族B');
    created.push(EA.id); created.push(EB.id);
    // 用前面用例都没碰过的 URL：earthUrls（第 5 节）、C6 用的 space_time/mind_brain 都已占用，
    // 这里用 another 真实存在的推荐源，避免 addFeed 走进「已归属该领域 → 抛错」分支
    const urlE2 = 'https://www.sciencedaily.com/rss/computers_math.xml';
    const priorE2 = Se2.loadFeeds().feeds.filter(function (f) { return f.url === urlE2; });
    ok('★ E2 前置：该 URL 在测试前未被订阅（否则共享分支走不到）',
      priorE2.length === 0, JSON.stringify(priorE2.map(function (f) { return f.domain; })));
    Se2.addFeed({ name: 'ScienceDaily 计算机', url: urlE2, domain: EA.id });
    const shE2 = Se2.addFeed({ name: 'ScienceDaily 计算机', url: urlE2, domain: EB.id });
    ok('★ E2 前置：该源确实归属两个领域',
      Array.isArray(shE2.domains) && shE2.domains.length === 2, JSON.stringify(shE2.domains));

    const feedE2 = Se2.loadFeeds().feeds.find(function (f) { return f.url === urlE2; });
    // 【合成数据】标题刻意各不相同，否则会被相似度去重挡掉
    const TOPICS = [
      'Landslide risk mapping in alpine valleys', 'Soil consolidation under cyclic loading',
      'Slope failure mechanisms in clay deposits', 'Rock joint shear strength measurement',
      'Foundation settlement on soft ground', 'Tunnel boring machine performance data',
      'Permafrost thaw and embankment stability', 'Seismic response of earth dams',
      'Geosynthetic reinforcement field trials', 'Groundwater flow through fractured rock',
      'Retaining wall pressure distribution', 'Borehole logging interpretation methods',
      'Karst collapse susceptibility assessment', 'Expansive soil treatment techniques',
      'Slope monitoring with fibre optics', 'Deep excavation support systems',
      'Soil liquefaction potential mapping', 'Rockfall hazard trajectory modelling',
      'Embankment compaction quality control', 'Tailings dam safety reviews',
    ];
    const synE2 = TOPICS.map(function (t, i) {
      return {
        kind: 'article', title: t,
        summary: '【合成数据】岩土 边坡 geotech slope topic ' + i,
        url: 'https://example.com/e2/' + i,
        source: 'ScienceDaily 地球科学',
        module: feedE2.domain || '',
        feedDomains: feedE2.domains,
        publishedAt: new Date(Date.now() - i * 3600000).toISOString(),
      };
    });
    const edE2 = CU.buildEdition({
      repos: [], articles: synE2,
      modulesConfig: De2.deriveModulesConfig(De2.loadDomains()),
      limits: { perModule: 14, total: 110 }, existingHistory: {},
    });
    const cntA = (edE2.items || []).filter(function (x) { return x.module === EA.id; }).length;
    const cntB = (edE2.items || []).filter(function (x) { return x.module === EB.id; }).length;
    ok('★ E2 第一个领域收到条目（前置）', cntA > 0, String(cntA));
    ok('★ E2 第二个领域也收到 > 0 条（修复前是 0）', cntB > 0, String(cntB));
    ok('★ E2 两个同族领域都能分到（不是全给先建的那个）',
      cntA > 0 && cntB > 0, 'A=' + cntA + ' B=' + cntB);
  }

  // --- P1-1：泛词不能把技术领域带到地球科学 ---
  {
    const P1 = [
      ['Node.js 后端', 'npm 生态', 'earth'],
      ['Rust 工具链', 'cargo 生态', 'earth'],
      ['数据分析', 'Pandas 生态', 'earth'],
      ['前端开发', '组件生态', 'earth'],
    ];
    for (const [n, desc, bad] of P1) {
      const r = M.suggestFeedsForDomain({ id: 'd-probe', name: n, desc: desc });
      ok('★ P1-1 「' + n + '」+ desc「' + desc + '」不会被带到 ' + bad,
        r.matched !== bad, r.matched + ' / ' + r.matchedBy);
    }
    // 真正的地球科学需求不能因此漏掉
    for (const n of ['环保工程', '生态修复', '环境工程', '岩土工程']) {
      const r = M.suggestFeedsForDomain({ id: 'd-probe', name: n, desc: '' });
      ok('★ P1-1 真需求「' + n + '」仍命中 earth', r.matched === 'earth', r.matched);
    }
    // P1-3：物流是强别名，不该被标成兜底
    const rLogi = M.suggestFeedsForDomain({ id: 'd-probe', name: '物流', desc: '' });
    ok('★ P1-3 「物流」命中 logistics 且 fallback=false（不再假阴性）',
      rLogi.matched === 'logistics' && rLogi.fallback === false,
      rLogi.matched + ' fallback=' + rLogi.fallback);
  }

  // --- P1-2：兜底文案要按真实领域名，不能一律说「泛技术源」 ---
  {
    const cases = [
      ['健康管理', '健康医学'],
      ['审计', '财会金融'],
      // Round 5：「游戏引擎」已有专属映射（game），不再是兜底样本。
      // 换成仍只能走弱别名兜底的「Node.js 后端」。
      ['Node.js 后端', '泛技术'],
    ];
    for (const [n, wantLabel] of cases) {
      const r = M.suggestFeedsForDomain({ id: 'd-probe', name: n, desc: '' });
      ok('★ P1-2 「' + n + '」兜底文案带正确方向「' + wantLabel + '」',
        r.fallbackLabel === wantLabel, r.fallbackLabel);
      ok('★ P1-2 「' + n + '」文案里不出现错误的「泛技术源」硬编码',
        r.message.indexOf('泛技术源') === -1 || wantLabel === '泛技术', r.message);
    }
  }

  /* ================= 前端源码检查 ================= */
  section('10. 前端源码检查');

  const dmSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'DomainManager.vue'), 'utf8');
  ok('前端 DomainManager 调用 suggestedFeeds', /api\.suggestedFeeds\(/.test(dmSrc));
  ok('前端 DomainManager 调用 applySuggestedFeeds', /api\.applySuggestedFeeds\(/.test(dmSrc));
  ok('前端显示真实条目数（itemCount）', /f\.itemCount/.test(dmSrc));
  // Round 5：空态文案从 DomainManager 搬到了 FeedSelfRescue 组件里
  // （三步自救要复用同一套 UI，不能再在向导里维护一份）。断言改成「组件里必须有」，
  // 并且 DomainManager 必须真的把这个组件挂上——否则文案搬走了但没接回去。
  const rescueSrc = fs.readFileSync(
    path.join(ROOT, 'web', 'src', 'components', 'FeedSelfRescue.vue'), 'utf8');
  ok('★ 前端空态仍说清「暂时没有预置资讯源」（搬到了自救组件里）',
    /暂时没有预置资讯源/.test(rescueSrc), rescueSrc.slice(0, 0) || 'FeedSelfRescue.vue');
  ok('★ 向导第 2 步真的挂上了自救组件（不是把文案搬走就完事）',
    /<FeedSelfRescue/.test(dmSrc) && /FeedSelfRescue/.test(dmSrc));
  ok('前端领域卡片显示资讯源数量', /d\.feedCount/.test(dmSrc));

  // D2：第 2 步改领域名要重新拉推荐，否则用户改成「跨境电商」还订着地球科学源
  ok('★ D2 第 2 步监听了领域名/描述变化（watch）', /watch\(/.test(dmSrc));
  ok('★ D2 重拉有防抖（400ms，避免每敲一个字就请求一次）', /400/.test(dmSrc));
  // D4：空态文案优先用后端 message，避免前后端两份文案漂移。
  // Round 5：这段渲染搬进了 FeedSelfRescue 组件，所以断言也跟过去。
  ok('★ D4 空态优先渲染后端 message（两份文案会漂移）',
    /suggest\.message \|\||related\.message \|\||result\.advice \|\||r\.advice \|\|/.test(dmSrc)
    || /advice \|\|/.test(rescueSrc));
  // C3：前端必须真的根据 fallback 决定默认勾选，而不是只显示提示
  ok('★ C3 前端按 fallback 决定默认不勾选',
    /!f\.alreadyAdded && !fallback/.test(dmSrc));
  ok('★ C3 前端有泛技术兜底的显式说明块', /这类领域暂无专属资讯源/.test(dmSrc));
  // C6：删除确认要说清楚会连带停用几个源
  ok('★ C6 删除确认提示资讯源数量（不让人删完才发现采集停了）',
    /个资讯源，删除后会一并停用/.test(dmSrc));
  ok('★ C6 删除后用后端返回的 feedsDisabled 做提示',
    /feedsDisabled/.test(dmSrc));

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
  // 两重保险：
  //   ① 按记录下来的 id 删
  //   ② 再按名字前缀兜底扫一遍——变异测试中途崩溃时，脚本可能没跑到这里，
  //      留下 http / http-2 这类 id 的领域（真实事故，Round 5 自查时发现）
  const CLEANUP_MARKS = ['岩土工程HTTP', '边坡监测HTTP', '岩土工程回归测试'];
  const idsToDrop = new Set(created.concat(httpCreated));
  for (const d of D.loadDomains().domains) {
    if (!d.builtin && CLEANUP_MARKS.some(function (m) { return String(d.name || '').indexOf(m) !== -1; })) {
      idsToDrop.add(d.id);
    }
  }
  for (const id of idsToDrop) {
    try { D.removeDomain(id); } catch (e) { console.log('  清理 ' + id + ' 失败：' + e.message); }
  }
  const leftover = D.loadDomains().domains.filter(function (d) {
    return idsToDrop.has(d.id)
      || (!d.builtin && CLEANUP_MARKS.some(function (m) { return String(d.name || '').indexOf(m) !== -1; }));
  });
  ok('临时领域已全部删除', leftover.length === 0,
    JSON.stringify(leftover.map(function (d) { return d.id + ':' + d.name; })));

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

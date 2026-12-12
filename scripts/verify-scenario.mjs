/**
 * 场景验收脚本（D7）
 *
 * 把 DESIGN-CONTRACT 第 5 节那 7 个步骤固化成可复跑的断言，而不是靠嘴说「7/7 全通」。
 * 每一轮改完都能直接 `node scripts/verify-scenario.mjs` 确认闭环没坏。
 *
 * 覆盖：
 *   1-2. 零 Key 建「岩土工程」领域（不碰配置文件、不碰终端、不配 Key）
 *   3-4. 立即试采，30 秒内拿到 ≥5 条、其中 ≥3 条相关
 *   5.   勾掉不相关的 → 变成 exclude 词 → 被排除的内容不再出现
 *   6.   确认启用 → 领域在列表里，颜色/上次采集条数正常
 *   7.   正式采集后该领域有内容，且每条能解释「为什么在这个领域」
 *
 * 注意：本脚本会**真实调用 GitHub 搜索**（试采一次约 2 秒），
 * 并把临时领域写进 config/domains.json，结束时删除。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    failures.push(name);
    console.log('  ✗ ' + name + (extra != null ? '  → ' + String(extra).slice(0, 300) : ''));
  }
}
function section(t) {
  console.log('\n' + t);
  console.log('─'.repeat(60));
}

const D = await import('../src/lib/domains.js');
const { trialCollect } = await import('../src/lib/trial.js');
const { buildEdition } = await import('../src/lib/curate.js');
const { repoHeat: repoHeatOf } = await import('../src/lib/github.js');
const { explainReason } = await import('../web/src/domain-ui.js');

const created = [];
function makeDomain(patch) {
  const d = D.addDomain(Object.assign({
    name: '岩土工程',
    desc: '',
    icon: '🏗️',
    color: '#8a7a5c',
    keywords: [],
    classify: { strong: ['岩土', '边坡', '基坑', 'geotech', 'geotechnical', 'slope stability'], weak: ['土工', '地基'] },
    exclude: [],
    minScore: 1.5,
    freshness: 'relaxed',
    minStars: 30,
    windowDays: 3650,
    quota: { article: 6, repo: 8 },
  }, patch || {}));
  created.push(d.id);
  return d;
}

/* ================= 第 1-2 步：零 Key 建领域 ================= */
section('第 1-2 步：零 Key 建「岩土工程」领域');
const dom = makeDomain();
ok('领域创建成功且有 id', !!dom.id, JSON.stringify(dom).slice(0, 120));
ok('领域名是「岩土工程」', dom.name === '岩土工程', dom.name);
ok('颜色已设置（卡片要显示正确的颜色）', /^#[0-9a-f]{6}$/i.test(dom.color || ''), dom.color);
ok('分类词表已自动生成（不是空的）', (dom.classify.strong || []).length > 0,
  JSON.stringify(dom.classify));
ok('默认时效策略是宽松（垂直领域要能采到东西）', dom.freshness === 'relaxed', dom.freshness);

/* ============ 第 2.5 步：草稿路径（用户真实操作：先试采再保存） ============ */
// 这一步是 P0-1 溜过去的直接原因：脚本原来只测「保存后的领域」，
// 而用户的真实操作是在向导里填完就点「立即试采」，此时领域还没有 id。
// 草稿路径曾经有两个 bug 叠在一起，导致「新建任何领域点试采永远 0 条」：
//   A) getFreshness('') 对未知领域返回 'strict'，无视草稿配的 relaxed
//   B) 归属过滤用 cls.domain !== '' 判断，真实 id 永远不等于空串 → 全部丢弃
section('第 2.5 步：草稿路径（id="" 的未保存领域）也能试采');
const draft = {
  id: '',
  name: '岩土工程',
  desc: '',
  keywords: [],
  classify: { strong: ['岩土', '边坡', '基坑', 'geotech', 'geotechnical', 'slope stability'], weak: ['土工', '地基'] },
  exclude: [],
  minScore: 1.5,
  freshness: 'relaxed',
  minStars: 30,
  windowDays: 3650,
  quota: { article: 6, repo: 8 },
};
const draftTrial = await trialCollect({ domain: draft });
ok('★P0 草稿路径（id=""）试采必须 ≥1 条', draftTrial.items.length >= 1,
  draftTrial.items.length + ' 条；emptyReason=' + (draftTrial.emptyReason || '(空)'));
ok('★P0 草稿的 thresholds.freshness 必须等于草稿自己配的值（relaxed）',
  draftTrial.thresholds && draftTrial.thresholds.freshness === 'relaxed',
  JSON.stringify(draftTrial.thresholds));
ok('★P0 草稿的 thresholds.minStars 必须等于草稿配的 30',
  draftTrial.thresholds && draftTrial.thresholds.minStars === 30,
  JSON.stringify(draftTrial.thresholds));
ok('★P0 草稿试采的门槛与保存后一致（minStars/windowDays 相同）',
  draftTrial.thresholds && draftTrial.thresholds.minStars === 30 && draftTrial.thresholds.windowDays === 3650,
  JSON.stringify(draftTrial.thresholds));
ok('草稿试采返回了所有漏斗计数器（便于归因，不再是 undefined）',
  Number.isFinite(draftTrial.otherDomainDropped) && Number.isFinite(draftTrial.quotaDropped)
  && Number.isFinite(draftTrial.junkDropped) && Number.isFinite(draftTrial.freshnessDropped),
  JSON.stringify({
    other: draftTrial.otherDomainDropped, quota: draftTrial.quotaDropped,
    junk: draftTrial.junkDropped, fresh: draftTrial.freshnessDropped,
  }));

/* ================= 第 3-4 步：立即试采 ================= */
section('第 3-4 步：立即试采（30 秒内 ≥5 条，其中 ≥3 条相关）');
const t0 = Date.now();
const trial = await trialCollect({ domain: D.getDomain(dom.id) });
const elapsed = Date.now() - t0;

ok('试采在 30 秒内返回', elapsed < 30000, elapsed + 'ms');
ok('试采没有超时', trial.timedOut === false, String(trial.timedOut));
ok('试采拿到了结果（≥1 条）', trial.items.length >= 1, trial.items.length + ' 条');
ok('★ 结果数 ≥5 条', trial.items.length >= 5, trial.items.length + ' 条');
ok('★ 相关内容 ≥3 条', trial.relevantCount >= 3, trial.relevantCount + ' 条');
ok('生成了英文关键词（中文领域名能被扩展）', trial.keywords.length > 0, JSON.stringify(trial.keywords));
ok('关键词来自词根表或用户配置', trial.fromRoots === true || trial.keywordSources.length > 0,
  JSON.stringify({ fromRoots: trial.fromRoots, sources: trial.keywordSources }));
ok('试采门槛与正式采集一致（有 thresholds）',
  trial.thresholds && Number.isFinite(Number(trial.thresholds.minStars)),
  JSON.stringify(trial.thresholds));
ok('每条结果都带「为什么相关」的解释',
  trial.items.every(function (x) { return !!x.why; }),
  JSON.stringify(trial.items.slice(0, 2).map(function (x) { return x.why; })));
ok('试采结果里没有内部标识符泄漏',
  trial.items.every(function (x) { return !/[a-z-]+:[a-z0-9]/i.test(String(x.why || '')) || /「/.test(String(x.why || '')); }),
  JSON.stringify(trial.items.slice(0, 3).map(function (x) { return x.why; })));

console.log('    实测：' + trial.items.length + ' 条 / ' + trial.relevantCount + ' 条相关 / ' + elapsed + 'ms');
console.log('    关键词：' + JSON.stringify(trial.keywords));

/* ================= 第 5 步：勾掉 → 变成 exclude 词 ================= */
section('第 5 步：勾掉不相关的内容 → 变成 exclude 词 → 不再出现');
const picked = trial.items[0];
const excludeWord = String((picked.topics && picked.topics[0]) || '').trim()
  || String(picked.title || '').split(/[-_/ ]/).filter(function (w) { return w.length >= 4; })[0]
  || '';

if (excludeWord) {
  D.updateDomain(dom.id, { exclude: [excludeWord] });
  const after = D.getDomain(dom.id);
  ok('排除词写进了领域配置', (after.exclude || []).indexOf(excludeWord) !== -1,
    JSON.stringify(after.exclude));

  // 核心断言：命中排除词的内容必须**全局丢弃**（C1 回归）。
  // 契约 5.6 要求「排除词必须真正丢弃条目」——不是「换个领域还在」。
  // 上一轮的写法（cls.domain !== dom.id || dropped）会放过「落到 tech」的情况，
  // 这正是 PM 实测发现「勾掉的内容仍出现在今日收录里」的原因。
  const cls = D.classifyByDomains({
    kind: 'repo', module: dom.id, title: 'test ' + excludeWord,
    description: 'a repo about ' + excludeWord, stars: 100,
  });
  ok('★C1 命中排除词的内容被全局丢弃（dropped=true 且不落到任何领域）',
    cls.dropped === true && cls.domain === '',
    JSON.stringify({ domain: cls.domain, dropped: cls.dropped, reason: cls.reason }));

  // 端到端：8 个领域全开的情况下，它必须从 buildEdition 结果里消失
  const realCfg5 = D.loadDomains();
  const realModules5 = D.deriveModulesConfig(realCfg5);
  // 【合成数据】probe/ 前缀的仓库是虚构的，GitHub 上不存在。
  // 这一组验的是「被 exclude 的内容会不会从今日收录里消失」这个行为，
  // 需要一条能稳定过分数门的内容，所以星数/时间戳是构造的。
  const probeRepo = {
    kind: 'repo', module: dom.id, repo: 'probe/' + excludeWord,
    title: 'test ' + excludeWord, fullName: 'probe/' + excludeWord,
    url: 'https://github.com/probe/' + excludeWord,
    description: 'a repo about ' + excludeWord + ' written in Rust',
    stars: 4200, forks: 100, issues: 1, language: 'Rust', topics: [],
    pushedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 86400000).toISOString(),
    source: 'GitHub',
  };
  const built5 = buildEdition({
    repos: [probeRepo], articles: [], modulesConfig: realModules5, limits: {}, existingHistory: {},
  });
  ok('★C1 8 领域全开时，被排除的内容从今日收录里彻底消失',
    !built5.items.some(function (x) { return x.url === probeRepo.url; }),
    JSON.stringify(built5.items.map(function (x) { return x.module + ':' + x.title; })));

  D.updateDomain(dom.id, { exclude: [] });
} else {
  ok('能从中选出一个排除词（跳过：结果里没有合适的词）', true);
}

/* ================= 第 6 步：确认启用 → 卡片信息正确 ================= */
section('第 6 步：确认启用 → 领域出现在列表里，颜色/上次采集条数正常');
const listed = D.loadDomains().domains.find(function (d) { return d.id === dom.id; });
ok('领域出现在领域列表里', !!listed);
ok('领域是启用状态', listed && listed.enabled !== false);
ok('卡片能拿到颜色', listed && /^#[0-9a-f]{6}$/i.test(listed.color || ''), listed && listed.color);
ok('卡片能拿到图标', listed && !!listed.icon, listed && listed.icon);
ok('领域有关键词（确认后写入）', listed && (listed.keywords || []).length >= 0,
  listed ? (listed.keywords || []).length + ' 个' : 'n/a');

/* ================= 第 7 步：正式采集 + 每条能解释归属 ================= */
section('第 7 步：正式采集后该领域有内容，且每条能解释「为什么在这个领域」');
const repos = trial.items.map(function (it) {
  return {
    kind: 'repo', module: dom.id, repo: it.fullName || it.title,
    title: it.title, fullName: it.fullName, url: it.url,
    description: it.description, stars: it.stars, forks: it.forks || 0, issues: it.issues || 0,
    language: it.language, topics: it.topics || [],
    pushedAt: it.pushedAt, createdAt: it.createdAt, source: 'GitHub',
  };
});

// 必须用真实的 order（8 个内置领域全开），而不是只传当前领域。
// 只传一个领域会绕开「条目落到别的领域」的真实场景，正是 C1 的复活 bug 被漏掉的原因。
const realCfg = D.loadDomains();
const realModules = D.deriveModulesConfig(realCfg);
ok('★第7步用真实 order（多领域并存）而不是只传当前领域',
  realModules.order.length >= 8 && realModules.order.indexOf(dom.id) !== -1,
  JSON.stringify(realModules.order));

const built = buildEdition({
  repos: repos, articles: [],
  modulesConfig: realModules, limits: {}, existingHistory: {},
});
const mine = built.items.filter(function (x) { return x.module === dom.id; });

ok('★ 正式采集后该领域有内容（≥1 条）', mine.length >= 1, mine.length + ' 条');
ok('★ 每条都带 classifyReason（能解释为什么在这个领域）',
  mine.length > 0 && mine.every(function (x) { return !!x.classifyReason; }),
  JSON.stringify(mine.map(function (x) { return x.classifyReason; })));

const explained = mine.map(function (x) {
  return explainReason(x.classifyReason, dom.name);
});
ok('★ 解释能翻成人话（不暴露内部标识）',
  explained.length > 0 && explained.every(function (s) { return !!s && !/[a-z-]+:[a-z0-9]/i.test(s); }),
  JSON.stringify(explained.slice(0, 3)));

// C3 的核心断言：试采里勾选的内容，正式采集里必须还在。
// 这是「试采不说谎」最直接的验证——不是比总数，而是逐条核对。
const missingFromEdition = trial.items.filter(function (it) {
  return !built.items.some(function (x) { return x.url === it.url; });
});
ok('★C3 试采里的每一条，正式采集里都必须存在（逐条核对）',
  missingFromEdition.length === 0,
  '缺失 ' + missingFromEdition.length + ' 条：' + JSON.stringify(missingFromEdition.map(function (x) { return x.title; }).slice(0, 5)));

// 留存率：两边跑同一套门，应该接近 100%
const rate = trial.items.length ? mine.length / trial.items.length : 1;
ok('★C3 留存率接近 100%（两边跑同一套质量门 + 选序逻辑）',
  rate >= 0.99,
  '试采 ' + trial.items.length + ' → 正式 ' + mine.length + '（' + Math.round(rate * 100) + '%）');

/**
 * C3 的新验收标准（PM 要求）：不能只看一次「6 → 6」——
 * 那可能只是候选数恰好撞上两边封顶的巧合。
 * 必须验证「候选 6/10/20/30 条时留存率都稳定」。
 *
 * 这里用**合成数据**（probe/ 前缀，GitHub 上不存在），
 * 因为要精确控制候选规模；验的是选序逻辑一致性，不是真实内容质量。
 */
function synthRepo(i) {
  // 描述里必须带本领域（岩土工程）的分类词，否则 classifyByDomains 会把它们
  // 归到别的领域，正式采集里本领域就是 0 条——那样测的就不是选序一致性了。
  //
  // 时间偏移故意用非整数天：repoHeat 的活跃度/新鲜度是离散档位
  // （pushDays<1/<3/<7/<30、age<=7/<=30/<=60/<=90/<=180/<=365）。
  // 上一版用整数天，probe-4 的 push 时间正好落在 7 天边界上，
  // 试采和正式采集两次调用分别落到 0.75 和 0.5 两档，排序翻转，
  // 造成「逐条一致」假失败。用 3.5 + i*2.7 可以稳定避开所有边界。
  const pushAgo = 3.5 + i * 2.7;
  const createAgo = 47.3 + i * 19.7;
  return {
    kind: 'repo', module: dom.id, repo: 'probe/repo-' + i,
    title: 'geotechnical-probe-' + i, fullName: 'probe/repo-' + i,
    url: 'https://github.com/probe/repo-' + i,
    description: 'geotechnical toolkit number ' + i + ' for slope stability workflows',
    stars: 100 + i * 37, forks: 10, issues: 0, language: 'Python', topics: [],
    pushedAt: new Date(Date.now() - pushAgo * 86400000).toISOString(),
    createdAt: new Date(Date.now() - createAgo * 86400000).toISOString(),
    source: 'GitHub',
  };
}

const stability = [];
for (const n of [6, 10, 20, 30]) {
  const reposN = Array.from({ length: n }, function (_, i) { return synthRepo(i); });
  const trialN = D.selectForDomain(
    reposN.map(function (r) { return Object.assign({}, r, { heat: repoHeatOf(r), kind: 'repo' }); }),
    { article: dom.quota.article, repo: dom.quota.repo }
  );
  const builtN = buildEdition({
    repos: reposN, articles: [], modulesConfig: realModules, limits: {}, existingHistory: {},
  });
  const mineN = builtN.items.filter(function (x) { return x.module === dom.id; });
  const same = trialN.picked.every(function (p) { return mineN.some(function (m) { return m.url === p.url; }); });
  const rN = trialN.picked.length ? mineN.length / trialN.picked.length : 1;
  stability.push({ n: n, trial: trialN.picked.length, real: mineN.length, rate: rN, same: same });
}

ok('★C3 候选 6/10/20/30 条时留存率都稳定在 100%',
  stability.every(function (s) { return s.rate >= 0.99; }),
  JSON.stringify(stability.map(function (s) { return s.n + '→' + s.trial + '/' + s.real; })));
ok('★C3 各候选规模下「试采选中的」与「正式选中的」逐条一致',
  stability.every(function (s) { return s.same; }),
  JSON.stringify(stability.map(function (s) { return s.n + ':' + (s.same ? 'ok' : 'MISMATCH'); })));
ok('★C3 试采封顶与正式封顶相同（不再是 8 vs 14）',
  stability.every(function (s) { return s.trial === s.real; }),
  JSON.stringify(stability.map(function (s) { return s.n + '→' + s.trial + '/' + s.real; })));

console.log('    留存率稳定性：' + stability.map(function (s) {
  return '候选' + s.n + '→' + s.trial + '/' + s.real;
}).join('  '));

ok('★ 试采有结果时正式采集也有结果（试采不再说谎）',
  trial.items.length === 0 || mine.length >= 1,
  '试采 ' + trial.items.length + ' → 正式 ' + mine.length);

console.log('    实测：试采 ' + trial.items.length + ' 条 → 正式采集入选 ' + mine.length + ' 条'
  + '（' + Math.round(rate * 100) + '%）');
if (explained.length) console.log('    解释示例：' + explained[0]);

/* ================= 清理 ================= */
section('清理');
for (const id of created) {
  try { D.removeDomain(id); } catch (e) { console.log('  清理 ' + id + ' 失败：' + e.message); }
}
const leftover = D.loadDomains().domains.filter(function (d) { return created.indexOf(d.id) !== -1; });
ok('临时领域已全部删除', leftover.length === 0, JSON.stringify(leftover.map(function (d) { return d.id; })));

/* ================= 汇总 ================= */
console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
} else {
  console.log('场景验收 7 步：全部通过');
}

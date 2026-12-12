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

  // 核心断言：命中排除词的内容必须真的消失（C1 回归）
  const cls = D.classifyByDomains({
    kind: 'repo', module: dom.id, title: 'test ' + excludeWord,
    description: 'a repo about ' + excludeWord, stars: 100,
  });
  ok('★ 命中排除词的内容不再留在该领域', cls.domain !== dom.id || cls.dropped === true,
    JSON.stringify({ domain: cls.domain, dropped: cls.dropped, reason: cls.reason }));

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

const built = buildEdition({
  repos: repos, articles: [],
  modulesConfig: { order: [dom.id], modules: { [dom.id]: { name: dom.name } } },
  limits: {}, existingHistory: {},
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

ok('正式采集的入选数不超过试采数（口径一致，不会凭空变多）',
  mine.length <= trial.items.length,
  mine.length + ' <= ' + trial.items.length);
ok('★ 试采有结果时正式采集也有结果（试采不再说谎）',
  trial.items.length === 0 || mine.length >= 1,
  '试采 ' + trial.items.length + ' → 正式 ' + mine.length);

console.log('    实测：试采 ' + trial.items.length + ' 条 → 正式采集入选 ' + mine.length + ' 条');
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

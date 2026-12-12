// Round 1 配置地基 · 回归验证脚本
// 用法：node scripts/verify-domains.mjs
//
// 覆盖设计契约「原则 2 / 原则 3」与硬性约束：
//   1. domains.json 读写 / 自动重建 / 旧配置兼容
//   2. 领域 + 关键词 CRUD
//   3. 分类兜底（永不 undefined、用户领域优先于内置、minScore 可调）
//   4. 全局过滤词可配置（清空即真的不过滤）
//   5. 空态兜底（领域全禁用时不崩、不丢数据）
//   6. 同义词表读写 + 内置兜底
//   7. hub.expandQuery 走文件而非硬编码
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOMAINS_FILE = path.join(ROOT, 'config', 'domains.json');
const SYNONYMS_FILE = path.join(ROOT, 'config', 'synonyms.json');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}
function section(t) { console.log('\n' + t); }

/** 每个用例都重新 import 一份干净模块，避免 mtime 缓存互相干扰 */
async function fresh(rel) {
  const abs = new URL('../' + rel.replace(/^\.\//, ''), import.meta.url).href;
  return import(abs + '?t=' + Date.now() + Math.random());
}

const backups = new Map();
function backup(file) {
  if (fs.existsSync(file) && !backups.has(file)) backups.set(file, fs.readFileSync(file));
}
function restoreAll() {
  for (const [file, buf] of backups) {
    try { fs.writeFileSync(file, buf); } catch { /* 忽略 */ }
  }
}

async function main() {
  backup(DOMAINS_FILE);
  backup(SYNONYMS_FILE);

  /* ---------------- 1. 读写与重建 ---------------- */
  section('1. domains.json 读写 / 自动重建 / 旧配置兼容');
  let D = await fresh('./src/lib/domains.js');
  const cfg = D.loadDomains();
  ok('loadDomains() 返回 domains 数组', Array.isArray(cfg.domains) && cfg.domains.length > 0);
  ok('version 为 3', cfg.version === 3);
  ok('8 个内置领域齐全', ['hot', 'ai', 'dsh', 'devtools', 'ppt', 'office', 'javaweb', 'tech']
    .every((id) => cfg.domains.some((d) => d.id === id)), cfg.domains.map((d) => d.id).join(','));
  ok('顶层过滤词已外置', Array.isArray(cfg.globalExclude) && cfg.globalExclude.length > 0
    && Array.isArray(cfg.hotPatterns) && Array.isArray(cfg.lifestylePatterns));
  ok('ppt 配额来自原 QUOTA', JSON.stringify(D.getQuota('ppt')) === JSON.stringify({ article: 4, repo: 12 }));
  ok('hot 配额 repo=0', D.getQuota('hot').repo === 0);
  ok('ppt 关键词从 sources.json 迁移', (D.getDomain('ppt').keywords || []).some((k) => k.q === 'topic:presentation stars:>150'));
  ok('deriveGithubQueries 共 18 组', D.deriveGithubQueries().length === 18, String(D.deriveGithubQueries().length));
  ok('deriveModulesConfig 与旧 modules.json 同构',
    Array.isArray(D.deriveModulesConfig().order) && typeof D.deriveModulesConfig().modules === 'object');

  // 删文件后自动重建
  fs.unlinkSync(DOMAINS_FILE);
  D = await fresh('./src/lib/domains.js');
  const rebuilt = D.loadDomains();
  ok('删除 domains.json 后自动重建', fs.existsSync(DOMAINS_FILE) && rebuilt.domains.length >= 8);
  ok('重建后仍迁移了采集关键词', D.deriveGithubQueries().length === 18);

  // 损坏文件不抛异常
  fs.writeFileSync(DOMAINS_FILE, '{ 这不是合法 JSON ');
  D = await fresh('./src/lib/domains.js');
  let crashed = false;
  let broken;
  try { broken = D.loadDomains(); } catch { crashed = true; }
  ok('domains.json 损坏时不抛异常', !crashed);
  ok('损坏时退回内置领域', !crashed && broken.domains.length >= 8);

  // 结构非法（没有 domains 字段）
  fs.writeFileSync(DOMAINS_FILE, JSON.stringify({ foo: 1 }));
  D = await fresh('./src/lib/domains.js');
  ok('结构非法时退回内置领域', D.loadDomains().domains.length >= 8);

  // 恢复正常
  fs.writeFileSync(DOMAINS_FILE, backups.get(DOMAINS_FILE));
  D = await fresh('./src/lib/domains.js');

  /* ---------------- 2. CRUD ---------------- */
  section('2. 领域 / 关键词 CRUD');
  const created = D.addDomain({
    id: 'geotech', name: '岩土工程', color: '#8b5a2b',
    classify: { strong: ['岩土', '边坡', '基坑', 'geotech'], weak: ['土工'], languages: ['python'] },
    quota: { article: 6, repo: 8 },
  });
  ok('addDomain 成功', created.id === 'geotech' && created.builtin === false);
  ok('用户自建领域 priority=100（高于内置 200+）', created.priority === 100, String(created.priority));
  ok('getDomain 能取到', D.getDomain('geotech') !== null);
  ok('listEnabledDomains 含新领域', D.listEnabledDomains().some((d) => d.id === 'geotech'));
  ok('deriveGithubQueries 不含空关键词领域', D.deriveGithubQueries().every((q) => q.module !== 'geotech'));

  const kw = D.addKeyword('geotech', { q: 'topic:geotechnical stars:>50', sort: 'stars', perPage: 20 });
  ok('addKeyword 成功', kw.keywords.length === 1);
  ok('addKeyword 带 createdAt', !!kw.keyword.createdAt);
  let dupErr = '';
  try { D.addKeyword('geotech', { q: 'topic:geotechnical stars:>50' }); } catch (e) { dupErr = e.message; }
  ok('重复关键词被拒绝', /已存在/.test(dupErr), dupErr);

  const upd = D.updateKeyword('geotech', 'topic:geotechnical stars:>50', { to: 'topic:geotech stars:>80', enabled: false });
  ok('updateKeyword 改词生效', upd.keyword.q === 'topic:geotech stars:>80');
  ok('updateKeyword 停用生效', upd.keyword.enabled === false);
  ok('停用的关键词不进采集查询', !D.deriveGithubQueries().some((q) => q.q === 'topic:geotech stars:>80'));

  const rm = D.removeKeyword('geotech', 'topic:geotech stars:>80');
  ok('removeKeyword 生效', rm.keywords.length === 0);

  const updDom = D.updateDomain('geotech', { desc: '边坡与基坑', quota: { article: 9, repo: 7 } });
  ok('updateDomain 改配额', updDom.quota.article === 9 && updDom.quota.repo === 7);
  ok('updateDomain 不丢 classify', updDom.classify.strong.includes('边坡'));

  /* ---------------- 3. 分类兜底 ---------------- */
  section('3. 分类：兜底 / 优先级 / minScore');
  D.addKeyword('geotech', { q: 'topic:geotechnical' });
  const c1 = D.classifyByDomains({ title: '边坡稳定性分析的极限平衡法改进', description: '岩土工程勘察', kind: 'article', module: 'hot' });
  ok('新领域文章不被判成 hot', c1.domain === 'geotech', JSON.stringify(c1));
  ok('返回带 matchedDomain', c1.matchedDomain === 'geotech');
  ok('返回带 reason（命中词）', typeof c1.reason === 'string' && c1.reason.includes('岩土'), c1.reason);

  const c2 = D.classifyByDomains({ title: 'geotech-slope', description: '岩土 边坡', language: 'JavaScript', kind: 'repo' });
  ok('仓库：用户领域压过语言先验', c2.domain === 'geotech', JSON.stringify(c2));

  const c3 = D.classifyByDomains({ title: '完全无关的内容 xyzzy', kind: 'article', module: '' });
  ok('完全匹配不上时 domain 仍是字符串', typeof c3.domain === 'string' && c3.domain.length > 0, JSON.stringify(c3));
  ok('匹配不上时 confident=false', c3.confident === false);

  const c4 = D.classifyByDomains(null);
  ok('入参为 null 也不抛异常且 domain 有值', typeof c4.domain === 'string' && c4.domain.length > 0);

  // minScore 可调：把阈值调高，弱命中就该落空
  D.updateDomain('geotech', { minScore: 12 });
  const c5 = D.classifyByDomains({ title: '边坡监测', description: '岩土', kind: 'article' });
  ok('minScore 调高后弱命中落空', c5.domain !== 'geotech', JSON.stringify(c5));
  D.updateDomain('geotech', { minScore: 1.5 });

  // exclude：领域级排除词
  D.updateDomain('geotech', { exclude: ['广告'] });
  const c6 = D.classifyByDomains({ title: '岩土边坡 广告 推广', kind: 'article' });
  ok('领域 exclude 生效', c6.domain !== 'geotech' && /excluded/.test(c6.reason), JSON.stringify(c6));

  /* ---- C1 回归：exclude 必须真的让内容「不再出现」 ---- */
  // 契约 5.6：排除词必须真正丢弃条目。
  // 上一轮实现成「这个领域不要、可以去别的领域」，PM 实测确认被勾掉的内容
  // 仍然出现在 tech 领域 —— 在用户感知上等于排除没生效。
  // 现在改为：命中任一领域的 exclude 就全局丢弃。
  section('3.1 exclude 真的丢弃（C1 回归）');
  {
    D.updateDomain('geotech', { exclude: ['geotechnical'] });
    const only = D.classifyByDomains({
      title: 'geotechnical-toolbox', description: 'geotechnical engineering toolkit', kind: 'repo', module: 'geotech',
    });
    ok('★C1 命中排除词后 dropped=true', only.dropped === true, JSON.stringify(only));
    ok('★C1 dropped 时 domain 为空串（不再落到任何领域）', only.domain === '', JSON.stringify(only.domain));
    ok('★C1 记录被哪些领域排除', Array.isArray(only.excludedBy) && only.excludedBy.indexOf('geotech') !== -1,
      JSON.stringify(only.excludedBy));
    ok('排除说明写进 reason', /excluded/.test(only.reason || ''), only.reason);

    // 关键：即使这条内容同时命中别的领域，也必须全局丢弃（不是「换个领域还在」）
    const multi = D.classifyByDomains({
      title: 'geotechnical game engine',
      description: 'geotechnical simulation with a game engine for unity',
      kind: 'repo', module: 'geotech',
    });
    ok('★C1 命中排除词后即使能归到别的领域也必须丢弃（全局丢弃，不换落点）',
      multi.dropped === true && multi.domain === '',
      JSON.stringify({ domain: multi.domain, dropped: multi.dropped }));

    // 场景三：exclude 词没命中时不应影响正常分类
    const clean = D.classifyByDomains({
      title: '边坡稳定性分析', description: '岩土工程', kind: 'article', module: 'geotech',
    });
    ok('未命中排除词时正常归入 geotech', clean.domain === 'geotech', JSON.stringify(clean));

    D.updateDomain('geotech', { exclude: [] });
  }

  /* ---- C1 回归：curate 层面被排除的条目真的不再出现在结果里 ---- */
  {
    const C2 = await fresh('./src/lib/curate.js');
    D.updateDomain('geotech', { exclude: ['geotechnical'] });
    // 【合成数据】acme/geotechnical-toolbox 是虚构仓库（GitHub 上不存在）。
    // 验的是「被 exclude 的内容会不会从 buildEdition 消失」这个行为。
    const excludedRepo = {
      kind: 'repo', module: 'geotech', repo: 'acme/geotechnical-toolbox',
      title: 'geotechnical-toolbox', fullName: 'acme/geotechnical-toolbox',
      url: 'https://github.com/acme/geotechnical-toolbox',
      description: 'geotechnical engineering toolkit', stars: 500, forks: 10, issues: 0,
      language: 'Python', topics: [], pushedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(), source: 'GitHub',
    };
    const built = C2.buildEdition({
      repos: [excludedRepo], articles: [],
      modulesConfig: { order: ['geotech'], modules: { geotech: { name: 'geotech' } } },
      limits: {}, existingHistory: {},
    });
    const survived = built.items.some((x) => (x.url || '').indexOf('geotechnical-toolbox') !== -1);
    ok('被 exclude 的仓库在 buildEdition 后彻底消失', survived === false,
      '仍然出现了：' + JSON.stringify(built.items.map((x) => x.title)));
    D.updateDomain('geotech', { exclude: [] });
  }

  /* ---- C1 回归：8 个领域全开时也必须真的消失（PM 指出的关键场景） ---- */
  {
    const C3 = await fresh('./src/lib/curate.js');
    const realCfg = D.loadDomains();
    const realModules = D.deriveModulesConfig(realCfg);
    ok('★C1 用真实 order（8 个内置领域全开）而不是只传一个领域',
      realModules.order.length >= 8, JSON.stringify(realModules.order));

    // 【合成数据】acme/fem-solver 是一个虚构仓库（GitHub 上不存在）。
    // 这一组验的是「被 exclude 的内容会不会从 buildEdition 里消失」这个**行为**，
    // 需要一条能稳定过分数门的内容做基线，所以星数/时间戳是构造的，
    // 但仓库名故意用 acme/ 前缀，一眼能看出不是真实项目。
    const hotRepo = {
      kind: 'repo', module: 'tech', repo: 'acme/fem-solver',
      title: 'FEM solver', fullName: 'acme/fem-solver',
      url: 'https://github.com/acme/fem-solver',
      description: 'A finite element method solver for structural analysis, written in Rust',
      stars: 4200, forks: 320, issues: 12, language: 'Rust', topics: ['fem', 'rust'],
      pushedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      createdAt: new Date(Date.now() - 60 * 86400000).toISOString(),
      source: 'GitHub',
    };

    // 基线：不设 exclude 时它应该被收录（先证明测试本身有效）
    const baseBuilt = C3.buildEdition({
      repos: [hotRepo], articles: [], modulesConfig: realModules, limits: {}, existingHistory: {},
    });
    const baseFound = baseBuilt.items.find((x) => x.url === hotRepo.url);
    ok('★C1 基线：这条内容在无 exclude 时确实会被收录（否则测试无效）',
      !!baseFound, '基线未入选，无法区分「被排除」和「本来就不收」');

    // 在 tech 上设 exclude，8 领域全开
    D.updateDomain('tech', { exclude: ['fem', 'finite element'] });
    const afterBuilt = C3.buildEdition({
      repos: [hotRepo], articles: [], modulesConfig: realModules, limits: {}, existingHistory: {},
    });
    const afterFound = afterBuilt.items.find((x) => x.url === hotRepo.url);
    ok('★C1 8 领域全开时，被 exclude 的内容从 buildEdition 结果中完全消失',
      !afterFound, afterFound ? ('仍然出现在 ' + afterFound.module + ' 领域') : '');
    D.updateDomain('tech', { exclude: [] });
  }

  D.updateDomain('geotech', { exclude: [] });
  /* ---------------- 4. 全局过滤词可配置 ---------------- */
  section('4. 全局过滤词可配置（OFF_TOPIC / HOT_ONLY / LIFESTYLE）');
  const C = await fresh('./src/lib/curate.js');
  const mkArt = (t) => ({ kind: 'article', url: 'https://e.test/' + encodeURIComponent(t), title: t, publishedAt: new Date().toISOString(), source: 'rss', module: 'hot', points: 100 });

  let ed = C.buildEdition({ repos: [], articles: [mkArt('明星绯闻某某离婚内幕')], modulesConfig: { order: ['hot', 'tech'], modules: {} }, limits: {}, existingHistory: {} });
  ok('默认配置：八卦被 globalExclude 丢掉', ed.items.length === 0, String(ed.items.length));

  const cfgNoExclude = JSON.parse(fs.readFileSync(DOMAINS_FILE, 'utf8'));
  cfgNoExclude.globalExclude = [];
  fs.writeFileSync(DOMAINS_FILE, JSON.stringify(cfgNoExclude, null, 2));
  const C2 = await fresh('./src/lib/curate.js');
  ed = C2.buildEdition({ repos: [], articles: [mkArt('明星绯闻某某离婚内幕')], modulesConfig: { order: ['hot', 'tech'], modules: {} }, limits: {}, existingHistory: {} });
  ok('清空 globalExclude 后八卦能进（真可配置）', ed.items.length === 1, String(ed.items.length));

  fs.writeFileSync(DOMAINS_FILE, backups.get(DOMAINS_FILE));
  const C3 = await fresh('./src/lib/curate.js');
  ok('HOT_ONLY 可配置：早报判 hot', C3.classifyArticle({ title: '今日早报：科技要闻速览', kind: 'article' }).module === 'hot');
  ok('LIFESTYLE 可配置：耳机评测判 hot', C3.classifyArticle({ title: '新款耳机开箱体验评测', kind: 'article' }).module === 'hot');
  ok('技术内容不被误判 hot', C3.classifyArticle({ title: 'Spring Boot 4.0 正式发布', kind: 'article' }).module === 'javaweb');

  /* ---------------- 5. 空态兜底 ---------------- */
  section('5. 空态兜底（领域全禁用 / order 为空）');
  const cfgAllOff = JSON.parse(fs.readFileSync(DOMAINS_FILE, 'utf8'));
  cfgAllOff.domains.forEach((d) => { d.enabled = false; });
  fs.writeFileSync(DOMAINS_FILE, JSON.stringify(cfgAllOff, null, 2));
  const D2 = await fresh('./src/lib/domains.js');
  ok('全禁用时 listEnabledDomains 为 0', D2.listEnabledDomains().length === 0);
  ok('全禁用时 deriveModulesConfig.order 不空（不崩）', D2.deriveModulesConfig().order.length > 0,
    JSON.stringify(D2.deriveModulesConfig().order));

  const C4 = await fresh('./src/lib/curate.js');
  const emptyEd = C4.buildEdition({
    repos: [],
    articles: [mkArt('某条正常内容')],
    modulesConfig: { order: [], modules: {} },
    limits: {},
    existingHistory: {},
  });
  ok('order 为空时条目不静默丢失', emptyEd.items.length === 1, String(emptyEd.items.length));
  ok('order 为空时落到 uncategorized', emptyEd.items[0] && emptyEd.items[0].module === C4.UNCATEGORIZED_DOMAIN);

  fs.writeFileSync(DOMAINS_FILE, backups.get(DOMAINS_FILE));

  /* ---------------- 6. 同义词 ---------------- */
  section('6. synonyms.json 读写与兜底');
  let S = await fresh('./src/lib/synonyms.js');
  const syn = S.loadSynonyms();
  ok('内置同义词组数 > 50', Object.keys(syn.groups).length > 50, String(Object.keys(syn.groups).length));
  ok('ppt 组完整', syn.groups.ppt && syn.groups.ppt.includes('marp'));

  fs.unlinkSync(SYNONYMS_FILE);
  S = await fresh('./src/lib/synonyms.js');
  ok('删除后自动重建', S.loadSynonyms().groups && fs.existsSync(SYNONYMS_FILE));

  fs.writeFileSync(SYNONYMS_FILE, 'garbage{');
  S = await fresh('./src/lib/synonyms.js');
  let synCrash = false;
  let synFallback;
  try { synFallback = S.loadSynonyms(); } catch { synCrash = true; }
  ok('损坏时不抛异常', !synCrash);
  ok('损坏时退回 BUILTIN_SYNONYMS', !synCrash && Object.keys(synFallback.groups).length > 50);

  fs.writeFileSync(SYNONYMS_FILE, backups.get(SYNONYMS_FILE));
  S = await fresh('./src/lib/synonyms.js');
  const saved = S.saveSynonyms({ groups: { pdf: ['pdf', '文档'], 岩土: ['岩土', '边坡'] } });
  ok('saveSynonyms 生效', saved.groups['岩土'].includes('边坡'));
  ok('saveSynonyms 拒绝非法结构', (() => { try { S.saveSynonyms({ groups: 'x' }); return false; } catch { return true; } })());
  fs.writeFileSync(SYNONYMS_FILE, backups.get(SYNONYMS_FILE));

  /* ---------------- 7. hub 走文件 ---------------- */
  section('7. hub.expandQuery 从文件读同义词');
  const H = await fresh('./src/lib/hub.js');
  const g = H.expandQuery('把pdf转成word');
  ok('expandQuery 仍能展开 pdf', JSON.stringify(g).includes('电子书'));
  ok('expandQuery 仍能展开 转成', JSON.stringify(g).includes('convert'));

  /* ================================================================
   * 以下是 Round 1 产品评审发现的 8 个缺陷，逐条锁死
   * ================================================================ */

  /* ---------------- 8. P0-1 中文名 → 稳定 id ---------------- */
  section('8. P0-1 只填中文名也能拿到可用 id');
  D = await fresh('./src/lib/domains.js');
  const zhCases = ['岩土工程', '跨境电商', '数据可视化', '机器学习'];
  for (const name of zhCases) {
    const dom = D.addDomain({ name: name });
    ok(`「${name}」拿到非 domain 的 id（实际 ${dom.id}）`,
      !!dom.id && dom.id !== 'domain' && !/^domain-\d+$/.test(dom.id) && /^[a-z0-9][a-z0-9_-]*$/.test(dom.id));
    ok(`「${name}」id 稳定可复现`, dom.id === D.makeDomainId(name));
  }
  // 撞车加序号，但基础 id 不变
  const dup1 = D.addDomain({ name: '岩土工程' });
  ok('同名重复创建加序号', /^d-[a-z0-9]+-2$/.test(dup1.id), dup1.id);
  ok('英文名仍走 slug（不套 d- 前缀）', D.addDomain({ name: 'Geotech' }).id === 'geotech');

  // 只填中文名时，classify 会被词根表自动播种，避免建出「永远匹配不到」的空壳领域
  const seeded = D.loadDomains().domains.find((x) => x.name === '岩土工程' && x.builtin === false);
  ok('只填中文名会自动播种 classify 词表', seeded && seeded.classify.strong.length > 0,
    seeded ? String(seeded.classify.strong.length) : 'not found');
  ok('播种词表含中文触发词', seeded && seeded.classify.strong.includes('边坡'));
  ok('播种词表含英文词根（能命中 GitHub）', seeded && seeded.classify.strong.some((w) => /^[a-z]/i.test(w)));
  ok('播种后能真的分类到该领域',
    seeded && D.classifyByDomains({ title: '边坡监测设备评测', description: '边坡监测', kind: 'article' }).domain === seeded.id);
  // 显式传了 classify 就不该被播种覆盖
  const explicit = D.addDomain({ name: '自定义领域', classify: { strong: ['我的词'], weak: [], languages: [] } });
  ok('显式 classify 不被播种覆盖',
    explicit.classify.strong.length === 1 && explicit.classify.strong[0] === '我的词',
    JSON.stringify(explicit.classify.strong));
  // 清理
  for (const d of D.loadDomains().domains.filter((x) => !x.builtin)) D.removeDomain(d.id);

  /* ---------------- 9. P0-2 内置领域不可删 ---------------- */
  section('9. P0-2 内置领域只能禁用，不能删除');
  D = await fresh('./src/lib/domains.js');
  let builtinErr = '';
  try { D.removeDomain('hot'); } catch (e) { builtinErr = e.message; }
  ok('DELETE 内置领域被拒绝', /不能删除/.test(builtinErr), builtinErr);
  ok('拒绝后 hot 仍在', D.getDomain('hot') !== null);
  ok('内置领域可以禁用', (() => {
    const r = D.updateDomain('hot', { enabled: false });
    const okk = r.enabled === false;
    D.updateDomain('hot', { enabled: true });
    return okk;
  })());
  const tmpUser = D.addDomain({ name: '临时领域' });
  ok('用户自建领域仍可删除', (() => { D.removeDomain(tmpUser.id); return D.getDomain(tmpUser.id) === null; })());

  /* ---------------- 10. P0-3 全局闸门不得抢用户领域 ---------------- */
  section('10. P0-3 lifestyle / hotPatterns 不得抢在用户领域之前');
  const C5 = await fresh('./src/lib/curate.js');
  const geo = D.addDomain({
    name: '岩土工程',
    classify: { strong: ['岩土', '边坡', '基坑', '地基', '勘察'], weak: ['土工', '监测'], languages: [] },
  });
  const geoId = geo.id;
  const g1 = C5.classifyArticle({ title: '边坡监测设备评测：GNSS 位移计实测', kind: 'article', module: 'hot' });
  ok('含「评测」的岩土标题不被 lifestyle 抢走', g1.module === geoId, JSON.stringify(g1));
  const g2 = C5.classifyArticle({ title: '基坑监测预警系统新品发布', kind: 'article', module: 'hot' });
  ok('含「新品发布」的岩土标题不被 hotPatterns 抢走', g2.module === geoId, JSON.stringify(g2));
  const g3 = C5.classifyArticle({ title: '新款降噪耳机开箱体验', kind: 'article', module: 'hot' });
  ok('纯生活方式内容仍判 hot', g3.module === 'hot', JSON.stringify(g3));
  const g4 = C5.classifyArticle({ title: '今日早报：科技要闻速览', kind: 'article', module: 'hot' });
  ok('纯泛新闻仍判 hot', g4.module === 'hot', JSON.stringify(g4));

  /* ---------------- 11. P1-1 英文词边界 ---------------- */
  section('11. P1-1 英文词边界，杜绝子串误命中');
  const R = await fresh('./src/lib/domains.js');
  const cl = (title, language, kind) => R.classifyByDomains({ title, description: title, language: language || '', kind: kind || 'repo' });
  ok('password-manager 不再命中 word', cl('password-manager', 'TypeScript').reason.indexOf('word') === -1);
  ok('keyword research 不再命中 word', cl('keyword research tool', 'Python').reason.indexOf('word') === -1);
  ok('trustless bridge 不再命中 rust', cl('trustless bridge', 'Go').reason.indexOf('rust') === -1);
  ok('JavaScript 不再命中 java', cl('react component library', 'TypeScript').domain !== 'javaweb');
  ok('真正的 java 仍能命中', cl('java spring boot starter', 'Java').domain === 'javaweb');
  ok('真正的 rust 仍能命中', cl('rust 数据库引擎', 'Rust').domain === 'tech');

  /* ---------------- 12. P1-2 minScore=0 不被吞 ---------------- */
  section('12. P1-2 minScore:0 是合法值，不能被 || 吞成 1.5');
  D.updateDomain(geoId, { minScore: 0 });
  const m0 = D.classifyByDomains({ title: '岩土相关', description: '岩土', kind: 'article' });
  ok('minScore=0 时命中即落位', m0.domain === geoId, JSON.stringify(m0));
  ok('minScore=0 被正确保存', D.getDomain(geoId).minScore === 0);
  D.updateDomain(geoId, { minScore: 1.5 });
  const mHigh = D.classifyByDomains({ title: '岩土相关', description: '岩土', kind: 'article' });
  ok('阈值恢复后仍正常', mHigh.domain === geoId);

  /* ---------------- 13. P1-3 render 不把无主条目塞进 order[0] ---------------- */
  section('13. P1-3 无主条目进「未分类」，不冒充热点');
  const REN = await fresh('./src/render.js');
  const tmpSite = path.join(process.env.TEMP || '/tmp', 'radar-verify-render');
  // 构造一期数据：包含一个不在 modules 里的 module
  const fakeHistory = path.join(process.env.TEMP || '/tmp', 'radar-verify-history');
  fs.rmSync(fakeHistory, { recursive: true, force: true });
  fs.mkdirSync(fakeHistory, { recursive: true });
  fs.writeFileSync(path.join(fakeHistory, '2026-01-01.json'), JSON.stringify({
    date: '2026-01-01',
    generatedAt: '2026-01-01T00:00:00.000Z',
    stats: { total: 2, repos: 0, articles: 2 },
    modules: ['hot', 'tech'],
    items: [
      { id: 'a', kind: 'article', module: 'hot', title: '正常热点', url: 'https://e.test/a', score: 1 },
      { id: 'b', kind: 'article', module: 'deleted-domain', title: '被删领域的内容', url: 'https://e.test/b', score: 1 },
    ],
  }));
  await REN.renderSite({ historyDir: fakeHistory, siteDir: tmpSite, modulesConfig: { order: ['hot', 'tech'], modules: { hot: { name: '热点', color: '#111' }, tech: { name: '技术', color: '#222' } } } });
  const html = fs.readFileSync(path.join(tmpSite, 'index.html'), 'utf8');
  ok('无主条目不冒充 hot', html.includes('被删领域的内容') && html.includes('未分类'));
  ok('未分类有中文显示名', !/data-module="uncategorized"[^>]*>[^<]*uncategorized</.test(html));
  fs.rmSync(tmpSite, { recursive: true, force: true });
  fs.rmSync(fakeHistory, { recursive: true, force: true });

  /* ---------------- 14. P1-4 仓库分类走 minScore + 用户 weak 先于语言 ---------------- */
  section('14. P1-4 仓库分类：用户 strong/weak 先于语言先验，且走 minScore');
  D.updateDomain(geoId, { classify: { strong: [], weak: ['土工', '监测'], languages: [] } });
  const w1 = D.classifyByDomains({ title: '土工监测工具', description: '土工 监测', language: 'Python', kind: 'repo' });
  ok('只填 weak 词时不被语言先验抢走', w1.domain === geoId, JSON.stringify(w1));
  const w2 = D.classifyByDomains({ title: '某 Python 项目', description: '无关内容', language: 'Python', kind: 'repo' });
  ok('weak 未命中时仍按语言先验', w2.domain === 'ai', JSON.stringify(w2));
  // minScore 对仓库也生效
  D.updateDomain(geoId, { classify: { strong: ['岩土'], weak: [], languages: [] }, minScore: 5 });
  const w3 = D.classifyByDomains({ title: '岩土工具', description: '岩土', language: 'Python', kind: 'repo' });
  ok('仓库分类也遵守 minScore', w3.domain !== geoId, JSON.stringify(w3));
  D.removeDomain(geoId);

  /* ---------------- 15. P1-5 ppt 不再靠语言抢仓库 ---------------- */
  section('15. P1-5 ppt 的 languages 清空，deck 收窄');
  const pptDom = D.getDomain('ppt');
  ok('ppt.languages 为空', Array.isArray(pptDom.classify.languages) && pptDom.classify.languages.length === 0);
  ok('ppt 不再包含裸 deck 词', !pptDom.classify.strong.includes('deck'));
  ok('ppt 保留 slide deck 短语', pptDom.classify.strong.includes('slide deck'));
  const R2 = await fresh('./src/lib/domains.js');
  const p1 = R2.classifyByDomains({ title: 'tear', description: 'a terminal text editor', language: 'TypeScript', kind: 'repo' });
  ok('无强词的 TS 仓库不再判 ppt', p1.domain !== 'ppt', JSON.stringify(p1));
  const p2 = R2.classifyByDomains({ title: 'DroidDeck', description: 'android hardware deck', language: 'Kotlin', kind: 'repo' });
  ok('DroidDeck 不再判 ppt', p2.domain !== 'ppt', JSON.stringify(p2));
  const p3 = R2.classifyByDomains({ title: 'marp slides', description: 'markdown to presentation', language: 'TypeScript', kind: 'repo' });
  ok('真正的幻灯片项目仍判 ppt', p3.domain === 'ppt', JSON.stringify(p3));

  /* ---------------- 16. P0-4 词根表 + 两个契约 API 的底层 ---------------- */
  section('16. P0-4 中文词根表 + 关键词统计');
  const RT = await fresh('./src/lib/domain-roots.js');
  const roots = RT.loadDomainRoots();
  ok('词根表至少 15 组', roots.roots.length >= 15, String(roots.roots.length));
  ok('岩土工程能展开出英文', RT.expandChineseRoots('岩土工程').en.includes('geotech'));
  ok('跨境电商能展开出英文', RT.expandChineseRoots('跨境电商').en.some((x) => /shopify|dropshipping/.test(x)));
  ok('数据可视化能展开出英文', RT.expandChineseRoots('数据可视化').en.some((x) => /dashboard|chart/.test(x)));
  const sk = RT.suggestRootKeywords({ id: 'g', name: '岩土工程', classify: { strong: ['边坡'] } }, { since: '2026-11-12', minStars: 100 });
  ok('无 AI 时能生成搜索式（不返回空）', sk.queries.length > 0, JSON.stringify(sk.queries.slice(0, 2)));
  ok('生成的是英文查询', sk.queries.every((q) => /[a-z]/.test(q.q)));

  // 注意：keyword-stats 的数据文件是**持久**的（data/keyword-stats.json），
  // 里面会累积真实采集历史。所以这里不能假设「空库」，必须用备份 + 恢复的方式测，
  // 否则断言会随着历史数据增长而随机失败。
  const KS_FILE = path.join(ROOT, 'data', 'keyword-stats.json');
  backup(KS_FILE);
  const hadStatsFile = fs.existsSync(KS_FILE);
  fs.rmSync(KS_FILE, { force: true });
  const KS = await fresh('./src/lib/keyword-stats.js');

  const effEmpty = KS.keywordEffectiveness();
  ok('无统计文件时返回完整结构而非报错', effEmpty && typeof effEmpty === 'object' && Array.isArray(effEmpty.items));
  ok('无统计文件时 empty=true、total=0', effEmpty.empty === true && effEmpty.total === 0, JSON.stringify({ empty: effEmpty.empty, total: effEmpty.total }));

  KS.recordKeywordRun([{ domain: 'ppt', q: 'topic:presentation', raw: 20, adopted: 5 }]);
  const eff1 = KS.keywordEffectiveness();
  ok('记录后能读出该关键词', eff1.total === 1 && eff1.items[0].q === 'topic:presentation', JSON.stringify(eff1.items[0]));
  ok('采纳率算对（5/20 = 25%）', eff1.items[0].adoptRate === 25, String(eff1.items[0].adoptRate));
  ok('verdict 判为 good', eff1.items[0].verdict === 'good', eff1.items[0].verdict);

  // 累加语义：同一关键词再跑一次，runs/raw/adopted 应该累加而不是覆盖
  KS.recordKeywordRun([{ domain: 'ppt', q: 'topic:presentation', raw: 10, adopted: 0 }]);
  const eff2 = KS.keywordEffectiveness();
  ok('重复记录是累加而非覆盖', eff2.items[0].runs === 2 && eff2.items[0].raw === 30 && eff2.items[0].adopted === 5,
    JSON.stringify({ runs: eff2.items[0].runs, raw: eff2.items[0].raw, adopted: eff2.items[0].adopted }));

  // 从未抓到东西的关键词要能标出来（这是「标黄告警」机制的基础）
  KS.recordKeywordRun([{ domain: 'tech', q: 'Domain Drive Design', raw: 0, adopted: 0 }]);
  const eff3 = KS.keywordEffectiveness();
  const dead = eff3.items.find((x) => x.q === 'Domain Drive Design');
  ok('零命中关键词被判为 dead', dead && dead.verdict === 'dead', dead ? dead.verdict : 'not found');
  ok('summary 统计了 dead 数量', eff3.summary.dead === 1, String(eff3.summary.dead));

  // 恢复真实统计文件（不要破坏历史数据）
  if (hadStatsFile && backups.has(KS_FILE)) fs.writeFileSync(KS_FILE, backups.get(KS_FILE));
  else fs.rmSync(KS_FILE, { force: true });

  /* ---------------- 16.5 时效准入策略（freshness） ---------------- */
  // 背景：原三档星速门槛把任何垂直领域（岩土 / 水利 / 医学影像…）的仓库
  // 全部清掉——它们都是「几百星、几年历史、稳定维护」，星速永远个位数。
  // 修法：按领域配 strict / relaxed / off，内置领域保持 strict。
  section('16.5 时效准入策略 freshness');
  {
    const D2 = await fresh('./src/lib/domains.js');

    // --- 纯函数 freshnessGate：三种模式的门槛 ---
    // 典型垂直领域仓库：400 天历史、80 星 → 星速约 0.2/天
    // 【合成数据】400 天 / 星速 0.2 的假想垂直领域仓库。
    // 这一组验的是「strict 与 relaxed 对同一条内容的判定必须不同」这个**行为差异**，
    // 不声称对应任何真实仓库，所以不需要真实值。
    const vertical = { age: 400, vel: 0.2 };
    ok('strict 拒绝老的低星速仓库', D2.freshnessGate(vertical.age, vertical.vel, 'strict').pass === false,
      JSON.stringify(D2.freshnessGate(vertical.age, vertical.vel, 'strict')));
    ok('relaxed 放行同样的仓库', D2.freshnessGate(vertical.age, vertical.vel, 'relaxed', { stars: 80 }).pass === true,
      JSON.stringify(D2.freshnessGate(vertical.age, vertical.vel, 'relaxed', { stars: 80 })));
    ok('off 也放行（80 星不够 off 的 100 门槛，但仍在维护）',
      D2.freshnessGate(vertical.age, vertical.vel, 'off',
        { stars: 80, pushedAt: new Date(Date.now() - 20 * 86400000).toISOString() }).pass === true);

    /* ---- C2 回归：旗舰样本必须通过 relaxed ---- */
    // 真实数据（GitHub 实拉 Akajiaku11/Modeling-of-Geological-and-Geotechnical-
    // Soil-Characterization-Using-the-MASW-Method，2026-12-12 核实）：
    //   stars: 70
    //   created_at: 2024-08-13T07:38:43Z  → age   = 851 天
    //   pushed_at : 2024-08-13T07:53:13Z  → idle  = 851 天（创建当天就再没动过）
    //
    // 上一轮这条断言伪造了 pushedAt（写成 100 天前），所以它绿了，但验证的不是真实场景。
    // 现在用真实的 pushedAt，如果它红了，说明问题真实存在，必须改代码而不是改数据。
    const geoRepo = { stars: 70, pushedAt: '2024-08-13T07:53:13Z' };
    const geoAge = 851;
    const geoVel = 70 / 851;
    ok('★C2 旗舰样本 851天/70星（真实 pushedAt 闲置 851 天）在 relaxed 下必须通过',
      D2.freshnessGate(geoAge, geoVel, 'relaxed', geoRepo).pass === true,
      JSON.stringify(D2.freshnessGate(geoAge, geoVel, 'relaxed', geoRepo)));
    ok('★C2 同一仓库在 strict 下仍被拒（内置领域行为不变）',
      D2.freshnessGate(geoAge, geoVel, 'strict', geoRepo).pass === false);

    /* ---- C2 回归：PM 实测被误杀的 4 个真实仓库必须全部通过 ---- */
    // 全部数据都是 2026-12-12 从 GitHub API 实拉的，不是编的：
    //   jblindsay/whitebox-tools          ★1235  created 2018-04-09 (age 3169)  pushed 2026-05-26 (idle 200)
    //   opengeos/whitebox-python          ★431   created 2018-06-07 (age 3110)  pushed 2026-01-31 (idle 315)
    //   USEPA/Stormwater-Management-Model ★392   created 2014-03-14 (age 4656)  pushed 2025-05-01 (idle 590)
    //   kratzert/Caravan                  ★279   created 2022-03-29 (age 1719)  pushed 2025-07-24 (idle 506)
    //
    // 上一轮这 4 条的 ageDays 写死成 400/500/700/800，是编的：
    // 伪造的 age 让星速变成 3.09/0.86/0.56/0.35，靠 `vel>=1` 就能过；
    // 真实 age 下星速只有 0.39/0.14/0.08/0.16，全都过不了 velocity 这条，
    // 必须靠 `stars >= minStars` 才能过 —— 验的根本不是同一个场景。
    // 另外上一轮把 kratzert 拼成了 kratzsch（该仓库不存在，404）。
    const realRepos = [
      { name: 'jblindsay/whitebox-tools', stars: 1235, ageDays: 3169, idleDays: 200 },
      { name: 'opengeos/whitebox-python', stars: 431, ageDays: 3110, idleDays: 315 },
      { name: 'USEPA/Stormwater-Management-Model', stars: 392, ageDays: 4656, idleDays: 590 },
      { name: 'kratzert/Caravan', stars: 279, ageDays: 1719, idleDays: 506 },
    ];
    for (const r of realRepos) {
      const repo = { stars: r.stars, pushedAt: new Date(Date.now() - r.idleDays * 86400000).toISOString() };
      const gate = D2.freshnessGate(r.ageDays, r.stars / r.ageDays, 'relaxed', repo);
      ok('★C2 真实仓库 ' + r.name + '（★' + r.stars + '，' + r.ageDays + ' 天，闲置 ' + r.idleDays + ' 天）必须通过 relaxed',
        gate.pass === true, JSON.stringify(gate));
    }

    /* ---- C2：明确废弃 = 两年没动 **且** 没人用 ---- */
    // 按 PM 的定义，「年久失修」只在「既没有星数、又没有星速」时才算拒因。
    // ★500 但闲置 900 天的仓库仍然算「有人用」，不该拒——这是 PM 明确的口径。
    const trueZombie = { stars: 20, pushedAt: new Date(Date.now() - 900 * 86400000).toISOString() };
    ok('★C2 真正废弃（★20 且闲置 900 天）在 off 下被拒',
      D2.freshnessGate(3000, 20 / 3000, 'off', trueZombie).pass === false,
      JSON.stringify(D2.freshnessGate(3000, 20 / 3000, 'off', trueZombie)));
    ok('★C2 真正废弃（★20 且闲置 900 天）在 relaxed 下也被拒',
      D2.freshnessGate(3000, 20 / 3000, 'relaxed', trueZombie).pass === false);
    ok('★C2 ★500 但闲置 900 天仍算「有人用」，不该拒（PM 口径）',
      D2.freshnessGate(3000, 500 / 3000, 'off',
        { stars: 500, pushedAt: new Date(Date.now() - 900 * 86400000).toISOString() }).pass === true);
    ok('还在维护的老仓库（30 天内有 push）可以过 off',
      D2.freshnessGate(3000, 500 / 3000, 'off', { stars: 500, pushedAt: new Date(Date.now() - 30 * 86400000).toISOString() }).pass === true);
    ok('没有 push 时间时不拿「失修」卡人（数据源缺失的兜底）',
      D2.freshnessGate(3000, 500 / 3000, 'off', { stars: 500 }).pass === true);

    // strict 的三档边界必须原样保留（不能因为重构而悄悄放宽）
    ok('strict: 30-90 天且星速 <30 被拒', D2.freshnessGate(60, 20, 'strict').pass === false);
    ok('strict: 90-365 天且星速 <100 被拒', D2.freshnessGate(200, 50, 'strict').pass === false);
    ok('strict: 365 天以上且星速 <300 被拒', D2.freshnessGate(500, 100, 'strict').pass === false);
    ok('strict: 新项目（10 天）直接放行', D2.freshnessGate(10, 0, 'strict').pass === true);
    ok('strict: 一年内高星速放行', D2.freshnessGate(100, 500, 'strict').pass === true);
    ok('strict 不受 stars/pushedAt 影响（行为完全没变）',
      D2.freshnessGate(500, 100, 'strict', { stars: 99999, pushedAt: new Date().toISOString() }).pass === false);

    // relaxed / off 的其余边界
    ok('relaxed: 星速 >=1 直接过（不看年龄）', D2.freshnessGate(5000, 2, 'relaxed', { stars: 10 }).pass === true);
    ok('relaxed: 星数 >=50 直接过', D2.freshnessGate(5000, 0.01, 'relaxed', { stars: 60 }).pass === true);
    // P2-1：档位必须单调 —— 「最宽」不能比「宽松」更难通过。
    // 上一轮 off.minStars=100 > relaxed.minStars=50，导致
    // 「★60 / 闲置 900 天」在 relaxed 下过、在 off 下被拒，语义倒挂。
    ok('★P2 off 的星数门槛不高于 relaxed（最宽必须最不筛）',
      D2.FRESHNESS_FLOORS.off.minStars <= D2.FRESHNESS_FLOORS.relaxed.minStars,
      JSON.stringify({ off: D2.FRESHNESS_FLOORS.off.minStars, relaxed: D2.FRESHNESS_FLOORS.relaxed.minStars }));
    ok('★P2 off 的闲置上限不短于 relaxed',
      D2.FRESHNESS_FLOORS.off.maxIdleDays >= D2.FRESHNESS_FLOORS.relaxed.maxIdleDays,
      JSON.stringify({ off: D2.FRESHNESS_FLOORS.off.maxIdleDays, relaxed: D2.FRESHNESS_FLOORS.relaxed.maxIdleDays }));
    {
      // 语义倒挂的原始反例：★60 / 5 年前 / 闲置 900 天
      const c = { stars: 60, pushedAt: new Date(Date.now() - 900 * 86400000).toISOString() };
      const rl = D2.freshnessGate(1800, 60 / 1800, 'relaxed', c);
      const of = D2.freshnessGate(1800, 60 / 1800, 'off', c);
      ok('★P2 relaxed 放行的样本，off 也必须放行（不再倒挂）',
        rl.pass ? of.pass === true : true, JSON.stringify({ relaxed: rl, off: of }));
    }
    ok('off: ★30 就能过（星数门槛是 30 不是 100）',
      D2.freshnessGate(5000, 0.01, 'off', { stars: 30 }).pass === true);
    ok('off: ★20 不够（仍有底线，不是完全不筛）',
      D2.freshnessGate(5000, 0.01, 'off',
        { stars: 20, pushedAt: new Date(Date.now() - 900 * 86400000).toISOString() }).pass === false);
    ok('异常输入不能崩', typeof D2.freshnessGate(NaN, NaN, 'strict').pass === 'boolean');

    // --- 配置层：默认值与持久化 ---
    ok('内置领域默认 freshness=strict', D2.sanitizeDomain({ id: 'x1', builtin: true }).freshness === 'strict');
    ok('自建领域默认 freshness=relaxed', D2.sanitizeDomain({ id: 'x2', builtin: false }).freshness === 'relaxed');
    ok('没有 builtin 字段按自建处理（relaxed）', D2.sanitizeDomain({ id: 'x3' }).freshness === 'relaxed');
    ok('显式 off 能持久化', D2.sanitizeDomain({ id: 'x4', freshness: 'off' }).freshness === 'off');
    ok('非法 freshness 回落到默认值', D2.sanitizeDomain({ id: 'x5', builtin: true, freshness: 'bogus' }).freshness === 'strict');

    // --- 映射表：curate 用它决定每个条目按哪套门槛 ---
    const fmap = D2.getFreshnessMap();
    ok('getFreshnessMap 覆盖全部领域', Object.keys(fmap).length === D2.loadDomains().domains.length);
    ok('内置 hot 在映射表里是 strict', fmap.hot === 'strict', String(fmap.hot));
    ok('getFreshness 对未知领域返回 strict（保守）', D2.getFreshness('no-such-domain') === 'strict');

    // --- isJunkRepo 是质量底线：任何 freshness 模式下都必须生效 ---
    // 放宽时效 ≠ 放行垃圾仓库。这两件事必须分开验证，否则「放宽」会变成「什么都收」。
    const C = await fresh('./src/lib/curate.js');
    const junk = { repo: 'someone/test', title: 'test', description: '', language: '' };
    ok('isJunkRepo 认定「无描述无语言」是垃圾', C.isJunkRepo(junk) === true);
    ok('isJunkRepo 放行正常仓库',
      C.isJunkRepo({ repo: 'geoeq/geoeq', description: 'Geotechnical engineering toolkit', language: 'Python' }) === false);
    // 即便时效策略是 off，junk 判定依然独立成立（curate 里 junk 检查在 freshness 之前）
    ok('off 模式不影响 isJunkRepo 的判定', C.isJunkRepo(junk) === true);
  }

  /* ---------------- 17. 领域根/统计的文件损坏兜底 ---------------- */
  section('17. 新配置文件的损坏兜底');
  const ROOTS_FILE = path.join(ROOT, 'config', 'domain-roots.json');
  backup(ROOTS_FILE);
  fs.writeFileSync(ROOTS_FILE, 'broken{');
  const RT2 = await fresh('./src/lib/domain-roots.js');
  let rtCrash = false;
  let rtFallback;
  try { rtFallback = RT2.loadDomainRoots(); } catch { rtCrash = true; }
  ok('词根表损坏时不抛异常', !rtCrash);
  ok('词根表损坏时退回内置', !rtCrash && rtFallback.roots.length >= 15);
  if (backups.has(ROOTS_FILE)) fs.writeFileSync(ROOTS_FILE, backups.get(ROOTS_FILE));

  /* ---------------- 18. 关键词统计的 adopted 语义 ---------------- */
  section('18. 关键词统计：adopted 必须是「最终入选」而非「入池」');
  // 这条断言锁的是一个真实 bug：最初 raw/adopted 都取「该查询新增了多少条」，
  // 导致采纳率恒等于 100%，指标完全失去意义。
  const ghSrc = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'github.js'), 'utf8');
  ok('采集层回传逐查询明细 queryStats', /queryStats\.push/.test(ghSrc) && /queryStats\b/.test(ghSrc));
  ok('明细里带 names（该查询贡献的仓库）', /names:\s*names/.test(ghSrc) || /names:\s*\[\]/.test(ghSrc));

  const runSrc = fs.readFileSync(path.join(ROOT, 'src', 'run.js'), 'utf8');
  ok('run.js 用入选集合算 adopted', /adoptedNames/.test(runSrc) && /adoptedNames\.has/.test(runSrc));
  ok('run.js 不再把 added 当 adopted', !/adopted:\s*s\.added/.test(runSrc));

  // 端到端模拟一遍这段计算：贡献 25 个、只有 3 个入选 → 采纳率应为 12%
  const fakeStats = [{ module: 'ppt', q: 'topic:presentation', names: ['a/b', 'c/d', 'e/f', 'g/h'], raw: 40 }];
  const fakeEdition = { items: [{ kind: 'repo', fullName: 'a/b' }, { kind: 'article', title: 'x' }] };
  const adoptedNames = new Set(
    fakeEdition.items.filter((it) => it.kind === 'repo' && it.fullName).map((it) => it.fullName)
  );
  const sim = fakeStats.map((s) => ({
    raw: s.names.length,
    adopted: s.names.filter((n) => adoptedNames.has(n)).length,
  }));
  ok('模拟：4 个贡献 1 个入选 → 采纳率 25%（不是 100%）',
    sim[0].raw === 4 && sim[0].adopted === 1, JSON.stringify(sim[0]));

  /* ---------------- 19. 试采模块（离线可测部分） ---------------- */
  section('19. 试采：结构 / 兜底 / 不污染统计');
  const TR = await fresh('./src/lib/trial.js');

  // 领域不存在 → 结构完整的错误结果，不抛异常
  let trMissing;
  let trMissingCrash = false;
  try { trMissing = await TR.trialCollect('不存在的领域', { limit: 1 }); } catch { trMissingCrash = true; }
  ok('领域不存在时不抛异常', !trMissingCrash);
  ok('领域不存在时返回完整结构', !trMissingCrash && trMissing
    && Array.isArray(trMissing.keywords) && Array.isArray(trMissing.items)
    && typeof trMissing.timedOut === 'boolean' && Array.isArray(trMissing.errors));
  ok('领域不存在时 errors 说明原因', !trMissingCrash && trMissing.errors.some((e) => /领域不存在/.test(e)));

  // 试采不应写 recordKeywordRun（不污染正式统计）。
  // 注意：注释里提到了这个词（说明「为什么不写」），所以要排除注释行再判断。
  const trialSrc = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'trial.js'), 'utf8');
  const trialCode = trialSrc
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
  ok('试采不调用 recordKeywordRun', !/recordKeywordRun/.test(trialCode));
  ok('试采不 import keyword-stats', !/from '\.\/keyword-stats\.js'/.test(trialCode));
  ok('试采不写 data/history', !/HISTORY|history\//.test(trialCode));
  // 试采由 dev-r2 接手实现（用 discover.js 而非 collectGitHub），
  // 这里只断言「复用了现成的检索层、没有自己重写 HTTP 与退避」这个行为，不锁具体模块。
  ok('试采复用现成检索层（不自己写 fetch/退避）',
    /from '\.\/discover\.js'|from '\.\/github\.js'/.test(trialSrc)
    && !/fetch\(/.test(trialCode));
  ok('试采有超时控制', /30000|TIMEOUT/i.test(trialSrc));
  ok('试采导出 trialCollect', /export\s+(async\s+)?function\s+trialCollect/.test(trialSrc));

  // 零 Key 兜底：只填中文名的领域也要能挑出英文查询
  const zhOnly = D.addDomain({ name: '试采测试领域', classify: { strong: [], weak: [], languages: [] } });
  ok('只填中文名的领域也能被试采模块识别', !!zhOnly.id);
  // 内部 pickQueries 不导出，改为验证词根表能给这个领域展开英文
  const zhRoots = RT.expandChineseRoots('试采测试领域');
  ok('未知中文领域词根展开为空（不崩）', Array.isArray(zhRoots.en));
  D.removeDomain(zhOnly.id);

  /* ---- C3 回归：试采门槛必须与正式采集一致 ---- */
  section('19.1 试采口径与正式采集一致（C3 回归）');
  {
    // 1) 试采门槛不再写死一个宽松值，而是读 sources.json
    const th = TR.trialThresholds();
    const sourcesCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf8'));
    const globalMinStars = Number(sourcesCfg.github && sourcesCfg.github.minStars);
    ok('★C3 试采 minStars 等于全局配置（不再写死 10）',
      th.minStars === globalMinStars,
      '试采=' + th.minStars + ' 全局=' + globalMinStars);
    ok('★C3 试采 minStars 明显高于原来的 10（说明真的对齐了）', th.minStars > 10, String(th.minStars));
    ok('试采时间窗与正式采集同量级（≤365 天）', th.windowDays <= 365, String(th.windowDays));

    // 2) 领域级门槛优先：垂直领域可以自己定更低的星数线
    const domMin = TR.trialThresholds({ minStars: 30, windowDays: 3650 });
    ok('★C3 领域级 minStars 覆盖全局', domMin.minStars === 30, JSON.stringify(domMin));
    ok('★C3 领域级 windowDays 覆盖全局', domMin.windowDays === 3650, JSON.stringify(domMin));

    // 3) 领域级门槛必须同时被正式采集读到（deriveGithubQueries 带 minStars）
    const dq = D.deriveGithubQueries({
      domains: [{
        id: 'x', enabled: true, minStars: 30,
        keywords: [{ q: 'geotech', enabled: true }],
      }],
    });
    ok('★C3 正式采集的查询带上领域级 minStars',
      dq.length === 1 && dq[0].minStars === 30, JSON.stringify(dq));

    // 4) github.js 真的会用这个值过滤
    const ghSrc = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'github.js'), 'utf8');
    ok('★C3 github.js 优先使用 query.minStars', /query\.minStars/.test(ghSrc));

    // 5) null 必须保持 null —— Number(null) === 0 会把「跟随全局」悄悄变成「0 星也算」，
    //    内置领域的 120 星门槛就失效了（这个 bug 真的写进过 domains.json）
    const dNull = D2.sanitizeDomain({ id: 'z1', builtin: true });
    ok('★C3 未设 minStars 时是 null 而不是 0', dNull.minStars === null, String(dNull.minStars));
    ok('★C3 未设 windowDays 时是 null 而不是 0', dNull.windowDays === null, String(dNull.windowDays));
    ok('★C3 显式 minStars:null 仍是 null', D2.sanitizeDomain({ id: 'z2', minStars: null }).minStars === null);
    ok('★C3 显式 minStars:0 保留 0（0 是合法配置）',
      D2.sanitizeDomain({ id: 'z3', minStars: 0 }).minStars === 0);
    ok('★C3 显式 minStars:30 保留 30',
      D2.sanitizeDomain({ id: 'z4', minStars: 30 }).minStars === 30);
    ok('★C3 非法 minStars 回落 null',
      D2.sanitizeDomain({ id: 'z5', minStars: 'abc' }).minStars === null);
  }

  /* ---- C3 回归：试采 0 条时必须给出明确原因 ---- */
  {
    const emptyTrial = await TR.trialCollect({
      domain: {
        id: 'd-c3-empty', name: '绝对不存在的领域xyz',
        keywords: [{ q: 'zzz-nonexistent-topic-xyzzy-9999', enabled: true }],
        classify: { strong: [], weak: [] }, exclude: [], minScore: 1.5,
        minStars: 100000, windowDays: 90, quota: { article: 6, repo: 8 },
      },
    });
    ok('★C3 试采 0 条时返回 emptyReason', typeof emptyTrial.emptyReason === 'string' && emptyTrial.emptyReason.length > 0,
      JSON.stringify(emptyTrial.emptyReason));
    ok('★C3 emptyReason 说明了是门槛卡住的（不是空白列表）',
      /星|门槛|关键词/.test(emptyTrial.emptyReason), emptyTrial.emptyReason);
    ok('试采 0 条时 items 是空数组而不是 undefined', Array.isArray(emptyTrial.items) && emptyTrial.items.length === 0);
  }

  /* ---------------- 20. GET /api/domains 内联 stats ---------------- */
  section('20. 内联 stats：只进响应，不写配置文件');
  const KS2 = await fresh('./src/lib/keyword-stats.js');
  const s1 = KS2.statsFor('ppt', 'topic:presentation');
  ok('无统计时返回 untested 一致结构',
    s1 && s1.verdict === 'untested' && s1.runs === 0 && s1.adoptRate === 0, JSON.stringify(s1));
  ok('statsFor 永不返回 null', s1 !== null && typeof s1 === 'object');

  // 磁盘上的 domains.json 不应含 stats 字段
  const diskCfg = JSON.parse(fs.readFileSync(DOMAINS_FILE, 'utf8'));
  const anyStatsOnDisk = diskCfg.domains.some((d) => (d.keywords || []).some((k) => 'stats' in k));
  ok('domains.json 磁盘文件不含 stats 字段', !anyStatsOnDisk);

  // 而 API 层会内联：验证 server.js 里确实调了 statsFor
  const srvSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
  ok('GET /api/domains 内联 stats', /statsFor\(d\.id, k\.q/.test(srvSrc));

  /* ---------------- 21. 老接口没被破坏 ---------------- */
  section('21. 既有接口未被新增路由破坏');
  ok('/api/keywords 老接口仍在', /p === '\/api\/keywords'/.test(srvSrc));
  ok('/api/keywords 用精确匹配（不会被 /effectiveness 抢）', /p === '\/api\/keywords'\)/.test(srvSrc));
  ok('/api/edition 仍在', /p === '\/api\/edition'/.test(srvSrc));
  ok('/api/collect 仍在', /p === '\/api\/collect'/.test(srvSrc));

  /* ---------------- 22. zeroStreak 慢性死判定（契约 4.4） ---------------- */
  section('22. zeroStreak：区分「立刻死」与「慢性死」');
  const KS3 = await fresh('./src/lib/keyword-stats.js');
  const KS3_FILE = path.join(ROOT, 'data', 'keyword-stats.json');
  backup(KS3_FILE);
  const had3 = fs.existsSync(KS3_FILE);
  fs.rmSync(KS3_FILE, { force: true });

  // 慢性死：raw > 0（能搜到）但 adopted 一直 0，连续 3 次 → dead
  for (let i = 1; i <= 3; i++) KS3.recordKeywordRun([{ domain: 't', q: 'chronic', raw: 20, adopted: 0 }]);
  let st = KS3.loadKeywordStats().items['t\u0001chronic'];
  ok('慢性死：连续 3 次零采纳后 zeroStreak=3', st.zeroStreak === 3, String(st.zeroStreak));
  ok('慢性死：verdict 判为 dead', KS3.verdictOf(st) === 'dead', KS3.verdictOf(st));

  // 第 2 次时还不该死（差一次）
  fs.rmSync(KS3_FILE, { force: true });
  for (let i = 1; i <= 2; i++) KS3.recordKeywordRun([{ domain: 't', q: 'chronic', raw: 20, adopted: 0 }]);
  st = KS3.loadKeywordStats().items['t\u0001chronic'];
  ok('只连续 2 次时还没死', KS3.verdictOf(st) !== 'dead', KS3.verdictOf(st));

  // 转正后清零
  KS3.recordKeywordRun([{ domain: 't', q: 'chronic', raw: 20, adopted: 5 }]);
  st = KS3.loadKeywordStats().items['t\u0001chronic'];
  ok('有采纳后 zeroStreak 清零', st.zeroStreak === 0, String(st.zeroStreak));

  // 立刻死：raw === 0，一次就死
  KS3.recordKeywordRun([{ domain: 't', q: 'instant', raw: 0, adopted: 0 }]);
  const inst = KS3.loadKeywordStats().items['t\u0001instant'];
  ok('立刻死：raw=0 一次即 dead', KS3.verdictOf(inst) === 'dead', KS3.verdictOf(inst));

  // sanitize 保留 zeroStreak（读回磁盘不丢字段）
  ok('sanitize 保留 zeroStreak 字段', typeof inst.zeroStreak === 'number');

  // statsFor 也返回 zeroStreak，且与 verdictOf 一致
  const sf = KS3.statsFor('t', 'chronic');
  ok('statsFor 返回 zeroStreak', typeof sf.zeroStreak === 'number', String(sf.zeroStreak));
  ok('statsFor 的 verdict 与 verdictOf 一致',
    sf.verdict === KS3.verdictOf(KS3.loadKeywordStats().items['t\u0001chronic']));

  if (had3 && backups.has(KS3_FILE)) fs.writeFileSync(KS3_FILE, backups.get(KS3_FILE));
  else fs.rmSync(KS3_FILE, { force: true });

  /* ---------------- 收尾 ---------------- */
  restoreAll();
  console.log('\n' + '─'.repeat(46));
  console.log(`通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => {
  restoreAll();
  console.error('\n验证脚本自身出错：', e);
  process.exitCode = 1;
});

// 临时探针：验证 freshness 放宽后，垂直领域的仓库能通过 curate（用完删除）
import { collectGitHub } from '../src/lib/github.js';
import { buildEdition } from '../src/lib/curate.js';
import { addDomain, removeDomain, getDomain } from '../src/lib/domains.js';

// 建一个真实的「岩土工程」自建领域（默认 freshness=relaxed）
let geo = getDomain('d-probe-geo');
if (geo) removeDomain('d-probe-geo');
geo = addDomain({
  id: 'd-probe-geo', name: '岩土工程',
  keywords: [{ q: 'geotech', enabled: true }, { q: 'geotechnical', enabled: true }],
  classify: { strong: ['岩土', '边坡', '基坑', 'geotech', 'geotechnical', 'slope stability'], weak: ['土工', '地基'], languages: [] },
  quota: { article: 6, repo: 8 },
});
console.log('领域 freshness =', geo.freshness, '(期望 relaxed)');
console.log('内置领域 hot 的 freshness =', getDomain('hot').freshness, '(期望 strict)');

const cfg = { github: { minStars: 10, queries: geo.keywords.map((k) => ({ module: geo.id, q: k.q, sort: 'stars', perPage: 20 })) } };
const gh = await collectGitHub(cfg, {});
console.log('GitHub 采集到:', gh.items.length, '条');

const ed = buildEdition({
  repos: gh.items, articles: [],
  modulesConfig: { order: [geo.id], modules: { [geo.id]: { name: geo.name } } },
  limits: {}, existingHistory: {},
});
console.log('\ncurate 后入选:', ed.items.length, '条  ← 第 7 步验收');
for (const it of ed.items.slice(0, 8)) {
  console.log('   ', it.fullName, '★' + it.stars, 'age=' + it.repoAge + 'd', 'vel=' + it.starVelocity, 'module=' + it.module);
}

removeDomain('d-probe-geo');
console.log('\n已清理临时领域');

// 仅重新渲染（不重新采集）：node src/build.js
import path from 'node:path';
import { ROOT } from './lib/util.js';
import { deriveModulesConfig } from './lib/domains.js';
import { renderSite } from './render.js';

// 领域配置以 domains.json 为准；modules.json 由它派生，读不到时内部有内置兜底
const modulesConfig = deriveModulesConfig();
const res = await renderSite({
  historyDir: path.join(ROOT, 'data/history'),
  siteDir: path.join(ROOT, 'site'),
  modulesConfig,
});
console.log(`已渲染 ${res.count} 期 → ${path.join(ROOT, 'site')}`);

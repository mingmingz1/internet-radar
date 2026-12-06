// 仅重新渲染（不重新采集）：node src/build.js
import path from 'node:path';
import { ROOT, readJSON } from './lib/util.js';
import { renderSite } from './render.js';

const modulesConfig = readJSON(path.join(ROOT, 'config/modules.json'));
const res = await renderSite({
  historyDir: path.join(ROOT, 'data/history'),
  siteDir: path.join(ROOT, 'site'),
  modulesConfig,
});
console.log(`已渲染 ${res.count} 期 → ${path.join(ROOT, 'site')}`);

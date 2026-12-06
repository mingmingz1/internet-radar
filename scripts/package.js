// 打包成可分发的 zip：node scripts/package.js
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist-package');
const NAME = 'internet-radar';

const SKIP = new Set(['node_modules', '.git', 'dist-package', '.backup', '.tmp']);
const SKIP_DATA = new Set(['translate-cache.json', 'installed.json', 'logs']);
// install.json 含打包者的本机路径，不能带给别人；缺省会自动生成
// install.json / mcp.json 都含打包者本机路径，不能带给别人；由脚本自动生成
// ai.json 里有用户的 API Key，绝对不能打进分发包；keywords.json 属于个人偏好，也不带
const SKIP_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'install.json', 'mcp.json', 'ai.json', 'keywords.json']);

async function copyDir(src, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  const entries = await fs.promises.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    if (SKIP_FILES.has(e.name)) continue;
    // mcp-*.json 是我们生成的本机配置，含绝对路径，不能带给别人
    if (/^mcp-.*\.json$/i.test(e.name)) continue;
    // 排除备份与临时文件，但保留 _launcher.ps1（bat 靠它启动）
    if (e.name.endsWith('.bak')) continue;
    if (e.name.startsWith('_') && e.name !== '_launcher.ps1') continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) {
      // data/ 只带历史数据，不带缓存和安装记录
      if (e.name === 'data') {
        await fs.promises.mkdir(d, { recursive: true });
        const hist = path.join(s, 'history');
        if (fs.existsSync(hist)) await copyDir(hist, path.join(d, 'history'));
        continue;
      }
      await copyDir(s, d);
    } else {
      await fs.promises.copyFile(s, d);
    }
  }
}

async function main() {
  await fs.promises.rm(OUT, { recursive: true, force: true });
  const stage = path.join(OUT, NAME);
  await copyDir(ROOT, stage);
  // 保证 dist 存在（用户首次启动会重建，但带上更快）
  const dist = path.join(stage, 'web', 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.log('警告：web/dist 不存在，用户首次启动需要构建');
  }
  await fs.promises.mkdir(path.join(stage, 'data'), { recursive: true });
  console.log('已暂存到 ' + stage);
  const zip = path.join(OUT, NAME + '.zip');
  try {
    await execFileP('tar', ['-a', '-c', '-f', zip, '-C', OUT, NAME], { timeout: 180000 });
    console.log('已打包：' + zip);
  } catch (e) {
    console.log('压缩失败（可手动压缩 ' + stage + '）：' + e.message);
  }
}

main().catch(function (e) { console.error(e); process.exit(1); });

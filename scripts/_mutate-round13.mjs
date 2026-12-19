#!/usr/bin/env node
/**
 * Round 13 变异测试（契约 6.2）
 * 验证「功能性动效」的断言有判别力——尤其是防装饰动效回潮。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 顶栏 scrolled class 不绑定（滚动反馈消失）',
    file: 'web/src/App.vue',
    find: /:class="\{ scrolled: hasScrolled \}"/,
    replace: '',
  },
  {
    name: 'M2 滚动监听换成非 passive（滚动卡顿）',
    file: 'web/src/App.vue',
    find: /@scroll\.passive="onMainScroll"/,
    replace: '@scroll="onMainScroll"',
  },
  {
    name: 'M3 阈值判断删掉（每次滚动都切 class，顶栏抖动）',
    file: 'web/src/App.vue',
    find: /  if \(next !== hasScrolled\.value\) hasScrolled\.value = next;/,
    replace: '  hasScrolled.value = next;',
  },
  {
    name: 'M4 进度线删掉（采集时只剩按钮文字）',
    file: 'web/src/App.vue',
    find: /<div v-if="collecting" class="collect-progress" role="progressbar" aria-label="正在采集">[\s\S]{0,200}?<\/div>/,
    replace: '',
  },
  {
    name: 'M5 进度条动画改成改 width（触发重排）',
    file: 'web/src/style.css',
    find: /0%   \{ transform: translateX\(-100%\) scaleX\(\.4\); \}\n  50%  \{ transform: translateX\(180%\) scaleX\(1\); \}\n  100% \{ transform: translateX\(420%\) scaleX\(\.4\); \}/,
    replace: '0%   { width: 10%; }\n  50%  { width: 60%; }\n  100% { width: 10%; }',
  },
  {
    name: 'M6 进度线挡住点击（pointer-events 删掉）',
    file: 'web/src/style.css',
    find: /\.collect-progress \{[\s\S]{0,250}pointer-events: none;/,
    replace: '.collect-progress {\n  position: absolute; left: 0; right: 0; bottom: -1px;\n  height: 2px; overflow: hidden;',
  },
  {
    name: 'M7 加一个装饰性 marquee 无限动画（跑马灯回潮）',
    file: 'web/src/style.css',
    find: /@keyframes collect-slide \{/,
    replace: '@keyframes marquee { from { transform: translateX(0); } to { transform: translateX(-100%); } }\n@keyframes collect-slide {',
  },
  {
    name: 'M8 给卡片 hover 加缩放抬升（扫读时整片抖）',
    file: 'web/src/style.css',
    find: /\.card\.is-read \{/,
    replace: '.card:hover { transform: translateY(-3px); }\n.card.is-read {',
  },
  {
    name: 'M9 滚动态改成 transform（顶栏位移）',
    file: 'web/src/style.css',
    find: /\.topbar\.scrolled \{[\s\S]{0,200}?\}/,
    replace: '.topbar.scrolled { transform: translateY(1px); }',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round13.mjs'], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/通过 (\d+) 项，失败 (\d+) 项/);
  return m ? { pass: Number(m[1]), fail: Number(m[2]) } : { pass: -1, fail: -1 };
}

let caught = 0, survived = 0, skipped = 0;

for (const mut of MUTATIONS) {
  const abs = path.join(ROOT, mut.file);
  const original = fs.readFileSync(abs, 'utf8');
  if (!mut.find.test(original)) {
    console.log('⚠ 锚点没匹配上，跳过：' + mut.name);
    skipped++;
    continue;
  }
  const mutated = original.replace(mut.find, mut.replace);
  if (mutated === original) {
    console.log('⚠ 变异未改变内容，跳过：' + mut.name);
    skipped++;
    continue;
  }
  fs.writeFileSync(abs, mutated, 'utf8');
  if (fs.readFileSync(abs, 'utf8') === original) {
    console.log('⚠ 落盘校验失败，跳过：' + mut.name);
    fs.writeFileSync(abs, original, 'utf8');
    skipped++;
    continue;
  }
  const res = runTests();
  fs.writeFileSync(abs, original, 'utf8');
  if (fs.readFileSync(abs, 'utf8') !== original) {
    console.log('✗ 还原失败！请手动检查 ' + mut.file);
    process.exitCode = 1;
    break;
  }
  if (res.fail > 0) {
    caught++;
    console.log('✓ 被抓  ' + mut.name + '  → 失败 ' + res.fail + ' 项');
  } else if (res.pass < 0) {
    console.log('⚠ 测试没跑出结果，跳过：' + mut.name);
    skipped++;
  } else {
    survived++;
    console.log('✗ 存活  ' + mut.name + '  → 测试全绿（断言没有判别力）');
  }
}

console.log('\n' + '─'.repeat(60));
console.log('变异测试：被抓 ' + caught + ' 组，存活 ' + survived + ' 组，跳过 ' + skipped + ' 组');
if (survived > 0) process.exitCode = 1;

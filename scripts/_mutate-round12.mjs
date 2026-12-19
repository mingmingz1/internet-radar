#!/usr/bin/env node
/**
 * Round 12 变异测试（契约 6.2）
 * 每组变异先断言真的落盘，再跑 verify-round12，确认被抓。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 新鲜度阈值改成 30 天（落后 4 天也不提醒）',
    file: 'web/src/components/StatsBar.vue',
    find: /  if \(days <= 1\) return \{ text: '数据截至 ' \+ text, stale: false, days: days \};/,
    replace: "  if (days <= 30) return { text: '数据截至 ' + text, stale: false, days: days };",
  },
  {
    name: 'M2 不显示「已落后 N 天」（只显示日期，用户看不出新鲜度）',
    file: 'web/src/components/StatsBar.vue',
    find: /  return \{ text: '数据截至 ' \+ text \+ ' · 已落后 ' \+ days \+ ' 天', stale: true, days: days \};/,
    replace: "  return { text: '数据截至 ' + text, stale: true, days: days };",
  },
  {
    name: 'M3 模板里删掉新鲜度徽章',
    file: 'web/src/components/StatsBar.vue',
    find: /<span v-if="freshness\.text" class="sb-fresh" :class="\{ stale: freshness\.stale \}"[\s\S]{0,120}?<\/span>/,
    replace: '<!-- 徽章被删 -->',
  },
  {
    name: 'M4 色阶退回原方案（ΔE 11.2，投影糊成一片）',
    file: 'web/src/components/StatsBar.vue',
    find: /const palette = \['#0f5a63', '#2b808a', '#5aa6ab', '#94c8c9', '#cfe4e4'\];/,
    replace: "const palette = ['#176b75', '#3d8892', '#6ba6ad', '#99c4c8', '#c2dbdd'];",
  },
  {
    name: 'M5 色阶换成分散色相（破坏「越深越多」的排名语义）',
    file: 'web/src/components/StatsBar.vue',
    find: /const palette = \['#0f5a63', '#2b808a', '#5aa6ab', '#94c8c9', '#cfe4e4'\];/,
    replace: "const palette = ['#4d8dff', '#8b5cf6', '#2ee59d', '#ffb347', '#e8590c'];",
  },
  {
    name: 'M6 stale 状态改用红色吓人（不是提醒该采集了）',
    file: 'web/src/style.css',
    find: /\.sb-fresh\.stale \{[\s\S]{0,200}var\(--amber-ink\)/,
    replace: '.sb-fresh.stale { color: var(--err); background: var(--hot-soft); font-weight: 550; }',
  },
  {
    name: 'M7 最浅一档去掉描边（白底上消失）',
    file: 'web/src/style.css',
    find: /\.sb-src i \{ width: 6px; height: 6px; border-radius: 2px; display: inline-block; flex-shrink: 0; box-shadow: inset 0 0 0 \.5px rgba\(15,90,99,\.18\); \}/,
    replace: '.sb-src i { width: 6px; height: 6px; border-radius: 2px; display: inline-block; flex-shrink: 0; }',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round12.mjs'], {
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

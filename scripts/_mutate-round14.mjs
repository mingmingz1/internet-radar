#!/usr/bin/env node
/** Round 14 变异测试（契约 6.2） */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 热度列又显示「—」破折号',
    file: 'web/src/components/RadarView.vue',
    find: /<span class="row-heat" :class="\{ empty: !rowHeat\(it\) \}">\{\{ rowHeat\(it\) \}\}<\/span>/,
    replace: '<span class="row-heat" :class="{ empty: !rowHeat(it) }">{{ rowHeat(it) || \'—\' }}</span>',
  },
  {
    name: 'M2 整期无热度时不再收起整列',
    file: 'web/src/components/RadarView.vue',
    find: /, 'no-heat': !hasAnyHeat/,
    replace: '',
  },
  {
    name: 'M3 卡片摘要退回 summaryOf（不剥离样板前缀）',
    file: 'web/src/components/RadarView.vue',
    find: /<p v-if="cleanSummary\(it\)" v-html="highlight\(cleanSummary\(it\)\)"><\/p>/,
    replace: '<p v-if="summaryOf(it)" v-html="highlight(summaryOf(it))"></p>',
  },
  {
    name: 'M4 cleanSummary 不再过滤假摘要（原文未提供摘要又出现）',
    file: 'web/src/components/RadarView.vue',
    find: /  return stripped\.length < 4 \? '' : s;/,
    replace: '  return s;',
  },
  {
    name: 'M5 删掉 NASA 源',
    file: 'src/lib/media.js',
    find: /  if \(want\.indexOf\('nasa'\) !== -1\)[^\n]*\n/,
    replace: '',
  },
  {
    name: 'M6 删掉 Europeana 源',
    file: 'src/lib/media.js',
    find: /  if \(want\.indexOf\('europeana'\) !== -1\)[^\n]*\n/,
    replace: '',
  },
  {
    name: 'M7 前端不再传 sources（来源筛选失效）',
    file: 'web/src/components/MediaView.vue',
    find: /,\n      sources: pickedSources\.value\.length \? pickedSources\.value : undefined/,
    replace: '',
  },
  {
    name: 'M8 后端不再读 sources 参数',
    file: 'src/server.js',
    find: /          const srcParam = url\.searchParams\.get\('sources'\);/,
    replace: "          const srcParam = '';",
  },
  {
    name: 'M9 收藏回弹动画删掉',
    file: 'web/src/style.css',
    find: /\.fav-btn\.on \{ animation: fav-pop \.22s var\(--ease-out\); \}/,
    replace: '',
  },
  {
    name: 'M10 保留「—」占位符但模板没加 no-heat（假绿检查）',
    file: 'web/src/components/RadarView.vue',
    find: /:class="\{ 'rows-pinned': previewPinned, 'no-heat': !hasAnyHeat \}"/,
    replace: ":class=\"{ 'rows-pinned': previewPinned }\"",
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round14.mjs'], {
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
  if (!mut.find.test(original)) { console.log('⚠ 锚点没匹配上，跳过：' + mut.name); skipped++; continue; }
  const mutated = original.replace(mut.find, mut.replace);
  if (mutated === original) { console.log('⚠ 变异未改变内容，跳过：' + mut.name); skipped++; continue; }
  fs.writeFileSync(abs, mutated, 'utf8');
  if (fs.readFileSync(abs, 'utf8') === original) { fs.writeFileSync(abs, original, 'utf8'); skipped++; continue; }
  const res = runTests();
  fs.writeFileSync(abs, original, 'utf8');
  if (fs.readFileSync(abs, 'utf8') !== original) { console.log('✗ 还原失败：' + mut.file); process.exitCode = 1; break; }
  if (res.fail > 0) { caught++; console.log('✓ 被抓  ' + mut.name + ' → 失败 ' + res.fail + ' 项'); }
  else if (res.pass < 0) { console.log('⚠ 没跑出结果：' + mut.name); skipped++; }
  else { survived++; console.log('✗ 存活  ' + mut.name + ' → 断言没有判别力'); }
}
console.log('\n' + '─'.repeat(60));
console.log('变异测试：被抓 ' + caught + ' 组，存活 ' + survived + ' 组，跳过 ' + skipped + ' 组');
if (survived > 0) process.exitCode = 1;

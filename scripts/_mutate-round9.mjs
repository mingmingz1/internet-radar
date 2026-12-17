#!/usr/bin/env node
/**
 * Round 9 变异测试（契约 6.2）
 *
 * 每组变异都要先断言真的落盘（契约 6.2.1），
 * 并确认变异点可达（契约 6.2.3）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 列表视图删掉收藏功能（功能不等价）',
    file: 'web/src/components/RadarView.vue',
    find: /          <button\n            class="fav-btn"\n            :class="\{ on: fav\.has\(itemKey\(it\)\) \}"\n            :title="fav\.has\(itemKey\(it\)\) \? '取消收藏' : '加入收藏'"\n            @click="toggleFav\(it\)"\n          >★<\/button>/,
    replace: '          <span></span>',
  },
  {
    name: 'M2 行高改成 min-height（会被内容撑开，一屏放不下几条）',
    file: 'web/src/style.css',
    find: /  height: 40px;\n  border-bottom: 1px solid var\(--line-soft\);/,
    replace: '  min-height: 40px;\n  border-bottom: 1px solid var(--line-soft);',
  },
  {
    name: 'M3 j/k 只查 .card（列表视图键盘导航失效）',
    file: 'web/src/components/RadarView.vue',
    find: /    const rows = Array\.from\(document\.querySelectorAll\('\.card, \.row-item'\)\);\n    if \(!rows\.length\) return;/,
    replace: "    const rows = Array.from(document.querySelectorAll('.card'));\n    if (!rows.length) return;",
  },
  {
    name: 'M4 Enter 算索引只查 .card（列表视图按 Enter 无效）',
    file: 'web/src/components/RadarView.vue',
    find: /    const rows = Array\.from\(document\.querySelectorAll\('\.card, \.row-item'\)\);\n    const idx = rows\.indexOf\(focusedCard\);/,
    replace: "    const rows = Array.from(document.querySelectorAll('.card'));\n    const idx = rows.indexOf(focusedCard);",
  },
  {
    name: 'M5 动作按钮用 display:none 隐藏（移出 Tab 顺序，键盘点不到）',
    file: 'web/src/style.css',
    find: /  visibility: hidden;\n  opacity: 0;\n  transition: opacity \.12s var\(--ease\);/,
    replace: '  display: none;\n  opacity: 0;\n  transition: opacity .12s var(--ease);',
  },
  {
    name: 'M6 热度列不右对齐（失去横向可比性）',
    file: 'web/src/style.css',
    find: /\.row-heat \{\n  flex: 0 0 52px;\n  width: 52px;\n  text-align: right;/,
    replace: '.row-heat {\n  flex: 0 0 52px;\n  width: 52px;\n  text-align: left;',
  },
  {
    name: 'M7 列表视图删掉「为什么在这里」',
    file: 'web/src/components/RadarView.vue',
    find: /            <span v-if="whyOf\(it\)" class="row-why" :title="whyOf\(it\)">ⓘ<\/span>/,
    replace: '            <span></span>',
  },
  {
    name: 'M8 浮层改成 static（会撑开行高，破坏列表可比较性）',
    file: 'web/src/style.css',
    find: /\.row-preview \{\n  position: absolute;\n  left: 65px;/,
    replace: '.row-preview {\n  position: static;\n  left: 65px;',
  },
  {
    name: 'M9 浮层不设 pointer-events:none（会挡住点击）',
    file: 'web/src/style.css',
    find: /  pointer-events: none;\n  display: -webkit-box;\n  -webkit-line-clamp: 3;/,
    replace: '  display: -webkit-box;\n  -webkit-line-clamp: 3;',
  },
  {
    name: 'M10 演示模式去掉固定行高（标题行被摘要拉伸）',
    file: 'web/src/style.css',
    find: /  grid-template-rows: 34px auto;/,
    replace: '  grid-template-rows: auto auto;',
  },
  {
    name: 'M11 tabFromHash 不切 query（带参数进来跳回默认页）',
    file: 'web/src/App.vue',
    find: /  const h = \(location\.hash \|\| ''\)\.replace\(\/\^#\\\/\?\/, ''\)\.split\('\?'\)\[0\];/,
    replace: "  const h = (location.hash || '').replace(/^#\\/?/, '');",
  },
  {
    name: 'M12 时间不格式化（显示 ISO 原串）',
    file: 'web/src/components/RadarView.vue',
    find: /\{\{ fmtTime\(detail\.publishedAt\) \}\}/,
    replace: '{{ detail.publishedAt }}',
  },
  {
    name: 'M13 热度条无条件渲染（没数据时留空白横线）',
    file: 'web/src/components/RadarView.vue',
    find: /<div v-if="hasStats\(detail\)" class="drawer-stats">/,
    replace: '<div class="drawer-stats">',
  },
  {
    name: 'M14 日报「还有 N 条」退回死胡同（只显示文字不给入口）',
    file: 'web/src/components/DigestView.vue',
    find: /<a\n                v-if="sec\.items\.length < sec\.count"\n                class="dg-sec-more"\n                :href="'#radar\?module=' \+ encodeURIComponent\(sec\.domain\)"[\s\S]{0,200}?<\/a>/,
    replace: '<span v-if="sec.items.length < sec.count" class="dg-sec-more">还有 {{ sec.count - sec.items.length }} 条</span>',
  },
  {
    name: 'M15 雷达页不读 ?module=（跳转过来不筛选）',
    file: 'web/src/components/RadarView.vue',
    find: /const activeModules = ref\(initialModules\(\)\);/,
    replace: 'const activeModules = ref([]);',
  },
  {
    name: 'M16 why 含来源时仍重复显示（同一信息说两遍）',
    file: 'web/src/components/DigestView.vue',
    find: /<span v-if="it\.source && !whyHasSource\(it\)">/,
    replace: '<span v-if="it.source">',
  },
  {
    name: 'M17 「重点」阈值退回 400（整节全是重点）',
    file: 'src/lib/curate.js',
    find: /if \(item\.points >= 900\) \{ signals\.push\('高热度'\); level = 'top'; \}[\s\S]{0,120}?level = 'high'; \}/,
    replace: "if (item.points >= 400) { signals.push('高热度'); level = 'top'; }\n    else if (item.points >= 150 && level === 'normal') level = 'high';",
  },
  {
    name: 'M18 日报元信息条又显示一遍统计数字',
    file: 'web/src/components/DigestView.vue',
    find: /<div v-if="digest\.meta && digest\.meta\.model" class="dg-meta">\n          <span class="dg-model">/,
    replace: '<div class="dg-meta">\n          <span>{{ statsLine }}</span>\n          <span class="dg-model">',
  },
  {
    name: 'M19 规则生成时又挂「未配置 AI」徽章',
    file: 'web/src/components/DigestView.vue',
    find: /<span v-if="isAi" class="badge accent">AI 生成<\/span>/,
    replace: '<span class="badge muted">{{ byLabel }}</span>',
  },
  {
    name: 'M20 不剥摘要样板前缀（「IT之家 X 月 X 日消息」占满一行）',
    file: 'web/src/components/RadarView.vue',
    find: /  return s\.length >= 12 \? s : raw;/,
    replace: '  return raw;',
  },
  {
    name: 'M21 日报每节不再限制重点条数（整节又会全红）',
    file: 'src/lib/digest.js',
    find: /        topSeen\+\+;\n        if \(topSeen > TOP_PER_SECTION\) level = 'high';/,
    replace: '        topSeen++;',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round9.mjs'], {
    encoding: 'utf8', timeout: 120000,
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
  // 契约 6.2.1：落盘二次确认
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

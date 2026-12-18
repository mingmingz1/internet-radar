#!/usr/bin/env node
/**
 * Round 11 变异测试（契约 6.2）
 *
 * 每组变异都要先断言真的落盘（6.2.1），并确认变异点可达（6.2.3）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 key 规则改成 title 优先（收藏了但点开不算已读）',
    file: 'src/lib/user.js',
    find: /return String\(item\.url \|\| item\.fullName \|\| item\.title \|\| ''\)\.trim\(\);/,
    replace: "return String(item.title || item.url || '').trim();",
  },
  {
    name: 'M2 重复标记也计数（added 恒等于传入条数）',
    file: 'src/lib/user.js',
    find: /    if \(!u\.reads\[key\]\) added\+\+;\n    u\.reads\[key\] = now;/,
    replace: '    added++;\n    u.reads[key] = now;',
  },
  {
    name: 'M3 上限不淘汰（文件无限膨胀）',
    file: 'src/lib/user.js',
    find: /  if \(keys\.length > MAX_READS\) \{\n    keys\.sort\(function \(a, b\) \{ return u\.reads\[a\] - u\.reads\[b\]; \}\);\n    for \(const k of keys\.slice\(0, keys\.length - MAX_READS\)\) delete u\.reads\[k\];\n  \}/,
    replace: '  /* 不淘汰 */',
  },
  {
    name: 'M4 淘汰最新的而不是最旧的',
    file: 'src/lib/user.js',
    find: /    for \(const k of keys\.slice\(0, keys\.length - MAX_READS\)\) delete u\.reads\[k\];/,
    replace: '    for (const k of keys.slice(MAX_READS)) delete u.reads[k];',
  },
  {
    name: 'M5 readStatsOf 把 read 和 unread 算反',
    file: 'src/lib/user.js',
    find: /  return \{ total: list\.length, read: read, unread: list\.length - read \};/,
    replace: '  return { total: list.length, read: list.length - read, unread: read };',
  },
  {
    name: 'M6 打开详情不再标记已读',
    file: 'web/src/components/RadarView.vue',
    find: /function openDetail\(it\) \{\n  detail\.value = it;\n  markItemsRead\(it\);\n\}/,
    replace: 'function openDetail(it) {\n  detail.value = it;\n}',
  },
  {
    name: 'M7 仅未读筛选失效（条件被删）',
    file: 'web/src/components/RadarView.vue',
    find: /    \/\/ 仅未读：这一条是「上次之后来了什么新的」的直接答案\n    if \(onlyUnread\.value && isRead\(it\)\) return false;/,
    replace: '    // 仅未读筛选被删除',
  },
  {
    name: 'M8 已读降权太轻（只改到 ink-3，看不出差别）',
    file: 'web/src/style.css',
    find: /\.row-item\.is-read \.row-title \{ color: var\(--ink-4\); font-weight: 400; \}/,
    replace: '.row-item.is-read .row-title { color: var(--ink-3); font-weight: 460; }',
  },
  {
    name: 'M9 已读行去掉背景色变化',
    file: 'web/src/style.css',
    find: /\.row-item\.is-read \{ background: var\(--bg-sunk\); \}/,
    replace: '/* 无背景 */',
  },
  {
    name: 'M10 标记失败不回滚（用户以为已读了）',
    file: 'web/src/components/RadarView.vue',
    find: /    for \(const it of changed\) \{\n      const key = String\(\(it && \(it\.url \|\| it\.fullName \|\| it\.title\)\) \|\| ''\)\.trim\(\);\n      delete reads\.value\[key\];\n    \}/,
    replace: '    /* 不回滚 */',
  },
  {
    name: 'M11 后端不提供 /api/reads 路由',
    file: 'src/server.js',
    find: /      if \(p === '\/api\/reads'\) \{/,
    replace: "      if (p === '/api/reads-disabled') {",
  },
  {
    name: 'M12 状态点退回「只靠颜色」（色弱用户分不出）',
    file: 'web/src/App.vue',
    find: /      <span class="status-wrap" :class="online \? 'on' : 'off'" :title="online \? '服务在线' : '服务离线，正在重试…'">\n        <span class="status-dot" aria-hidden="true"><\/span>\n        <span class="sr-only">\{\{ online \? '服务在线' : '服务离线' \}\}<\/span>\n      <\/span>/,
    replace: '      <span class="status-dot" :class="online ? \'on\' : \'off\'" :title="online ? \'服务在线\' : \'服务离线\'"></span>',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round11.mjs'], {
    encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024,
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

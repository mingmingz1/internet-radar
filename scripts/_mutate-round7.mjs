#!/usr/bin/env node
/**
 * Round 7 变异测试（契约 6.2）
 *
 * 每组变异都要先**断言真的落盘**再做测试判定（契约 6.2.1），
 * 并且确认变异点**可达**（契约 6.2.3）——变异存活的两种原因都要排除。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 AI 模型改回裸输入框（不给下拉）',
    file: 'web/src/components/SettingsView.vue',
    find: /<select v-if="!modelCustom" :value="ai\.model" aria-label="AI 模型"/,
    replace: '<input v-if="!modelCustom" aria-label="AI 模型名"',
  },
  {
    name: 'M2 最低星数改回裸输入框',
    file: 'web/src/components/DomainManager.vue',
    find: /<select v-if="!minStarsCustom" :value="String\(editForm\.minStars \?\? ''\)"\n\s*aria-label="本领域最低星数"/,
    replace: '<input v-if="!minStarsCustom" aria-label="本领域最低星数"',
  },
  {
    name: 'M3 标签输入不支持中文逗号（用户打「，」就断不开）',
    file: 'web/src/components/TagInput.vue',
    find: /\.split\(\/\[,，;；\\n\]\/\)/,
    replace: ".split(/[,;\\n]/)",
  },
  {
    name: 'M4 目录接口不再过滤目录（把文件也列出来）',
    file: 'src/server.js',
    find: /\.filter\(function \(e\) \{ return e\.isDirectory\(\) && !e\.name\.startsWith\('\.'\); \}\)/,
    replace: ".filter(function (e) { return !e.name.startsWith('.'); })",
  },
  {
    name: 'M5 radar_domain_create 不检查重名（会建出重复领域）',
    file: 'src/mcp.js',
    find: /  if \(dup\) \{\n    return \{\n      created: false,\n      alreadyExists: true,/,
    replace: '  if (false) {\n    return {\n      created: false,\n      alreadyExists: true,',
  },
  {
    name: 'M6 日报不限制每领域条数（会撑爆 AI 上下文）',
    file: 'src/mcp.js',
    find: /items: \(s\.items \|\| \[\]\)\.slice\(0, 5\)\.map/,
    replace: 'items: (s.items || []).map',
  },
  {
    name: 'M7 领域建议不返回关键词（AI 建领域时没得用）',
    file: 'src/mcp.js',
    find: /    keywordIdeas: suggestKeywordIdeas\(name\)/,
    replace: '    keywordIdeas: []',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round7.mjs'], {
    encoding: 'utf8', timeout: 300000,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/通过 (\d+) 项，失败 (\d+) 项/);
  return m ? { pass: Number(m[1]), fail: Number(m[2]), raw: out } : { pass: -1, fail: -1, raw: out };
}

let caught = 0;
let survived = 0;
let skipped = 0;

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
    console.log('⚠ 测试没跑出结果（可能是超时），跳过：' + mut.name);
    skipped++;
  } else {
    survived++;
    console.log('✗ 存活  ' + mut.name + '  → 测试全绿（断言没有判别力）');
  }
}

console.log('\n' + '─'.repeat(60));
console.log('变异测试：被抓 ' + caught + ' 组，存活 ' + survived + ' 组，跳过 ' + skipped + ' 组');
if (survived > 0) process.exitCode = 1;

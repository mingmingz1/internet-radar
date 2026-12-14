#!/usr/bin/env node
/**
 * Round 6 变异测试（契约 6.2）
 *
 * 用法：node scripts/_mutate-round6.mjs
 *
 * 每组变异都要先**断言真的落盘**再做测试判定（契约 6.2.1：
 * src/server.js 是 CRLF，用 \n 拼锚点会静默失效，看起来像「断言抓不到」）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 不剥套话（「12 月 13 日消息，」留在 why 开头）',
    file: 'src/lib/digest.js',
    find: /  s = stripBoilerplate\(s\);\n/,
    replace: '  // 变异：不剥套话\n',
  },
  {
    name: 'M2 截断硬切（不在句读边界断）',
    file: 'src/lib/digest.js',
    find: /if \(punct >= Math\.floor\(limit \* 0\.5\)\) \{/,
    replace: 'if (false) {',
  },
  {
    name: 'M3 无摘要时退回「来自 X。」（空泛句）',
    file: 'src/lib/digest.js',
    // 变异点：把「用标题兜底」改成「直接报来源」，等价于回到 Round 5 的空泛行为
    find: /        bits\.push\('「' \+ firstSentence\(title, 40\) \+ '」' \+ \(src \? '（' \+ src \+ '）' : ''\)\);/,
    replace: "        bits.push('来自 ' + src); // 变异：不采用标题",
  },
  {
    name: 'M6 摘要是转义 URL 时仍当可用（输出半截模板串）',
    file: 'src/lib/digest.js',
    find: /      && !descLooksTemplate\n      && descAfterStrip\.replace\(\/\[。，、；：\\s\]\/g, ''\)\.length >= 8;/,
    replace: '      ; // 变异：不检查剥完后的内容',
  },
  {
    name: 'M4 窗口判定永远为 true（近期条数=总数）',
    file: 'src/lib/feeds.js',
    find: /export function isWithinFeedWindow\(item, now\) \{/,
    replace: 'export function isWithinFeedWindow(item, now) {\n  return true; // 变异',
  },
  {
    name: 'M5 recentCount 不写回配置',
    file: 'src/lib/domain-feeds.js',
    find: /recentCount: r\.recentCount, lastCheck: today/,
    replace: 'lastCheck: today',
  },
];

function runTests() {
  const r = spawnSync(process.execPath, ['scripts/verify-round6.mjs'], {
    encoding: 'utf8',
    timeout: 180000,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/通过 (\d+) 项，失败 (\d+) 项/);
  return m ? { pass: Number(m[1]), fail: Number(m[2]), raw: out } : { pass: -1, fail: -1, raw: out };
}

let caught = 0;
let survived = 0;

for (const mut of MUTATIONS) {
  const abs = path.join(ROOT, mut.file);
  const original = fs.readFileSync(abs, 'utf8');

  if (!mut.find.test(original)) {
    console.log('⚠ 锚点没匹配上，跳过：' + mut.name);
    continue;
  }

  const mutated = original.replace(mut.find, mut.replace);

  // 契约 6.2.1：先断言变异真的落盘，否则测试全绿只能说明「变异没打上去」
  if (mutated === original) {
    console.log('⚠ 变异未生效（replace 没改变内容），跳过：' + mut.name);
    continue;
  }

  fs.writeFileSync(abs, mutated, 'utf8');

  // 二次确认：从磁盘读回来确实变了
  const onDisk = fs.readFileSync(abs, 'utf8');
  if (onDisk === original) {
    console.log('⚠ 落盘校验失败，跳过：' + mut.name);
    fs.writeFileSync(abs, original, 'utf8');
    continue;
  }

  const res = runTests();
  fs.writeFileSync(abs, original, 'utf8'); // 立刻还原

  // 还原校验
  if (fs.readFileSync(abs, 'utf8') !== original) {
    console.log('✗ 还原失败！请手动检查 ' + mut.file);
    process.exitCode = 1;
    break;
  }

  if (res.fail > 0) {
    caught++;
    console.log('✓ 被抓  ' + mut.name + '  → 失败 ' + res.fail + ' 项');
  } else {
    survived++;
    console.log('✗ 存活  ' + mut.name + '  → 测试全绿（断言没有判别力）');
  }
}

console.log('\n' + '─'.repeat(60));
console.log('变异测试：被抓 ' + caught + ' 组，存活 ' + survived + ' 组');
if (survived > 0) process.exitCode = 1;

#!/usr/bin/env node
/**
 * 跑全部回归套件，输出重定向到文件而不是管道截断。
 *
 * 为什么不用 `node x.mjs | Select-Object -Last 5`：
 * PowerShell 读够行数就关管道，node 收到 SIGINT 被杀，
 * 脚本末尾的清理不执行，临时配置会留在 config/ 里（已实测踩过）。
 *
 * 用法：node scripts/run-all-verify.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const SUITES = [
  { file: 'verify-domains.mjs', label: 'domains' },
  { file: 'verify-scenario.mjs', label: 'scenario' },
  { file: 'verify-round3.mjs', label: 'round3' },
  { file: 'verify-round4.mjs', label: 'round4' },
  { file: 'verify-round5.mjs', label: 'round5' },
  { file: 'verify-round6.mjs', label: 'round6' },
  { file: 'verify-round7.mjs', label: 'round7' },
];

const results = [];
for (const s of SUITES) {
  process.stdout.write('跑 ' + s.label + ' … ');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['scripts/' + s.file], {
    encoding: 'utf8', timeout: 1800000, maxBuffer: 64 * 1024 * 1024,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const secs = ((Date.now() - t0) / 1000).toFixed(0);

  // 解析「通过 N 项，失败 M 项」或「场景验收 N 步：全部通过」
  let pass = -1, fail = -1;
  const m1 = out.match(/通过\s*(\d+)\s*项，失败\s*(\d+)\s*项/);
  const m2 = out.match(/场景验收\s*(\d+)\s*步：全部通过/);
  if (m1) { pass = Number(m1[1]); fail = Number(m1[2]); }
  else if (m2) { pass = Number(m2[1]); fail = 0; }

  results.push({ label: s.label, pass, fail, secs, code: r.status, out });
  console.log(pass >= 0 ? pass + ' 项 / 失败 ' + fail + '  (' + secs + 's)' : '解析失败 (exit ' + r.status + ')');
}

console.log('\n' + '─'.repeat(58));
let totalPass = 0, totalFail = 0, broken = 0;
for (const r of results) {
  if (r.pass < 0) { broken++; console.log('  ' + r.label.padEnd(10) + ' ⚠ 没跑出结果'); continue; }
  totalPass += r.pass; totalFail += r.fail;
  console.log('  ' + r.label.padEnd(10) + String(r.pass).padStart(4) + ' 项   失败 ' + r.fail);
}
console.log('─'.repeat(58));
console.log('合计 ' + totalPass + ' 项，失败 ' + totalFail + (broken ? '，异常套件 ' + broken : ''));

// 有失败就把失败明细打出来
for (const r of results) {
  if (r.fail > 0) {
    console.log('\n【' + r.label + ' 的失败项】');
    for (const line of r.out.split('\n')) {
      if (/^\s*·\s/.test(line) || /✗/.test(line)) console.log('  ' + line.trim());
    }
  }
}

// 跑完确认配置干净
const cfg = JSON.parse(fs.readFileSync('config/domains.json', 'utf8'));
const mods = JSON.parse(fs.readFileSync('config/modules.json', 'utf8'));
const feeds = JSON.parse(fs.readFileSync('config/feeds.json', 'utf8'));
console.log('\n配置状态：领域 ' + (cfg.domains || []).length
  + ' / 模块 ' + (mods.order || []).length
  + ' / 源 ' + (feeds.feeds || feeds).length);
const dirty = (cfg.domains || []).filter(function (d) { return !d.builtin; });
if (dirty.length) console.log('⚠ 有非内置领域残留：' + dirty.map(function (d) { return d.id; }).join(', '));

process.exitCode = (totalFail > 0 || broken > 0 || dirty.length > 0) ? 1 : 0;

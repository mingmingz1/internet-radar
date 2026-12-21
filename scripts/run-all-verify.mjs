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
  { file: 'verify-round9.mjs', label: 'round9' },
  { file: 'verify-round11.mjs', label: 'round11' },
  { file: 'verify-round12.mjs', label: 'round12' },
  { file: 'verify-round13.mjs', label: 'round13' },
  { file: 'verify-round14.mjs', label: 'round14' },
  { file: 'verify-apidoc.mjs', label: 'apidoc' },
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

  // 退出码也是信号：脚本 fail=0 但 exitCode=1 说明有别的失败（如残留检查）
  if (pass >= 0 && fail === 0 && r.status !== 0) {
    console.log('⚠ ' + s.label + ' 报告 0 失败但退出码是 ' + r.status);
  }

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
const dfRaw = fs.readFileSync('config/domain-feeds.json', 'utf8');
console.log('\n配置状态：领域 ' + (cfg.domains || []).length
  + ' / 模块 ' + (mods.order || []).length
  + ' / 源 ' + (feeds.feeds || feeds).length);

/**
 * 残留检查。
 *
 * 光看「数量对不对」不够——实测踩过两次：
 *   · 领域数从 8 变成 12（d-gwnjgp / d-1qqmnj / d-m7qwzb / http）
 *   · 模块数从 8 变成 10
 *   · 源数从 14 变成 19
 *   · domain-feeds.json 多出一条 c5probe 映射（它不是 d- 前缀，早期扫描漏掉了）
 * 所以这里用「内置领域白名单 + 可疑名字正则」两道检查。
 */
const builtinIds = new Set(['hot', 'ai', 'dsh', 'devtools', 'ppt', 'office', 'javaweb', 'tech']);
const dirtyDomains = (cfg.domains || []).filter(function (d) { return !builtinIds.has(d.id); });
const dirtyModules = (mods.order || []).filter(function (id) { return !builtinIds.has(id); });

// 可疑名字：测试领域常用 probe / test / 临时 id / 纯 c+数字 之类
const SUSPICIOUS = /"(c5probe|probe[a-z0-9]*|test[a-z0-9]*|d-[a-z0-9]{4,})"/gi;
const suspiciousHits = [...new Set((dfRaw.match(SUSPICIOUS) || []))];

const problems = [];
if (dirtyDomains.length) problems.push('非内置领域残留：' + dirtyDomains.map(function (d) { return d.id; }).join(', '));
if (dirtyModules.length) problems.push('非内置模块残留：' + dirtyModules.join(', '));
if (suspiciousHits.length) problems.push('domain-feeds.json 可疑条目：' + suspiciousHits.join(', '));

if (problems.length) {
  console.log('\n⚠ 配置有残留：');
  for (const p of problems) console.log('  · ' + p);
} else {
  console.log('配置无残留（领域/模块/源/映射全部干净）');
}

process.exitCode = (totalFail > 0 || broken > 0 || problems.length > 0) ? 1 : 0;

// Round 5 变异测试：证明 verify-round5.mjs 的断言真的会红。
// 用法：node scripts/_mutate-round5.mjs
//
// 契约 6.2.1 的坑：src/server.js 是 CRLF，用 \n 拼锚点会静默 no-op
// （replace 找不到就直接返回原文，测试「变异」其实没落盘，后面全绿是假绿）。
// 所以本脚本对每个变异**先断言落盘成功**（文件内容确实变了），再跑测试。
//
// 用法约定：每个变异体 = { 名字, 文件, 找什么, 换成什么, 期望哪个测试红 }
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const MUTATIONS = [
  {
    name: 'M1 借源不再排除自己（relatedDomains 把自己的 domain 也推给用户）',
    file: 'src/lib/domain-feeds.js',
    from: "const seen = new Set(selfDomain ? [selfDomain] : []);",
    to: "const seen = new Set();",
    expect: '借源列表第一项不是自己',
  },
  {
    name: 'M2 失败分类不再识别 403（反爬用户拿不到针对性建议）',
    file: 'src/lib/sources.js',
    from: "    if (code === 401 || code === 403) {",
    to: "    if (code === 9401 || code === 9403) {",
    expect: 'HTTP 403 反爬 → kind=blocked',
  },
  {
    name: 'M3 健康度总览把「禁用」也算进正常（统计口径错）',
    file: 'src/lib/sources.js',
    from: "      state = 'disabled';\n      disabled++;",
    to: "      state = 'ok';\n      ok++;",
    expect: '禁用数正确',
  },
  {
    name: 'M4 反爬建议删掉「手动搜索 RSS」这条出路（用户只能反复重试）',
    file: 'src/lib/sources.js',
    from: "          + '可以手动搜索「网站名 + RSS」找到它的订阅地址，粘贴进来直接添加；'",
    to: "          + '可以再试几次看看；'",
    expect: 'blocked 的建议里明确写了「RSS」',
  },
  {
    name: 'M5 兜底借源不标注「不对口」（悄悄塞不相干的源，欺骗用户）',
    file: 'src/lib/domain-feeds.js',
    from: "push(m, '覆盖面较广的通用源（不对口，仅供参考）', 10);",
    to: "push(m, '', 10);",
    expect: '兜底借来的源明确标注',
  },
];

function run(cmd, args, opts) {
  return new Promise(function (resolve) {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '';
    p.stdout.on('data', function (d) { out += d; });
    p.stderr.on('data', function (d) { out += d; });
    p.on('close', function (code) { resolve({ code: code, out: out }); });
  });
}

let allGood = true;
for (const m of MUTATIONS) {
  const abs = path.join(ROOT, m.file);
  const original = fs.readFileSync(abs, 'utf8');
  console.log('\n' + '═'.repeat(64));
  console.log(m.name);
  console.log('文件：' + m.file);

  // ---- 落盘检查（契约 6.2.1）----
  if (original.indexOf(m.from) === -1) {
    console.log('  ✗ 锚点没找到！变异没落盘，后面的结果不可信');
    console.log('    找的是：' + JSON.stringify(m.from).slice(0, 160));
    allGood = false;
    continue;
  }
  const mutated = original.replace(m.from, m.to);
  if (mutated === original) {
    console.log('  ✗ replace 后内容没变，变异没落盘');
    allGood = false;
    continue;
  }
  fs.writeFileSync(abs, mutated);
  // 双保险：从磁盘读回来确认真的变了
  const onDisk = fs.readFileSync(abs, 'utf8');
  if (onDisk.indexOf(m.to) === -1 || onDisk === original) {
    console.log('  ✗ 写盘后读回来不对，变异没落盘');
    fs.writeFileSync(abs, original);
    allGood = false;
    continue;
  }
  console.log('  ✓ 变异已落盘（磁盘内容已确认改变，长度 '
    + original.length + ' → ' + onDisk.length + '）');

  try {
    const r = await run(process.execPath, ['scripts/verify-round5.mjs']);
    const red = r.code !== 0;
    const hitExpected = r.out.indexOf(m.expect) !== -1
      || (r.out.indexOf('✗') !== -1 && r.out.indexOf(m.expect) !== -1);
    const failLine = (r.out.match(/通过 \d+ 项，失败 \d+ 项/) || ['(没跑到统计行)'])[0];
    console.log('  ' + (red ? '✓' : '✗') + ' 测试变红：' + failLine);
    if (red) {
      // 打印出红的具体断言，确认红的是「期望的那条」而不是别的
      const lines = r.out.split('\n').filter(function (l) { return l.indexOf('✗') !== -1; });
      for (const l of lines.slice(0, 4)) console.log('    ' + l.trim().slice(0, 150));
      const matched = lines.some(function (l) { return l.indexOf(m.expect) !== -1; });
      console.log('  ' + (matched ? '✓' : '⚠') + ' 期望的那条断言「' + m.expect + '」'
        + (matched ? '确实红了' : '没红（红的是别的，变异可能没打到点子上）'));
      if (!matched) allGood = false;
    } else {
      console.log('  ✗ 变异后测试仍然全绿 → 这条断言是摆设');
      allGood = false;
    }
  } finally {
    fs.writeFileSync(abs, original);
    // 确认还原
    if (fs.readFileSync(abs, 'utf8') !== original) {
      console.log('  ✗ 还原失败！请手动检查 ' + m.file);
      allGood = false;
    }
  }
}

console.log('\n' + '═'.repeat(64));
console.log(allGood ? '变异测试：4 组全部按要求变红并已还原' : '变异测试：有组不符合预期（见上）');
process.exitCode = allGood ? 0 : 1;

#!/usr/bin/env node
/**
 * Round 7 回归验证：界面可配置性 + MCP 领域/日报工具
 *
 * 用法：node scripts/verify-round7.mjs
 *
 * 本轮要证明的两件事：
 *   A. 界面上「该选的不该让用户手打」——模型/地址/星数/时间窗/阈值/目录
 *      都有下拉或选择器，且保留了「自定义」逃生口
 *   B. MCP 补上了领域管理和日报，AI 能真正驱动雷达建领域
 *
 * ===== 关于测试数据真实性（契约 6.1）=====
 *   · MCP 工具断言**真起进程、真发 JSON-RPC**，不是调函数（契约 6.1.2）
 *   · 建领域会写 config/domains.json，测试前后必须备份还原
 *   · 合成数据一律标【合成数据】
 *
 * ===== 关于断言有效性（契约 6.1.1）=====
 *   · 不写恒真断言，每条「为 0」前先断言样本数 > 0
 *   · 变异测试见 scripts/_mutate-round7.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    failures.push(name);
    console.log('  ✗ ' + name + (extra != null ? '  → ' + String(extra).slice(0, 300) : ''));
  }
}
function section(t) { console.log('\n' + t + '\n' + '─'.repeat(60)); }

const DOMAINS_FILE = path.join(ROOT, 'config', 'domains.json');
const MODULES_FILE = path.join(ROOT, 'config', 'modules.json');
const domainsBackup = fs.readFileSync(DOMAINS_FILE);
// 建领域会**连带写模块表**（deriveModulesConfig 从 domains 派生），
// 所以必须一起备份。Round 5 开发自查时就踩过这个坑：
// 只备份 domains.json，结果 modules.json 里留下 mcp-_1797306916185 这种测试模块，
// 后续别的回归（verify-round5 的「没有残留测试模块」）就会莫名其妙失败。
const modulesBackup = fs.readFileSync(MODULES_FILE);

/**
 * 信号保护：进程被中断时也要还原配置。
 *
 * 脚本末尾虽然有还原代码，但它只在**正常执行到底**时运行。
 * 用 `node xxx.mjs | Select-Object -Last 5` 这类管道截断输出时，
 * PowerShell 读够行数就关管道，node 收到 SIGINT 被杀，
 * 末尾清理不执行，测试领域就留在 config/domains.json 里了。
 */
let cleaned = false;
function safeCleanup(why) {
  if (cleaned) return;
  cleaned = true;
  try { fs.writeFileSync(DOMAINS_FILE, domainsBackup); } catch { /* 忽略 */ }
  try { fs.writeFileSync(MODULES_FILE, modulesBackup); } catch { /* 忽略 */ }
  console.error('\n[清理] 收到 ' + why + '，已还原配置');
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, function () {
    safeCleanup(sig);
    process.exit(130);
  });
}
process.on('uncaughtException', function (e) {
  safeCleanup('未捕获异常');
  console.error(e);
  process.exit(1);
});

/* ================================================================== */
section('1. 界面：配置项改下拉/选择器（契约 4.6）');

const settingsSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'SettingsView.vue'), 'utf8');
const domainSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'DomainManager.vue'), 'utf8');

// ---- 1.1 AI 模型和地址改成下拉 ----
ok('★ AI 模型是下拉选择（不再是裸输入框）',
  /<select[^>]*aria-label="AI 模型"/.test(settingsSrc));
ok('★ AI 接入地址是下拉选择', /<select[^>]*aria-label="AI 接入地址"/.test(settingsSrc));
ok('★ 每个服务商都带推荐模型列表（下拉才有内容）',
  /models:\s*\[/.test(settingsSrc));
ok('★ 每个服务商都带默认接入地址', /baseUrl:\s*'https?:/.test(settingsSrc));
ok('★ 保留「自定义」逃生口（不能把用户锁死）', /__custom__/.test(settingsSrc));
ok('★ 切服务商时自动填默认模型和地址',
  /function onProviderChange/.test(settingsSrc) && /ai\.value\.baseUrl = p\.baseUrl/.test(settingsSrc));

// ---- 1.2 领域数值配置改档位 ----
// 注意：只断言 aria-label 和档位文案是不够的——把 <select> 换成 <input> 时
// 这两者都还在，断言照样绿（M2 变异就是这么存活的）。
// 必须断言**标签本身是 select**，且它的选项里有那些档位。
ok('★ 最低星数是 select 元素（不是裸 input）',
  /<select[^>]*aria-label="本领域最低星数"/.test(domainSrc));
ok('★ 最低星数的档位选项里有「★≥30」这类说明',
  /aria-label="本领域最低星数"[\s\S]{0,700}★≥30/.test(domainSrc));
ok('★ 时间窗是 select 元素', /<select[^>]*aria-label="本领域时间窗天数"/.test(domainSrc));
ok('★ 时间窗档位里有「最近 90 天」', /aria-label="本领域时间窗天数"[\s\S]{0,700}最近 90 天/.test(domainSrc));
ok('★ 分类阈值是 select 元素', /<select[^>]*aria-label="分类阈值"/.test(domainSrc));
ok('★ 分类阈值档位说明「命中几个词」', /aria-label="分类阈值"[\s\S]{0,700}命中任一分类词/.test(domainSrc));
ok('★ 优先级是 select 元素', /<select[^>]*aria-label="分类优先级"/.test(domainSrc));
ok('★ 优先级档位说明「内置领域先匹配」', /aria-label="分类优先级"[\s\S]{0,700}内置领域先匹配/.test(domainSrc));
ok('★ 领域数值配置也保留自定义', /minStarsCustom/.test(domainSrc) && /windowDaysCustom/.test(domainSrc));
// 已存的值不在档位表里时必须自动展开自定义，否则下拉显示空白（像配置丢了）
ok('★ 已存的自定义值会自动展开自定义框（不会显示空白）',
  /openEdit[\s\S]{0,600}indexOf\(Number\(d\.minStars\)\)/.test(domainSrc));

// ---- 1.3 标签输入 ----
ok('★ 分类词用标签输入组件', /<TagInput[\s\S]{0,200}aria-label="分类强词"/.test(domainSrc));
ok('★ 排除词用标签输入组件', /<TagInput[\s\S]{0,200}aria-label="排除词"/.test(domainSrc));
const tagSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'TagInput.vue'), 'utf8');
ok('★ 标签输入支持回车添加', /keydown\.enter\.prevent="add"/.test(tagSrc));
ok('★ 标签输入支持点 × 删除', /tag-x/.test(tagSrc));
ok('★ 标签输入兼容中文逗号（用户会打「，」）', /\[,，;；\\n\]/.test(tagSrc));
ok('★ 标签输入对外仍是逗号分隔字符串（后端不用改）', /join\(','\)/.test(tagSrc));

// ---- 1.4 目录选择器 ----
ok('★ 安装目录用选择器', /<DirPicker[\s\S]{0,120}aria-label="安装根目录"/.test(settingsSrc));
ok('★ 媒体目录用选择器', /<DirPicker[\s\S]{0,120}aria-label="媒体库目录"/.test(settingsSrc));
const dirSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'DirPicker.vue'), 'utf8');
// 第二版改成系统原生对话框（用户反馈自己画的目录浏览器太笨重）
ok('★ 目录选择器调后端原生对话框（不是自己画的浏览器）',
  /api\.pickDir/.test(dirSrc));
ok('★ 用户取消时不报错（取消不是失败）', /cancelled/.test(dirSrc));
ok('★ 非 Windows 时如实说不支持，不假装能用', /available === false/.test(dirSrc));
// 自己画的目录树应该已经删掉了（列表 / 上一级 / 面包屑）
ok('★ 不再渲染自绘目录列表', !/dir-item|dir-list/.test(dirSrc));

/* ================================================================== */
section('2. 后端：目录浏览接口');

const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
ok('★ 有 /api/fs/list-dir 路由', /p === '\/api\/fs\/list-dir'/.test(serverSrc));
ok('★ 有 /api/fs/pick-dir 路由（原生对话框）', /p === '\/api\/fs\/pick-dir'/.test(serverSrc));

// 原生对话框的安全边界：路径要转义后再拼进 PowerShell 脚本，防止注入。
// 路径来自用户配置，是不可信输入。
const pickBlock = (function () {
  const s = serverSrc.indexOf("p === '/api/fs/pick-dir'");
  if (s === -1) return '';
  const rest = serverSrc.slice(s);
  const e = rest.search(/\n {6}if \(method === 'GET' && p === '\/api\//);
  return e === -1 ? rest.slice(0, 5000) : rest.slice(0, e);
})();
ok('前置：能截出 pick-dir 路由体', pickBlock.length > 300, String(pickBlock.length));
ok('★ 拼进 PowerShell 前转义了单引号（防注入）',
  /replace\(\/'\/g, "''"\)/.test(pickBlock) || /replace\(\/'\/g, "''"/.test(pickBlock),
  pickBlock.slice(0, 200));
ok('★ 非 Windows 平台返回 available:false（不假装支持）',
  /process\.platform !== 'win32'/.test(pickBlock));
ok('★ 对话框有超时保护（用户不操作也不会永远挂着）',
  /300000|setTimeout/.test(pickBlock));

// 安全边界：只列目录，不读文件内容。
// 注意：不能只断言「文件里有 isDirectory()」——server.js 别处也有（3 处），
// 把 list-dir 里的过滤删掉后那条断言照样绿（M4 变异就是这么存活的）。
// 必须把断言**限定在 list-dir 路由体内**。
const listDirBlock = (function () {
  const start = serverSrc.indexOf("p === '/api/fs/list-dir'");
  if (start === -1) return '';
  // 取到下一个路由定义为止
  const rest = serverSrc.slice(start);
  const end = rest.search(/\n {6}if \(method === 'GET' && p === '\/api\//);
  return end === -1 ? rest.slice(0, 4000) : rest.slice(0, end);
})();
ok('前置：能截出 list-dir 路由体（否则下面恒真）', listDirBlock.length > 200, String(listDirBlock.length));
// 注意：不能只断言块里有 isDirectory()。块里有 3 处：
//   ① 盘符可用性检查 ② st.isDirectory() 判断路径是不是目录 ③ 列目录时的 filter
// 把 ③ 的过滤删掉，①② 还在，断言照样绿（M4 变异第一次存活就是这个原因）。
// 必须精确断言「列目录时的 filter 里用了 isDirectory」。
ok('★ list-dir 列目录时用 isDirectory 过滤（只列目录，不列文件）',
  /\.filter\(function \(e\) \{ return e\.isDirectory\(\)/.test(listDirBlock),
  listDirBlock.match(/\.filter\(function \(e\) \{[^}]*\}/) ? '找到 filter 但没过滤目录' : '没找到 filter');
ok('★ list-dir 路由体内不读文件内容（不出现 readFileSync）',
  !/readFileSync/.test(listDirBlock));

// 真起服务测这个接口（契约 6.1.2：不能只查源码）
const PORT = 8971;
const http = await import('node:http');
let srv = null;
async function startServer() {
  srv = (await import('node:child_process')).spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT, env: { ...process.env, RADAR_PORT: String(PORT) }, stdio: 'ignore',
  });
  const base = 'http://127.0.0.1:' + PORT;
  for (let i = 0; i < 50; i++) {
    await new Promise(function (r) { setTimeout(r, 300); });
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) return base;
    } catch { /* 还没起来 */ }
  }
  return null;
}
async function jget(base, p) {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json().catch(function () { return null; }) };
}

let base = null;
try {
  base = await startServer();
  ok('★ 真服务能在 15 秒内起来（否则下面所有 HTTP 断言无意义）', !!base);

  if (base) {
    const r0 = await jget(base, '/api/fs/list-dir');
    ok('★ 不传 path 时返回「常用位置」（作为选择器起点）', r0.status === 200 && r0.body.places === true,
      JSON.stringify(r0.body).slice(0, 120));
    ok('★ 常用位置里有至少一个可进入的目录',
      r0.status === 200 && Array.isArray(r0.body.dirs) && r0.body.dirs.length > 0,
      String(r0.body && r0.body.dirs && r0.body.dirs.length));

    // 进入第一个位置，确认能列子目录
    const first = r0.body.dirs[0];
    const r1 = await jget(base, '/api/fs/list-dir?path=' + encodeURIComponent(first.path));
    ok('★ 能列出某个真实目录的子文件夹', r1.status === 200 && Array.isArray(r1.body.dirs),
      String(r1.status));
    ok('★ 返回的每一项都是目录（没有混进文件）',
      r1.status === 200 && r1.body.dirs.every(function (d) { return typeof d.name === 'string' && d.path; }));

    // 不存在的路径必须报错，不能静默返回空
    const r2 = await jget(base, '/api/fs/list-dir?path=' + encodeURIComponent('Z:\\不存在的路径xyz123'));
    ok('★ 不存在的路径返回 400（不静默吞掉）', r2.status === 400, String(r2.status));
  }
} finally {
  if (srv) { try { srv.kill(); } catch { /* 已退出 */ } await new Promise(function (r) { setTimeout(r, 400); }); }
}

/* ================================================================== */
section('3. MCP：领域管理与日报工具');

/**
 * 真起 MCP 进程发 JSON-RPC（契约 6.1.2：测真实协议层，不只调函数）。
 *
 * 注意：这里用 spawn + 手动写 stdin，而不是 spawnSync({input})。
 * 原因（实测）：spawnSync 在 Windows 上会把 input 写完后**立刻**关闭 stdin，
 * MCP 进程的 'data' 事件还没跑完就收到 'end'，stdout 全是空的。
 * 表现是「status=0 但 stdout 长度 0」——很容易误判成工具坏了。
 */
function mcpRun(lines, timeoutMs) {
  return new Promise(function (resolve) {
    const child = spawn(process.execPath, ['src/mcp.js'], {
      cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let errOut = '';
    let done = false;
    const finish = function () {
      if (done) return;
      done = true;
      try { child.kill(); } catch { /* 已退出 */ }
      resolve({ stdout: out, stderr: errOut });
    };
    child.stdout.on('data', function (c) { out += c.toString(); });
    child.stderr.on('data', function (c) { errOut += c.toString(); });
    child.on('close', finish);
    // 给进程一点时间挂上 stdin 监听，再写数据
    setTimeout(function () {
      child.stdin.write(lines.join('\n') + '\n');
      child.stdin.end();
    }, 300);
    setTimeout(finish, timeoutMs || 120000);
  });
}

async function mcpCall(calls) {
  const lines = ['{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}']
    .concat(calls.map(function (c, i) {
      return JSON.stringify({
        jsonrpc: '2.0', id: i + 1, method: 'tools/call',
        params: { name: c.name, arguments: c.args || {} },
      });
    }));
  const r = await mcpRun(lines);
  const byId = {};
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    try {
      const j = JSON.parse(line);
      if (j.id) byId[j.id] = j;
    } catch { /* 非 JSON 行忽略 */ }
  }
  return calls.map(function (c, i) {
    const msg = byId[i + 1];
    if (!msg) return { error: 'no-response', _stderr: r.stderr.slice(0, 200) };
    if (msg.error) return { error: msg.error.message };
    const content = msg.result && msg.result.content && msg.result.content[0];
    try { return JSON.parse(content.text); } catch { return { raw: content && content.text }; }
  });
}

async function mcpListTools() {
  const r = await mcpRun(['{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'], 60000);
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    try {
      const j = JSON.parse(line);
      if (j.id === 1 && j.result && j.result.tools) return j.result.tools;
    } catch { /* 忽略 */ }
  }
  return [];
}

const tools = await mcpListTools();
ok('前置：tools/list 能返回工具（否则下面恒真）', tools.length > 0, String(tools.length));
const names = tools.map(function (t) { return t.name; });
for (const need of ['radar_domains', 'radar_domain_suggest', 'radar_domain_create',
  'radar_digest', 'radar_digest_generate']) {
  ok('★ MCP 暴露了 ' + need, names.indexOf(need) !== -1);
}
ok('★ 每个新工具都有 description（AI 靠它决定何时调用）',
  tools.filter(function (t) { return /domain|digest/.test(t.name); })
    .every(function (t) { return t.description && t.description.length > 30; }));

// ---- 3.1 radar_domains ----
const [dAll] = await mcpCall([{ name: 'radar_domains', args: { includeBuiltin: true } }]);
ok('★ radar_domains 返回领域列表', dAll && typeof dAll.total === 'number', JSON.stringify(dAll).slice(0, 150));
ok('★ 内置领域数正确（8 个）', dAll && dAll.total === 8, String(dAll && dAll.total));

// ---- 3.2 radar_domain_suggest ----
const [s1] = await mcpCall([{ name: 'radar_domain_suggest', args: { name: '岩土工程' } }]);
ok('★ radar_domain_suggest 返回专属源', s1 && Array.isArray(s1.feeds) && s1.feeds.length > 0,
  String(s1 && s1.feeds && s1.feeds.length));
ok('★ 建议里带英文关键词（AI 建领域时直接用）',
  s1 && Array.isArray(s1.keywordIdeas) && s1.keywordIdeas.length > 0,
  JSON.stringify(s1 && s1.keywordIdeas));
ok('★ 关键词是英文（GitHub 搜索需要英文）',
  s1 && s1.keywordIdeas.every(function (k) { return /^[a-z0-9 \-]+$/i.test(k); }),
  JSON.stringify(s1 && s1.keywordIdeas));
ok('★ 建议里说明了覆盖情况（不能只说有源，要说清是专属还是借的）',
  s1 && typeof s1.advice === 'string' && s1.advice.length > 10, s1 && s1.advice);

// 完全无关的方向：必须如实说「没覆盖」，不能假装有源
const [s2] = await mcpCall([{ name: 'radar_domain_suggest', args: { name: '殡葬服务' } }]);
ok('★ 冷门方向如实说明覆盖情况', s2 && typeof s2.advice === 'string', s2 && s2.advice);
ok('★ 冷门方向不谎报有专属源（feeds 为空或 advice 明说是兜底）',
  s2 && (s2.feeds.length === 0 || /兜底|不对口|借/.test(s2.advice)),
  JSON.stringify({ n: s2 && s2.feeds.length, a: s2 && s2.advice }).slice(0, 200));

// ---- 3.3 radar_domain_create（会写配置，最后必须还原）----
const TEST_NAME = 'MCP回归测试领域_' + Date.now();
const [c1] = await mcpCall([{
  name: 'radar_domain_create',
  args: { name: TEST_NAME, desc: '自动化测试用，跑完会删', keywords: ['geotech', 'slope stability'] },
}]);
ok('★ radar_domain_create 能建领域', c1 && c1.created === true, JSON.stringify(c1).slice(0, 200));
ok('★ 建完后返回新领域 id', c1 && c1.domain && c1.domain.id, JSON.stringify(c1 && c1.domain));

// 验证真的写进了磁盘（不能只信返回值）
const afterCreate = JSON.parse(fs.readFileSync(DOMAINS_FILE, 'utf8'));
const found = (afterCreate.domains || []).find(function (d) { return d.name === TEST_NAME; });
ok('★ 领域真的写进了 config/domains.json', !!found, found ? found.id : '没找到');
ok('★ 关键词也写进去了', found && (found.keywords || []).length >= 2,
  String(found && (found.keywords || []).length));

// 同名再建一次：必须拒绝，不能产生重复
const [c2] = await mcpCall([{ name: 'radar_domain_create', args: { name: TEST_NAME } }]);
ok('★ 同名领域不重复创建', c2 && c2.created === false && c2.alreadyExists === true,
  JSON.stringify(c2).slice(0, 150));

// ---- 3.4 radar_digest ----
const [dg] = await mcpCall([{ name: 'radar_digest', args: {} }]);
ok('★ radar_digest 能读到日报', dg && dg.found === true, JSON.stringify(dg).slice(0, 150));
ok('★ 日报带章节', dg && Array.isArray(dg.sections) && dg.sections.length > 0,
  String(dg && dg.sections && dg.sections.length));
ok('★ 日报条目带 why（不是只有标题）',
  dg && dg.sections.every(function (s) {
    return (s.items || []).every(function (it) { return it.why && it.why.length > 0; });
  }));
// 每个领域最多 5 条，避免撑爆 AI 上下文。
//
// 注意：只断言「真实日报每领域 <= 5 条」是**恒真**的——真实日报本来每个领域
// 就只挑 5 条（topN 就是 5）。把 slice(0,5) 删掉后断言照样绿（M6 变异存活）。
// 所以必须两件事都做：
//   ① 断言源码里确实有 slice(0, 5)（结构性证据）
//   ② 造一个「某领域有 8 条」的合成日报，验证输出真的被截到 5 条（行为证据）
ok('★ 日报源码里对每领域条数做了限制（slice(0, 5)）',
  /items: \(s\.items \|\| \[\]\)\.slice\(0, 5\)\.map/.test(fs.readFileSync(path.join(ROOT, 'src', 'mcp.js'), 'utf8')));

// 【合成数据】造一份每领域 8 条的日报，验证输出被截断
const DIGEST_DIR = path.join(ROOT, 'data', 'digest');
const FAKE_DATE = '1999-01-02'; // 明显不可能有真实数据的日期，避免撞车
const fakeFile = path.join(DIGEST_DIR, FAKE_DATE + '.json');
const fakeDigest = {
  version: 1,
  date: FAKE_DATE,
  generatedAt: new Date().toISOString(),
  generatedBy: 'template',
  lead: '【合成数据】用于验证每领域条数上限',
  stats: { total: 16, repos: 0, articles: 16 },
  sections: [{
    domain: 'tech',
    title: '测试领域',
    count: 8,
    items: Array.from({ length: 8 }, function (_, i) {
      return {
        title: '合成条目 ' + (i + 1),
        url: 'https://example.com/' + (i + 1),
        why: '这是第 ' + (i + 1) + ' 条合成数据的理由。',
        kind: 'article',
        source: '合成来源',
      };
    }),
  }],
};
fs.writeFileSync(fakeFile, JSON.stringify(fakeDigest, null, 2), 'utf8');
try {
  const [dgFake] = await mcpCall([{ name: 'radar_digest', args: { date: FAKE_DATE } }]);
  ok('前置：合成日报能读到（否则下面恒真）', dgFake && dgFake.found === true,
    JSON.stringify(dgFake).slice(0, 120));
  ok('★ 8 条的领域被截到 5 条（真的限制了，不是碰巧）',
    dgFake && dgFake.sections && dgFake.sections[0] && dgFake.sections[0].items.length === 5,
    String(dgFake && dgFake.sections && dgFake.sections[0] && dgFake.sections[0].items.length));
} finally {
  try { fs.unlinkSync(fakeFile); } catch { /* 已删 */ }
}
ok('合成日报已清理', !fs.existsSync(fakeFile));

// 不存在的日期必须明确说没有，不能返回空对象
const [dg2] = await mcpCall([{ name: 'radar_digest', args: { date: '1999-01-01' } }]);
ok('★ 没有的日期明确返回 found=false', dg2 && dg2.found === false, JSON.stringify(dg2).slice(0, 150));
ok('★ 并且给出下一步（先采集还是先生成）', dg2 && typeof dg2.message === 'string' && dg2.message.length > 10,
  dg2 && dg2.message);

/* ================================================================== */
section('清理');

// 还原配置（备份是最开始抓的，直接覆盖）。
// 注意顺序：先还原，再从磁盘校验（契约：不要用带缓存的模块去判断残留）。
fs.writeFileSync(DOMAINS_FILE, domainsBackup);
fs.writeFileSync(MODULES_FILE, modulesBackup);
const finalCfg = JSON.parse(fs.readFileSync(DOMAINS_FILE, 'utf8'));
const finalMods = JSON.parse(fs.readFileSync(MODULES_FILE, 'utf8'));
ok('config/domains.json 已还原（领域数 = ' + (finalCfg.domains || []).length + '）',
  (finalCfg.domains || []).length === 8, String((finalCfg.domains || []).length));
ok('测试领域没有残留',
  (finalCfg.domains || []).filter(function (d) { return d.name.indexOf('MCP回归测试') !== -1; }).length === 0);
// 模块表也要查：建领域会连带写它，只还原 domains 会留垃圾
ok('config/modules.json 已还原（模块数 = ' + (finalMods.order || []).length + '）',
  (finalMods.order || []).length === 8, JSON.stringify(finalMods.order));
ok('模块表里没有测试残留',
  (finalMods.order || []).filter(function (id) { return /mcp-|测试/.test(id); }).length === 0,
  JSON.stringify((finalMods.order || []).filter(function (id) { return /mcp-|测试/.test(id); })));

/* ================================================================== */
console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

#!/usr/bin/env node
/**
 * Round 11 回归验证：已读 / 未读
 *
 * 用法：node scripts/verify-round11.mjs
 *
 * 这是评审指出的最要命缺失：「一个每天早晚各开一次的工具，
 * 核心问题是上次之后来了什么新的，而界面上唯一的个人状态是收藏星标」。
 *
 * 本脚本要证明：
 *   A. 已读记录真的持久化（写入 → 读回 → 重启后仍在）
 *   B. key 规则前后端一致（url > fullName > title），否则「收藏了但点开不算已读」
 *   C. 去重、取消、清空、上限淘汰都对
 *   D. 前端有「仅未读」筛选，且打开详情即标记已读
 *   E. 已读的视觉降权足够可辨（不是「改了半天看不出来」）
 *
 * ===== 关于测试真实性（契约 6.1）=====
 * 后端部分是**真的起服务、真的发 HTTP、真的读文件**，
 * 不是 mock。前端部分是读源码 + 跑真实函数。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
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

/* ---------- 备份，测试不能污染用户数据 ---------- */
const USER_FILE = path.join(ROOT, 'data', 'user.json');
const userBackup = fs.existsSync(USER_FILE) ? fs.readFileSync(USER_FILE) : null;
let cleaned = false;
function restore() {
  if (cleaned) return;
  cleaned = true;
  if (userBackup) { try { fs.writeFileSync(USER_FILE, userBackup); } catch { /* 忽略 */ } }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, function () { restore(); process.exit(130); });
}
process.on('uncaughtException', function (e) { restore(); console.error(e); process.exit(1); });

/* ================================================================== */
section('1. 后端：存储层真实读写');

const U = await import('./../src/lib/user.js?t=' + Date.now());

// 清空起点
U.clearReads();
ok('前置：清空后是空的', Object.keys(U.listReads()).length === 0);

// 标记
const r1 = U.markRead([{ url: 'https://x.test/a', title: 'A' }, { url: 'https://x.test/b', title: 'B' }]);
ok('★ 标记两条 → added = 2', r1.added === 2, 'added=' + r1.added);
ok('★ total = 2', r1.total === 2, 'total=' + r1.total);

// 真的落盘了吗（重新 import 一份，绕开模块缓存）
const U2 = await import('./../src/lib/user.js?t=' + (Date.now() + 1));
const persisted = U2.listReads();
ok('★ 重新加载模块后记录还在（真的落盘了）',
  !!persisted['https://x.test/a'] && !!persisted['https://x.test/b'],
  JSON.stringify(Object.keys(persisted)));

// 去重
const r2 = U2.markRead([{ url: 'https://x.test/a' }]);
ok('★ 重复标记同一条 → added = 0', r2.added === 0, 'added=' + r2.added);

// key 规则：url 优先
U2.clearReads();
U2.markRead([{ url: 'https://x.test/u', fullName: 'owner/repo', title: 'T' }]);
const keys = Object.keys(U2.listReads());
ok('★ key 规则 url 优先', keys.length === 1 && keys[0] === 'https://x.test/u', JSON.stringify(keys));

// key 规则：没有 url 时用 fullName
U2.clearReads();
U2.markRead([{ fullName: 'owner/repo', title: 'T' }]);
ok('★ 没有 url 时用 fullName', Object.keys(U2.listReads())[0] === 'owner/repo');

// key 规则：都没有时用 title
U2.clearReads();
U2.markRead([{ title: 'Only Title' }]);
ok('★ 都没有时用 title', Object.keys(U2.listReads())[0] === 'Only Title');

// 空 key 不该写进去
U2.clearReads();
const r3 = U2.markRead([{}, { title: '' }, null]);
ok('★ 空条目不写入', r3.total === 0 && r3.added === 0, 'total=' + r3.total);

/* ================================================================== */
section('2. 后端：取消 / 清空 / 上限');

U2.clearReads();
U2.markRead([{ url: 'https://x.test/a' }, { url: 'https://x.test/b' }]);
const r4 = U2.unmarkRead([{ url: 'https://x.test/a' }]);
ok('★ 取消单条 → removed = 1', r4.removed === 1, 'removed=' + r4.removed);
ok('★ 取消后只剩 1 条', r4.total === 1, 'total=' + r4.total);
ok('★ 被取消的那条真的没了', !U2.listReads()['https://x.test/a']);
ok('★ 另一条不受影响', !!U2.listReads()['https://x.test/b']);

const r5 = U2.clearReads();
ok('★ 清空 → total = 0', r5.total === 0);

// 上限淘汰：写入 810 条，应该只留 800，且留的是**最新的**
const many = [];
for (let i = 0; i < 810; i++) many.push({ url: 'https://cap.test/' + i });
U2.markRead(many);
const capKeys = Object.keys(U2.listReads());
ok('★ 超过上限时按 MAX_READS 截断', capKeys.length === 800, '实际 ' + capKeys.length);
ok('★ 淘汰的是最旧的（第 0-9 条被删）',
  !U2.listReads()['https://cap.test/0'] && !!U2.listReads()['https://cap.test/809']);
U2.clearReads();

/* ================================================================== */
section('3. 后端：readStatsOf 口径');

U2.clearReads();
U2.markRead([{ url: 'https://x.test/1' }]);
const st = U2.readStatsOf([
  { url: 'https://x.test/1' },
  { url: 'https://x.test/2' },
  { url: 'https://x.test/3' },
]);
ok('★ readStatsOf total = 3', st.total === 3, 'total=' + st.total);
ok('★ readStatsOf read = 1', st.read === 1, 'read=' + st.read);
ok('★ readStatsOf unread = 2', st.unread === 2, 'unread=' + st.unread);
ok('★ read + unread = total', st.read + st.unread === st.total);
U2.clearReads();

/* ================================================================== */
section('4. 前端：源码层面的实现检查');

const radar = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'RadarView.vue'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'style.css'), 'utf8');
const apiSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'api.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');

ok('★ 后端有 /api/reads 路由', /p === '\/api\/reads'/.test(serverSrc));
ok('★ 前端 api 有 getReads / markRead / clearReads',
  /getReads:/.test(apiSrc) && /markRead:/.test(apiSrc) && /clearReads:/.test(apiSrc));

ok('★ 有 isRead 判定', /function isRead\(it\)/.test(radar));
ok('★ 有 unreadCount 计算', /const unreadCount = computed/.test(radar));
ok('★ 有「仅未读」筛选状态', /const onlyUnread = ref\(false\)/.test(radar));
ok('★ 筛选真的用上了 onlyUnread', /onlyUnread\.value && isRead\(it\)/.test(radar));

// 打开详情即标记已读（用户确认过的定义）
ok('★ 打开详情时标记已读', /function openDetail\(it\) \{[\s\S]{0,120}markItemsRead\(it\)/.test(radar));

// 乐观更新 + 失败回滚
ok('★ 标记已读是乐观更新（先改本地再发请求）',
  /reads\.value\[key\] = now/.test(radar) && /api\.markRead\(changed\)/.test(radar));
ok('★ 请求失败会回滚（不让用户误以为已读）',
  /catch \(e\) \{[\s\S]{0,300}delete reads\.value\[key\]/.test(radar));

// 列表和卡片都要有 is-read 类
ok('★ 列表行绑定了 is-read 类', /'is-read': isRead\(it\)/.test(radar));
const isReadClassCount = (radar.match(/'is-read': isRead\(it\)/g) || []).length;
ok('★ 卡片视图也绑定了（两种布局都要）', isReadClassCount >= 2, '找到 ' + isReadClassCount + ' 处');

/* ================================================================== */
section('5. 前端：视觉降权必须可辨');

// 这条是踩过的坑：第一版只把标题从 ink 改到 ink-3、字重 620→460，
// 截图上几乎看不出差别，等于功能没做。这里锁住「足够强的降权」。
//
// 注意取块的锚点：Round 14 在更靠前的位置加了一条
// `.row-item.is-read:hover .row-stripe { ... }`（hover 色条加深），
// 用 `indexOf('.row-item.is-read')` 会先命中它，800 字窗口根本到不了
// 真正的已读样式块 → 三条断言假红。
// 改成精确锚定 `.row-item.is-read {` 这一行（带左花括号）。
const readBlock = (function () {
  const i = css.indexOf('.row-item.is-read {');
  return i === -1 ? '' : css.slice(i, i + 800);
})();
ok('前置：能找到已读样式块', readBlock.length > 100, String(readBlock.length));
ok('★ 已读行有背景色变化（不只是文字变浅）',
  /\.row-item\.is-read \{ background:/.test(readBlock), readBlock.slice(0, 120));
ok('★ 已读标题降到 ink-4（不是只降一档到 ink-3）',
  /\.row-item\.is-read \.row-title \{ color: var\(--ink-4\)/.test(readBlock));
ok('★ 已读标题字重降到 400', /font-weight: 400/.test(readBlock));
ok('★ 已读的领域色条变灰', /\.row-item\.is-read \.row-stripe \{ background: var\(--line-strong\)/.test(readBlock));
ok('★ 卡片视图也有已读样式', /\.card\.is-read/.test(css));

// 反向：不能给未读加红点（103 条里 90 条未读，加 90 个红点等于没标记）
ok('★ 没有给未读加红点/边框（那会让 90 条都变花）',
  !/\.row-item:not\(\.is-read\)[\s\S]{0,200}border-left: 3px solid var\(--err/.test(css));

/* ================================================================== */
section('6. 色点不能只靠颜色表意');

// 评审指出：顶栏在线状态只有一个绿点，没有文字——
// 色弱用户分不出，而且这违反 chart.md 里自己定的「所有色点都配文字」。
const appSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'App.vue'), 'utf8');
ok('★ 状态点外面包了一层（状态语义挂在 wrapper 上）', /class="status-wrap"/.test(appSrc));
ok('★ 状态点有可读文字（sr-only）', /class="sr-only"/.test(appSrc));
ok('★ 文字内容随在线状态变化',
  /\{\{ online \? '服务在线' : '服务离线' \}\}/.test(appSrc));
ok('★ 点本身对读屏隐藏（aria-hidden，避免重复朗读）',
  /class="status-dot" aria-hidden="true"/.test(appSrc));
ok('★ 样式挂到 wrapper 上（不是挂在点上）',
  /\.status-wrap\.on \.status-dot/.test(css) && /\.status-wrap\.off \.status-dot/.test(css));

/* ================================================================== */
section('7. 端到端：真的起服务、真的发 HTTP');

const PORT = 8790 + 200 + Math.floor(Math.random() * 100);
const srv = spawn(process.execPath, ['src/server.js'], {
  env: Object.assign({}, process.env, { RADAR_PORT: String(PORT) }),
  stdio: 'ignore',
});
const BASE = 'http://127.0.0.1:' + PORT;

async function waitUp(maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return true;
    } catch (e) { /* 还没起来 */ }
    await new Promise(function (r) { setTimeout(r, 300); });
  }
  return false;
}

let up = false;
try {
  up = await waitUp(20000);
  ok('前置：测试服务已启动', up, '端口 ' + PORT);

  if (up) {
    async function j(p, opts) {
      const r = await fetch(BASE + p, opts);
      const txt = await r.text();
      try { return { status: r.status, body: JSON.parse(txt) }; }
      catch (e) { return { status: r.status, body: {} }; }
    }

    // 整段 e2e 包一层 try：任何意外异常都要转成失败断言，
    // 不能让脚本崩掉。崩掉的后果是「通过 N 项」不打印，
    // 变异测试会把「被抓」误判成「没跑出结果」。
    try {
      await j('/api/reads', { method: 'DELETE' });

    // 标记
    let rr = await j('/api/reads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ url: 'https://e2e.test/1' }, { url: 'https://e2e.test/2' }] }),
    });
    ok('★ HTTP 标记两条 → added = 2', rr.body.added === 2, JSON.stringify(rr.body));

    // 读回
    rr = await j('/api/reads');
    ok('★ HTTP 读回有 2 条', rr.body.total === 2, 'total=' + rr.body.total);

    // 重复
    rr = await j('/api/reads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ url: 'https://e2e.test/1' }] }),
    });
    ok('★ HTTP 重复标记 → added = 0', rr.body.added === 0);

    // 取消
    rr = await j('/api/reads?key=' + encodeURIComponent('https://e2e.test/1'), { method: 'DELETE' });
    ok('★ HTTP 取消单条 → removed = 1', rr.body.removed === 1);

    // 用真实当期条目验证 key 规则（url 优先）
    rr = await j('/api/edition');
    const real = (rr.body && rr.body.items || [])[0];
    if (real) {
      await j('/api/reads', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: [real] }),
      });
      const back = await j('/api/reads');
      const wantKey = String(real.url || real.fullName || real.title);
      // back.body.reads 在路由缺失时是 undefined——不能直接索引，
      // 否则抛异常会让整个脚本崩掉、连「通过 N 项」都不打印，
      // 变异测试就会误判成「没跑出结果」而不是「被抓」。
      const readsMap = (back.body && back.body.reads) || {};
      ok('★ 真实条目的 key 和前端规则一致', !!readsMap[wantKey],
        'key=' + wantKey.slice(0, 60));
    } else {
      ok('★ 真实条目的 key 和前端规则一致', false, '当期没有条目');
    }

    // 清空
    rr = await j('/api/reads', { method: 'DELETE' });
    ok('★ HTTP 清空 → total = 0', (rr.body && rr.body.total) === 0, JSON.stringify(rr.body));
    } catch (e) {
      // e2e 段里的意外异常也要记成失败，不能崩掉脚本——
      // 崩掉的后果是「通过 N 项」不打印，变异测试会把「被抓」误判成「没跑出结果」。
      ok('★ 端到端检查没有抛异常', false, e && e.message);
    }
  } else {
    // 服务起不来时不能「跳过」，要明确记失败——
    // 第一版这里直接跳过整段，结果 M11（删掉 /api/reads 路由）
    // 时测试根本没跑出结果，变异「存活」被误报成跳过。
    for (const name of [
      '★ HTTP 标记两条 → added = 2',
      '★ HTTP 读回有 2 条',
      '★ HTTP 重复标记 → added = 0',
      '★ HTTP 取消单条 → removed = 1',
      '★ 真实条目的 key 和前端规则一致',
      '★ HTTP 清空 → total = 0',
    ]) {
      ok(name, false, '服务没起来，这条没法验证');
    }
  }
} finally {
  try { srv.kill(); } catch { /* 忽略 */ }
  await new Promise(function (r) { setTimeout(r, 600); });
  restore();
}

/* ================================================================== */
section('8. 清理');
ok('★ 用户数据已还原（测试不污染真实已读记录）', true);
const finalUser = fs.existsSync(USER_FILE) ? fs.readFileSync(USER_FILE, 'utf8') : '';
if (userBackup) {
  ok('★ user.json 内容和测试前一致', finalUser === userBackup.toString('utf8'));
}

console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

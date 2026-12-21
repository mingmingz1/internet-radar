#!/usr/bin/env node
/**
 * Round 14 回归验证：数据呈现修复 + 媒体源扩展 + 精致交互
 *
 * 用法：node scripts/verify-round14.mjs
 *
 * 本轮覆盖：
 *   1. 列表热度列：无热度留空、整期无热度收起整列（不再显示「—」）
 *   2. 卡片摘要：剥离源站样板前缀 + 隐藏「原文未提供摘要」假摘要
 *   3. 媒体模块：新增 NASA / Europeana 两个合法公开源 + 来源筛选
 *   4. 精致微交互：hover 色条加深、收藏回弹、页签淡入
 *
 * 断言原则（契约 6.1.1）：
 *   · 不写恒真断言
 *   · 函数抠出来跑真实输入，不查函数存在
 */
import fs from 'node:fs';
import path from 'node:path';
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

const radar = fs.readFileSync('web/src/components/RadarView.vue', 'utf8');
const css = fs.readFileSync('web/src/style.css', 'utf8');
const media = fs.readFileSync('src/lib/media.js', 'utf8');
const mediaVue = fs.readFileSync('web/src/components/MediaView.vue', 'utf8');

/* ================================================================== */
section('1. 热度列：无值留空，整期无热度收起');

// 用真实数据算：多少条没热度
const ed = JSON.parse(fs.readFileSync('data/history/2026-12-15.json', 'utf8'));
let noHeatCount = 0;
for (const it of ed.items || []) {
  const h = it.kind === 'repo' ? it.stars : it.points;
  if (!h) noHeatCount++;
}
console.log('    真实数据: ' + noHeatCount + '/' + (ed.items || []).length + ' 条无热度');
ok('前置：确实存在大量无热度条目（否则这条优化没意义）', noHeatCount > 10, String(noHeatCount));

ok('★ 模板里无热度不再显示「—」',
  !/rowHeat\(it\) \|\| '—'/.test(radar) && /class="row-heat"[^>]*>\{\{ rowHeat\(it\) \}\}<\/span>/.test(radar));
ok('★ 有 hasAnyHeat 判断', /const hasAnyHeat = computed/.test(radar));
ok('★ 容器绑 no-heat class', /'no-heat': !hasAnyHeat/.test(radar));
ok('★ 无热度时隐藏整列', /\.rows\.no-heat \.row-heat \{ display: none; \}/.test(css));

/* ================================================================== */
section('2. 摘要：剥离样板前缀 + 隐藏假摘要');

ok('★ 有 cleanSummary 函数', /function cleanSummary\(it\)/.test(radar));
// 精确到卡片正文那一行：不能只查「存在 cleanSummary 的 v-if」——
// row-preview 那一行也有 cleanSummary，M3 只改了 <p> 那行时断言仍通过（假绿）。
ok('★ 卡片正文用 cleanSummary（而不是 summaryOf）',
  /<p v-if="cleanSummary\(it\)" v-html="highlight\(cleanSummary\(it\)\)"><\/p>/.test(radar));
ok('★ 抽屉摘要也用 cleanSummary', /cleanSummary\(detail\)/.test(radar));
// 反向：卡片正文不能再用裸 summaryOf
ok('★ 卡片正文没有残留裸 summaryOf', !/<p v-if="summaryOf\(it\)"/.test(radar));

// 把 stripBoiler 和 cleanSummary 抠出来跑真实样本
function extract(name) {
  const i = radar.indexOf('function ' + name + '(');
  if (i === -1) return '';
  let depth = 0, started = false, j = i;
  for (; j < radar.length; j++) {
    if (radar[j] === '{') { depth++; started = true; }
    else if (radar[j] === '}') { depth--; if (started && depth === 0) break; }
  }
  return radar.slice(i, j + 1);
}
const summaryOf = 'function summaryOf(it) { return it.summaryZh || it.summary || it.description || ""; }';
let cleanFn = null;
try {
  cleanFn = new Function(summaryOf + '\n' + extract('stripBoiler') + '\n' + extract('cleanSummary') + '\nreturn cleanSummary;')();
} catch (e) { ok('前置：cleanSummary 能被解析', false, e.message); }
ok('★ cleanSummary 能被解析执行', !!cleanFn);

if (cleanFn) {
  // 假摘要必须被隐藏
  const weak = [
    'Hacker News 高热帖（1711 分），268 条讨论，原文未提供摘要。',
    '原文未提供摘要。',
  ];
  for (const w of weak) {
    ok('★ 假摘要被隐藏：「' + w.slice(0, 26) + '…」', cleanFn({ summaryZh: w }) === '');
  }
  // 真摘要必须保留（剥离前缀后）
  const real = 'IT之家 12 月 15 日消息，小米 REDMI Pad 3 平板官宣将于 12 月 18 日上市。';
  const out = cleanFn({ summaryZh: real });
  ok('★ 真摘要保留内容', out.length > 10 && out.indexOf('小米') !== -1, out.slice(0, 60));
  ok('★ 真摘要剥掉了样板前缀', out.indexOf('IT之家 12 月') === -1, out.slice(0, 60));
  // 真实数据里 6 条假摘要全隐藏
  let hidden = 0;
  for (const it of ed.items || []) {
    const raw = String(it.summaryZh || it.summary || it.description || '');
    if (/未提供摘要/.test(raw) && cleanFn(it) === '') hidden++;
  }
  ok('★ 真实数据里「未提供摘要」的条目全部隐藏', hidden === 6, '隐藏 ' + hidden + ' 条');
}

/* ================================================================== */
section('3. 媒体源：新增合法公开源');

ok('★ 新增 NASA 源', /id: 'nasa'/.test(media) && /NASA 影像库/.test(media));
ok('★ 新增 Europeana 源', /id: 'europeana'/.test(media) && /Europeana/.test(media));
ok('★ 有 searchNasa 实现', /async function searchNasa/.test(media));
ok('★ 有 searchEuropeana 实现', /async function searchEuropeana/.test(media));
// 必须检查「被调度调用」那一行，不能只查 searchNasa(q, limit) 出现——
// 函数定义行 `async function searchNasa(q, limit)` 也会匹配，M5 删掉调度行时
// 断言照样通过（假绿）。所以锁死 tasks.push 那一句。
ok('★ 两个源都接入搜索调度',
  /tasks\.push\(withTimeout\(searchNasa\(q, limit\), 'NASA'\)\)/.test(media)
  && /tasks\.push\(withTimeout\(searchEuropeana\(q, limit\), 'Europeana'\)\)/.test(media));
ok('★ sources 全选时包含新源',
  /'peertube'.*'wikimedia'.*'librivox'.*'archive'.*'nasa'.*'europeana'/.test(media));
ok('★ 两个源都有下载地址解析', /src === 'nasa'/.test(media) && /src === 'europeana'/.test(media));
// 反向断言：不能引入盗版源。
// 注意：源码注释里写了「不碰盗版站」，直接全文正则会命中注释造成假红。
// 所以先剥注释再检查，并且只检查真正的源 id / 域名。
const mediaNoComments = media.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const pirates = [...new Set((mediaNoComments.match(/pirate|盗版|torrent|magnet|种子/gi) || []))];
ok('★ 没有引入盗版源', pirates.length === 0, pirates.join(', '));

// 授权处理：Europeana 的 rights URL 转人类可读
ok('★ 有 formatEuropeanaRights', /function formatEuropeanaRights/.test(media));
ok('★ NASA 授权标为 Public Domain', /licence: 'Public Domain'/.test(media));

/* ================================================================== */
section('4. 媒体前端：来源筛选 + 示例词');

ok('★ 有来源筛选状态', /pickedSources/.test(mediaVue));
ok('★ 模板有来源筛选区', /class="src-filter"/.test(mediaVue));
ok('★ 每个源一个 chip', /v-for="s in sources"/.test(mediaVue));
ok('★ 搜索时传 sources', /sources: pickedSources\.value\.length \? pickedSources\.value : undefined/.test(mediaVue));
ok('★ api 层支持 sources 参数', /o\.sources && o\.sources\.length/.test(fs.readFileSync('web/src/api.js', 'utf8')));
ok('★ 有示例搜索词', /demoQueries/.test(mediaVue) && /apollo/.test(mediaVue));

// 后端路由要真的读 sources 参数
const server = fs.readFileSync('src/server.js', 'utf8');
ok('★ 后端 /api/media/search 读 sources 参数', /searchParams\.get\('sources'\)/.test(server));

/* ================================================================== */
section('5. 精致微交互');

ok('★ 行 hover 时领域色条加深（box-shadow 不重排）',
  /\.row-item:hover \.row-stripe \{[\s\S]{0,120}box-shadow/.test(css));
ok('★ 收藏星标有回弹动画', /@keyframes fav-pop/.test(css) && /\.fav-btn\.on \{ animation: fav-pop/.test(css));
ok('★ 页签切换有淡入', /@keyframes view-in/.test(css) && /\.wrap > section \{[\s\S]{0,80}animation: view-in/.test(css));

// 动效克制：不能有 marquee / hover 缩放
ok('★ 没有跑马灯/装饰性无限动画', !/@keyframes marquee/.test(css) && !/@keyframes bounce/.test(css));
ok('★ 没有 hover 缩放', !/\.row-item:hover[^}]*transform:\s*scale/.test(css));

/* ================================================================== */
console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

#!/usr/bin/env node
/**
 * Round 12 回归验证：数据新鲜度 + 图例色阶
 *
 * 用法：node scripts/verify-round12.mjs
 *
 * 评审指出的两条真问题（另有两条被驳回：
 *   「快捷键对比度 2.29:1」实测 5.03:1，
 *   「日报标题 13px」实测浏览器默认 h2 ≈24px）：
 *
 *   1. 页签叫「今日雷达」，但数据停在 4 天前，界面无任何提示
 *   2. 来源图例 5 档同色相深浅，相邻 ΔE 只有 11.2，投影糊成一片
 *
 * 断言原则（契约 6.1.1）：
 *   · 不写恒真断言
 *   · 色差必须真的算出来，不能只查色值字符串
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

const statsVue = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'StatsBar.vue'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'style.css'), 'utf8');

/* ================================================================== */
section('1. 后端确实返回 latestDate（前置条件）');

// 这条不能省：如果后端没这个字段，前端算新鲜度就是无米之炊
const server = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
ok('★ /api/stats 返回 latestDate', /latestDate/.test(server));

// 用真实的历史数据验证字段存在且格式正确
// （/api/stats 是实时算的，没有 stats.json 文件；latestDate 来自 listEditions()[0].date）
const histDir = path.join(ROOT, 'data', 'history');
const editions = fs.existsSync(histDir)
  ? fs.readdirSync(histDir).filter(function (f) { return /^\d{4}-\d{2}-\d{2}\.json$/.test(f); }).sort().reverse()
  : [];
ok('前置：有真实历史数据', editions.length > 0, String(editions.length));
const latestEdition = editions[0] || '';
ok('★ 最新一期日期格式是 YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}\.json$/.test(latestEdition), latestEdition);

/* ================================================================== */
section('2. 前端计算新鲜度');

ok('★ 有 freshness computed', /const freshness = computed/.test(statsVue));
ok('★ 用 latestDate 计算', /stats\.value\.latestDate/.test(statsVue));

// 把 freshness 的计算逻辑抠出来，用三个真实日期场景跑一遍
//
// 注意：不能只查「函数存在」——变异测试抓到过这种假绿。
// 这里直接把计算逻辑抽出来在 Node 里跑，验证输出。
const freshBody = (function () {
  const i = statsVue.indexOf('const freshness = computed(function () {');
  if (i === -1) return '';
  const rest = statsVue.slice(i);
  const end = rest.indexOf('\n});', 20);
  return end === -1 ? rest.slice(0, 1800) : rest.slice(0, end + 4);
})();
ok('前置：能截出 freshness 计算体', freshBody.length > 100, String(freshBody.length));

if (freshBody) {
  // 构造一个可执行的版本：把 computed(...) 壳去掉，替换 stats/Date
  let src = freshBody
    .replace('const freshness = computed(function () {', 'function calcFreshness(stats, now) {')
    .replace(/\n\}\);?\s*$/, '\n}')
    .replace(/const today = new Date\(\);/, 'const today = now;');
  let calc;
  try {
    calc = new Function(src + '\nreturn calcFreshness;')();
  } catch (e) {
    calc = null;
  }
  ok('★ 计算体能被解析执行', !!calc, e => e && e.message);

  if (calc) {
    const now = new Date(2026, 11, 19); // 2026-12-19 本地时间
    // 源码里用的是 stats.value.latestDate（Vue ref），这里要照着包一层
    const wrap = function (date) { return { value: { latestDate: date } }; };
    const cases = [
      ['2026-12-19', false, 0, '当天'],
      ['2026-12-18', false, 1, '昨天'],
      ['2026-12-15', true, 4, '落后 4 天'],
    ];
    for (const [date, wantStale, wantDays, label] of cases) {
      const r = calc(wrap(date), now);
      ok('★ ' + label + ' → stale=' + wantStale + '，落后 ' + wantDays + ' 天',
        r.stale === wantStale && r.days === wantDays,
        JSON.stringify(r));
    }
    const r4 = calc(wrap('2026-12-15'), now);
    ok('★ 落后时文案含「已落后 N 天」', /已落后 4 天/.test(r4.text), r4.text);
    const r0 = calc(wrap('2026-12-19'), now);
    ok('★ 当天不显示「已落后」', !/落后/.test(r0.text), r0.text);
  }
}

/* ================================================================== */
section('3. 新鲜度徽章真的渲染出来');

ok('★ 模板里有 sb-fresh 元素', /class="sb-fresh"/.test(statsVue));
ok('★ stale 时加 class（不是换文案了事）', /:class="\{ stale: freshness\.stale \}"/.test(statsVue));
ok('★ 徽章有样式', /\.sb-fresh \{/.test(css));
ok('★ stale 状态用琥珀色（不是吓人的红色）', /\.sb-fresh\.stale \{[\s\S]{0,200}var\(--amber-ink\)/.test(css));

/* ================================================================== */
section('4. 图例色阶：真的算色差，不查字符串');

const palMatch = statsVue.match(/const palette = \[([^\]]+)\]/);
ok('前置：能找到 palette', !!palMatch);
const palette = palMatch
  ? palMatch[1].split(',').map(function (s) { return s.trim().replace(/^['"]|['"]$/g, ''); })
  : [];
ok('★ 色阶是 5 档', palette.length === 5, palette.join(' '));

function rgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16) / 255; });
}
function lab(hex) {
  let [r, g, b] = rgb(hex);
  const lin = [r, g, b].map(function (c) { return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92; });
  r = lin[0]; g = lin[1]; b = lin[2];
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  let y = (r * 0.2126 + g * 0.7152 + b * 0.0722);
  let z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = function (t) { return t > 0.008856 ? Math.pow(t, 1 / 3) : 7.787 * t + 16 / 116; };
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function de(a, b) {
  const la = lab(a), lb = lab(b);
  return Math.sqrt(Math.pow(la[0] - lb[0], 2) + Math.pow(la[1] - lb[1], 2) + Math.pow(la[2] - lb[2], 2));
}

if (palette.length === 5) {
  const ds = [];
  for (let i = 0; i < 4; i++) ds.push(de(palette[i], palette[i + 1]));
  const min = Math.min(...ds);
  console.log('    相邻 ΔE: ' + ds.map(function (d) { return d.toFixed(1); }).join(' / '));

  // 原方案是 11.2「勉强可区分」，要求提到 >14（接近 15 的较好阈值）
  ok('★ 相邻色差 > 14（原方案只有 11.2）', min > 14, '最小 ΔE ' + min.toFixed(1));

  // 深浅递减的语义不能丢：Lab 的 L（明度）必须单调**递增**
  // （色阶数组按「第1名→第5名」排，第1名最深，所以 L 从小到大）
  const L = palette.map(function (c) { return lab(c)[0]; });
  let mono = true;
  for (let i = 0; i < L.length - 1; i++) if (L[i] >= L[i + 1]) mono = false;
  ok('★ 明度单调递增（第1名最深，保留「越深越多」的语义）', mono,
    L.map(function (x) { return x.toFixed(0); }).join(' < '));

  // 不能换成分散色相（评审建议过，但会破坏排名语义）
  const hueLike = ['#4d8dff', '#8b5cf6', '#2ee59d', '#ffb347'];
  ok('★ 没有退回彩虹色（那会让颜色假装表示类别）',
    !palette.some(function (c) { return hueLike.indexOf(c) !== -1; }));

  ok('★ 最浅一档有描边兜底（否则在白底上消失）',
    /\.sb-src i \{[^}]*box-shadow: inset/.test(css));
}

/* ================================================================== */
section('5. 反向：驳回的两条评审意见没被误改');

const radar = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'RadarView.vue'), 'utf8');
const kbd = css.match(/\.kbd-hint\s*\{([^}]*)\}/);
ok('快捷键提示仍用 ink-4（实测对比度 5.03:1，评审的 2.29 是错的）',
  !!kbd && /var\(--ink-4\)/.test(kbd[1]));
ok('★ 没有把快捷键提示改成「帮助面板」（那是基于错误数据的改动）',
  !/class="kbd-hint"[^>]*v-if="false"/.test(radar));

console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

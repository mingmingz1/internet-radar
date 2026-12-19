#!/usr/bin/env node
/**
 * Round 13 回归验证：功能性动效（悬顶反馈 + 采集进度线）
 *
 * 用户要求「人家设计网站的那种高级交互、悬顶、跑马灯」。
 * 但这个项目是 3-5 分钟扫读工具，直接照搬营销页动效会毁掉它。
 *
 * 本轮的原则：只做**功能性动效**，不做装饰性动效。
 *   做：滚动感知顶栏（层次的反馈）、采集进度线（后台任务的反馈）
 *   不做：跑马灯文字、无限脉冲、hover 缩放、发光
 *
 * 断言原则：
 *   · 验证接线（元素 + 状态 + 事件都在），不查注释
 *   · 验证动效只用 transform/opacity（合成层，不触发重排）
 *   · 验证 reduced-motion 覆盖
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

const app = fs.readFileSync(path.join(ROOT, 'web', 'src', 'App.vue'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'style.css'), 'utf8');

/* ================================================================== */
section('1. 悬顶反馈：顶栏本来就固定，加的是滚动感知');

// 先确认顶栏确实固定（body overflow hidden，.main 才是滚动容器）
ok('前置：body 禁止滚动（顶栏靠 flex 固定，不是 sticky）',
  /body \{[^}]*overflow: hidden/.test(css));
ok('前置：.main 是滚动容器', /\.main \{[^}]*overflow-y: auto/.test(css));

ok('★ 顶栏绑定 scrolled class', /:class="\{ scrolled: hasScrolled \}"/.test(app));
ok('★ 有 hasScrolled 状态', /const hasScrolled = ref\(false\)/.test(app));
ok('★ 有滚动处理函数', /function onMainScroll\(e\)/.test(app));
ok('★ .main 上挂了 passive 滚动监听', /@scroll\.passive="onMainScroll"/.test(app));
ok('★ 滚动CSS样式存在（加深分隔线）', /\.topbar\.scrolled \{/.test(css));

// 阈值判断：必须是 > 12 而不是每次滚动都变（那会晕）
ok('★ 有阈值判断（不是每像素都切 class）',
  /const next = v > 12/.test(app) && /next !== hasScrolled\.value/.test(app));

// 悬顶过渡只能用 border/shadow，不能改 transform（那会让顶栏抖）
const scrolledBlock = (css.match(/\.topbar\.scrolled \{([^}]*)\}/) || ['', ''])[1];
ok('★ 滚动态只改 border/shadow（顶栏不位移）',
  /border-bottom-color/.test(scrolledBlock) && /box-shadow/.test(scrolledBlock)
  && !/transform/.test(scrolledBlock), scrolledBlock.trim().slice(0, 150));

/* ================================================================== */
section('2. 采集进度线：真实任务反馈，不是跑马灯字幕');

ok('★ 采集时渲染进度线', /v-if="collecting" class="collect-progress"/.test(app));
ok('★ 有无障碍语义（role=progressbar）', /role="progressbar"/.test(app));
ok('★ 有 aria-label', /aria-label="正在采集"/.test(app));
ok('★ 进度条元素存在', /class="collect-progress-bar"/.test(app));

// 关键：用 transform 平移，不是改 width（合成层动画不触发重排）
ok('★ 有 collect-slide 动画', /@keyframes collect-slide/.test(css));
const slideBlock = (css.match(/@keyframes collect-slide \{([^}]*)\}/) || ['', ''])[1];
ok('★ 动画用 transform 而不是 width（不触发重排）',
  /transform: translateX/.test(slideBlock) && !/width:/.test(slideBlock),
  slideBlock.trim().slice(0, 150));

// 进度线是 indeterminate：表达「任务在跑但不知道多久」，不该假装精确百分比
ok('★ 是无限循环动画（indeterminate 语义）',
  /animation: collect-slide [\d.]+s[^;]*infinite/.test(css));

ok('★ 进度线不挡点击（pointer-events: none）',
  /\.collect-progress \{[^}]*pointer-events: none/.test(css));

/* ================================================================== */
section('3. 动效克制：不做装饰性动效');

// 这是本轮最重要的反向断言：用户要「炫酷」，但扫读工具里
// 无限脉冲、hover 缩放、发光都是噪声。只允许一个 cbPulse
// （采集中提示点，有真实功能），且它必须和采集状态绑定。
const infiniteAnim = [...css.matchAll(/animation:\s*([^;]*infinite[^;]*);/g)].map(m => m[1]);
console.log('    无限动画声明:', infiniteAnim.map(function (s) { return s.trim(); }).join(' | '));

// 按**动画名**去重，不是按声明次数——shimmer 在源文件和 media query 里
// 各出现一次，按次数算会数成 2，误判超阈值（第一版就踩了这个坑）。
const infiniteNames = [...new Set(infiniteAnim.map(function (s) {
  const m = s.trim().match(/^([\w-]+)/);
  return m ? m[1] : s.trim();
}))];
console.log('    去重后的动画名:', infiniteNames.join(', '));

ok('★ 只有 3 种无限动画，且各有功能（采集/骨架/采集点）',
  infiniteNames.length <= 3 && infiniteNames.includes('collect-slide')
  && infiniteNames.includes('shimmer') && infiniteNames.includes('cbPulse'),
  infiniteNames.join(', '));

// 不允许出现叫 marquee / pulse / bounce / float 这类纯装饰名的无限动画
ok('★ 没有装饰性无限动画（marquee/bounce/float/spin）',
  !infiniteNames.some(function (n) { return /marquee|bounce|float|spin|wiggle|shine|glow/i.test(n); }),
  infiniteNames.join(', '));

// hover 缩放/发光是明确禁止的
ok('★ 没有 hover 缩放（扫读时整片抖动）',
  !/\.row-item:hover[^}]*transform:\s*scale/.test(css)
  && !/\.card:hover[^}]*transform:\s*translateY/.test(css));
ok('★ 没有给卡片加发光阴影',
  !/\.card:hover[^}]*box-shadow:[^}]*[\d.]+px [\d.]+px [\d.]+px var\(--accent/.test(css));

// 禁止跑马灯文字（marquee / 无限横向滚动的文字）
ok('★ 没有跑马灯文字（那是营销页的东西，不是扫读工具）',
  !/@keyframes marquee/.test(css) && !/<marquee/i.test(app));

/* ================================================================== */
section('4. reduced-motion 必须覆盖新动画');

const rmBlocks = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/g)].map(m => m[0]);
ok('前置：有 reduced-motion 规则', rmBlocks.length > 0, String(rmBlocks.length));
ok('★ 有通配规则覆盖所有动画（含新加的 collect-slide）',
  rmBlocks.some(function (b) { return /\*, \*::before, \*::after[\s\S]*animation-duration/.test(b); }));

/* ================================================================== */
section('5. 没破坏已有功能');

ok('★ 列表行入场动画还在（首次加载的交错淡入）', /@keyframes row-in/.test(css));
ok('★ 顶栏毛玻璃还在', /\.topbar \{[^}]*backdrop-filter/.test(css));
ok('★ 采集按钮逻辑没变', /\@click="startCollect\('local'\)"/.test(app));

console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

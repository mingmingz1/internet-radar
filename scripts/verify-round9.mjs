#!/usr/bin/env node
/**
 * Round 9 回归验证：密集列表视图 + 演示级打磨
 *
 * 用法：node scripts/verify-round9.mjs
 *
 * 本轮要证明：
 *   A. 列表视图是真的（不是把卡片改小），一屏能放更多条
 *   B. 两种布局功能等价——列表不能少功能
 *   C. 键盘导航在两种布局下都能用
 *   D. 布局状态能持久化（刷新/分享保持）
 *
 * ===== 关于断言有效性（契约 6.1.1）=====
 *   · 不写恒真断言
 *   · 「功能等价」要逐项比对，不能只说「都有」
 *   · 变异测试见 scripts/_mutate-round9.mjs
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

const radar = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'RadarView.vue'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'web', 'src', 'style.css'), 'utf8');

/* ================================================================== */
section('1. 列表视图存在且是独立布局');

ok('★ 有 compact 布局分支', /layout === 'compact'/.test(radar));
ok('★ 列表用 .row-item 而不是复用 .card', /class="row-item"/.test(radar));
ok('★ 列表容器 .rows 有独立样式', /^\.rows \{/m.test(css));
// 行高必须固定且够小，否则「一屏更多条」这个目的就没达到
const rowHeight = css.match(/\.row-item \{[\s\S]{0,400}?height:\s*(\d+)px/);
ok('★ 行高固定且 ≤ 44px（一屏才能放 20+ 条）',
  !!rowHeight && Number(rowHeight[1]) <= 44, rowHeight ? rowHeight[1] + 'px' : '没找到 height');

// 检查 .row-item 块里是否误用了 min-height。
// 注意：必须先剥掉注释再判断——我在那段 CSS 里写了「用 height 而不是 min-height」
// 这句说明，直接正则匹配会命中注释里的词，产生假红（实测踩到）。
const rowBlockRaw = (css.match(/\.row-item \{[\s\S]{0,600}?\n\}/) || [''])[0];
const rowBlock = rowBlockRaw.replace(/\/\*[\s\S]*?\*\//g, '');
ok('前置：能截出 .row-item 样式块', rowBlock.length > 100, String(rowBlock.length));
ok('★ 行高用 height 而不是 min-height（否则会被内容撑开）',
  /height:\s*\d+px/.test(rowBlock) && !/min-height/.test(rowBlock),
  rowBlock.slice(0, 150));

/* ================================================================== */
section('2. 两种布局功能等价');

// 逐个功能点比对：列表视图必须也有
const FEATURES = [
  ['点开详情', /@click="openDetail\(it\)"/],
  ['键盘 Enter 打开', /@keydown\.enter\.prevent="openDetail\(it\)"/],
  ['键盘 Space 打开', /@keydown\.space\.prevent="openDetail\(it\)"/],
  ['收藏', /toggleFav\(it\)/],
  ['安装（仓库）', /askInstall\(it\)/],
  ['打开原文', /openLink\(it\.url\)/],
  ['复制链接', /copy\(it\.url\)/],
  ['为什么在这里', /whyOf\(it\)/],
  ['已安装标记', /isInstalled\(it\)/],
  ['新条目标记', /isNewToday/],
];

const compactBlock = (function () {
  const s = radar.indexOf('layout === \'compact\'');
  if (s === -1) return '';
  const e = radar.indexOf('v-else class="grid"', s);
  return e === -1 ? radar.slice(s, s + 6000) : radar.slice(s, e);
})();
ok('前置：能截出列表视图模板（否则下面恒真）', compactBlock.length > 500, String(compactBlock.length));

for (const [label, re] of FEATURES) {
  ok('★ 列表视图保留「' + label + '」', re.test(compactBlock));
}

/* ================================================================== */
section('3. 键盘导航两种布局都能用');

ok('★ j/k 同时匹配卡片和列表行（原来只查 .card）',
  /querySelectorAll\('\.card, \.row-item'\)/.test(radar));
ok('★ Enter/d 也同时匹配两种布局',
  /closest\('\.card, \.row-item'\)/.test(radar));
// 反向断言：不能只查 .card 就完事
ok('★ 没有残留「只查 .card」的键盘逻辑',
  !/querySelectorAll\('\.card'\)/.test(radar),
  (radar.match(/querySelectorAll\('\.card'\)/g) || []).length + ' 处');

// 这条是实测抓到的真 bug：Enter 分支里 focusedCard 用了合并选择器，
// 但算索引时仍只查 '.card'，导致列表视图下 indexOf 返回 -1、
// 按 Enter 静默无效（界面上 kbd 提示还写着「d 详情」，用户会以为坏了）。
ok('★ Enter/d 算索引时也用合并选择器（否则列表视图按 Enter 无效）',
  /const rows = Array\.from\(document\.querySelectorAll\('\.card, \.row-item'\)\);\s*\n\s*const idx = rows\.indexOf\(focusedCard\)/.test(radar),
  '没找到 Enter 分支的合并选择器');

/* ================================================================== */
section('4. 布局状态持久化');

ok('★ 布局存 localStorage', /localStorage\.setItem\('radar\.layout'/.test(radar));
ok('★ 布局支持 URL 参数（刷新/分享保持）',
  /URLSearchParams/.test(radar) && /layout=compact/.test(radar));
ok('★ 非法值回落到 cards（不信任外部输入）',
  /saved === 'compact' \? 'compact' : 'cards'/.test(radar));

/* ================================================================== */
section('5. 热度列：列表视图的核心价值');

ok('★ 有 rowHeat 函数', /function rowHeat\(it\)/.test(radar));
ok('★ 仓库用星数', /it\.kind === 'repo' && it\.stars/.test(radar));
ok('★ 文章用 HN 分数', /it\.points/.test(radar));
ok('★ 热度列右对齐 + 等宽数字（才能横向比较）',
  /\.row-heat \{[\s\S]{0,300}text-align: right/.test(css)
  && /\.row-heat \{[\s\S]{0,300}font-variant-numeric: tabular-nums/.test(css));
// Round 14 改了这里：原来无热度时显示「—」占位，评审指出那一列
// 破折号在演示时读作「数据加载失败」（103 条里 54 条没热度 = 一半是破折号）。
// 现在改成留空 + 整期都没热度时收起整列。断言跟着新设计走。
ok('★ 没有热度时留空，不再显示「—」破折号',
  !/rowHeat\(it\) \|\| '—'/.test(radar) && /class="row-heat"[^>]*>\{\{ rowHeat\(it\) \}\}<\/span>/.test(radar));
ok('★ 整期无热度时收起整列（no-heat class）',
  /'no-heat': !hasAnyHeat/.test(radar) && /\.rows\.no-heat \.row-heat \{ display: none; \}/.test(css));

/* ================================================================== */
section('6. 可访问性：动效和焦点');

ok('★ 行入场动画尊重 reduced-motion',
  /prefers-reduced-motion: reduce[\s\S]{0,200}\.row-item \{ animation: none/.test(css));
ok('★ 列表行有可见焦点样式', /\.row-item:focus-visible \{/.test(css));
// 动作按钮默认隐藏，但键盘聚焦时必须显形，否则键盘用户点不到
ok('★ 动作按钮 hover 和 focus-within 都显形',
  /\.row-item:hover \.row-actions,\s*\n?\.row-item:focus-within \.row-actions/.test(css));
// 用 visibility 而不是 display，Tab 顺序才不变
ok('★ 用 visibility 隐藏（display 会把元素移出 Tab 顺序）',
  /\.row-actions \{[\s\S]{0,300}visibility: hidden/.test(css)
  && !/\.row-actions \{[\s\S]{0,300}display: none/.test(css));
ok('★ 窄屏时动作按钮常驻（触屏没有 hover）',
  /max-width: 720px[\s\S]{0,300}\.row-actions \{ visibility: visible/.test(css));

/* ================================================================== */
section('7. 演示级细节');

ok('★ 详情抽屉遮罩有毛玻璃（层次感）',
  /\.drawer-mask \{[\s\S]{0,300}backdrop-filter/.test(css));
ok('★ 抽屉有入场动画', /@keyframes slideLeft/.test(css));
ok('★ 抽屉小标题不再用宽字距（那是模板味）',
  !/\.drawer-body h4 \{[\s\S]{0,300}letter-spacing: \.06em/.test(css));

/* ================================================================== */
section('8. 摘要预览与演示模式');

ok('★ 列表行有摘要预览元素', /class="row-preview"/.test(radar));
// 普通模式下浮层必须绝对定位，否则会撑开行高，破坏列表的可比较性
ok('★ 浮层用绝对定位（不参与布局，不撑行高）',
  /\.row-preview \{[\s\S]{0,300}position: absolute/.test(css));
ok('★ 浮层不挡点击（pointer-events: none）',
  /\.row-preview \{[\s\S]{0,600}pointer-events: none/.test(css));
// 触屏没有 hover，浮层会永远挂着或闪
ok('★ 无指针设备时不显示浮层',
  /@media \(hover: none\) \{[\s\S]{0,120}\.row-preview \{ display: none/.test(css));

// 演示模式：?preview=on 时摘要常显
ok('★ 支持 ?preview=on 演示模式', /preview.*===.*'on'|get\('preview'\)/.test(radar));
ok('★ 演示模式用容器类控制（不是给每行加类）',
  /rows-pinned/.test(radar) && /\.rows-pinned \.row-item \{/.test(css));
// 这条是踩坑后的教训：演示模式第一版用 flex + order 让摘要换行，
// 结果要么把标题挤到 100px、要么行内留巨大空隙。改成 grid 才稳。
ok('★ 演示模式用 grid 两行布局（flex 换行会留空隙）',
  /\.rows-pinned \.row-item \{[\s\S]{0,200}display: grid/.test(css)
  && /\.rows-pinned \.row-item \{[\s\S]{0,300}grid-template-rows: \d+px auto/.test(css));
ok('★ 演示模式第一行固定高度（标题行不被摘要拉伸）',
  /grid-template-rows: \d+px auto/.test(css));

/* ================================================================== */
section('9. 详情抽屉');

ok('★ 抽屉有领域色带（和卡片/列表同源）',
  /\.drawer \{[\s\S]{0,300}border-left: 4px solid var\(--mod-color/.test(css));
ok('★ 标题可点开原文（详情里最常做的动作）',
  /class="drawer-title"[\s\S]{0,200}<a :href="detail\.url"/.test(radar));
ok('★ 热度信号提到正文上面', /class="drawer-stats"/.test(radar));
// 没有热度数据时整条不渲染，否则会留一条空白横线
ok('★ 没有热度数据时不渲染热度条（避免空白横线）',
  /v-if="hasStats\(detail\)"/.test(radar));
ok('★ 时间做了格式化（不显示 ISO 原串）',
  /function fmtTime\(v\)/.test(radar) && /fmtTime\(detail\.publishedAt\)/.test(radar));
ok('★ 动作区不再被 margin-top:auto 推到底部（内容少时中间不留空白）',
  !/\.drawer-actions \{[\s\S]{0,200}margin-top: auto/.test(css));

/* ================================================================== */
section('10. hash 路由不能被 query 参数打乱');

const app = fs.readFileSync(path.join(ROOT, 'web', 'src', 'App.vue'), 'utf8');
// 这条是实测踩到的：加了 ?layout=compact 之后 tabFromHash 拿整段 hash 比对
// VALID_TABS 不匹配，跳回默认页，参数等于白加。
ok('★ tabFromHash 先切掉 query 再比对',
  /split\('\?'\)\[0\]/.test(app),
  'tabFromHash 没处理 query');

// 这条是更严重的：watch(items) 放在 items 定义之前 → TDZ → 整个组件白屏。
// 白屏不会在控制台显眼处报错，只能靠断言守住声明顺序。
const watchIdx = radar.indexOf('watch(items,');
const itemsIdx = radar.indexOf('const items = computed(');
ok('前置：能找到 watch(items) 和 items 定义', watchIdx > 0 && itemsIdx > 0);
ok('★ watch(items) 必须在 items 定义之后（否则 TDZ 白屏）',
  watchIdx > itemsIdx,
  'watch 在 ' + watchIdx + '，items 在 ' + itemsIdx);
const detailIdx = radar.indexOf('const detail = ref(null)');
ok('★ autoOpen 的 watch 也要在 detail 之后',
  watchIdx > detailIdx, 'watch 在 ' + watchIdx + '，detail 在 ' + detailIdx);

/* ================================================================== */
section('11. 日报 → 雷达页 的跳转链路');

const digestVue = fs.readFileSync(path.join(ROOT, 'web', 'src', 'components', 'DigestView.vue'), 'utf8');

// 评审指出的死胡同：日报每节只展示 5 条，告诉用户「还有 11 条」却不给入口。
ok('★ 「还有 N 条」是可点链接（不是死胡同）',
  /class="dg-sec-more"[\s\S]{0,300}<a|:href="'#radar\?module='/.test(digestVue)
  && /:href="'#radar\?module='/.test(digestVue),
  '没找到跳转链接');
ok('★ 跳转带上领域参数', /'#radar\?module=' \+ encodeURIComponent\(sec\.domain\)/.test(digestVue));

// 雷达页要能读这个参数，否则跳过去还是全量列表，等于没筛。
//
// 断言必须锁住「函数被真正调用」，只检查函数存在是不够的——
// 变异测试抓到过：把 `ref(initialModules())` 改回 `ref([])` 时，
// initialModules 函数本身还在，只查存在性的断言照样通过（假绿）。
ok('★ 雷达页能读 ?module= 预选领域',
  /function initialModules\(\)/.test(radar) && /q\.get\('module'\)/.test(radar)
  && /const activeModules = ref\(initialModules\(\)\)/.test(radar),
  '函数存在但没被 activeModules 调用');

// 元信息重复：why 里写了来源名，下面又挂一个来源标签
ok('★ why 已含来源名时不再重复显示来源',
  /function whyHasSource\(it\)/.test(digestVue) && /!whyHasSource\(it\)/.test(digestVue));

// 右侧标签和领域名/语言重复（实测 AI 领域出现「AI MCP」）
ok('★ 列表右侧标签去掉和领域名重复的',
  /function sideTags\(it\)/.test(radar) && /t === mod/.test(radar));
ok('★ 列表右侧标签去掉和语言重复的',
  /t === lang/.test(radar));

/* ================================================================== */
section('12. 按独立评审意见修正（第二轮）');

// 评审逐条提的问题，这里锁住「修了没有」。
// 注意：评审有些判断是错的（说收藏星标对比度 1.67:1，实测 5.03:1），
// 所以下面每条都自己核实过再写断言，不盲从。

// (1) 日报标题旁的「本日报由规则生成（未配置 AI）」和顶栏「AI 智能采集」正面矛盾
ok('★ 规则生成时不再挂「未配置 AI」徽章（和 AI 按钮矛盾）',
  !/本日报由规则生成/.test(digestVue) || !/byLabel }}<\/span>/.test(digestVue));
ok('★ 只有 AI 生成时才标', /v-if="isAi" class="badge accent">AI 生成/.test(digestVue));

// (2) 同一组三个数字隔 30px 说两遍
ok('★ 统计数字不再重复（元信息条不显示 statsLine）',
  !/<span>\{\{ statsLine \}\}<\/span>/.test(digestVue),
  '元信息条还在显示 statsLine');

// (3) 「重点」太多等于没重点：points>=400 就判 top，导致整节全红
const curate = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'curate.js'), 'utf8');
ok('★ 「高热度」阈值不再是 400（那样整节全是重点）',
  !/points >= 400\) \{ signals\.push\('高热度'\)/.test(curate));
ok('★ 阈值提到 900 且 400 降为 high', /points >= 900/.test(curate) && /points >= 400\) \{ signals\.push\('热度较高'\)/.test(curate));

// (4) 列表右侧 52% 空白
ok('★ 宽屏时列表右侧用摘要填充空白', /row-side-summary/.test(radar) && /\.row-side-summary \{/.test(css));

// (5) 摘要开头的源站样板前缀（「IT之家 12 月 15 日消息，」）吃掉唯一一行
//
// 断言必须验证**剥离效果**，不能只查函数存在——
// 变异测试抓到过：把 replace 的第二个参数改成 raw 时，
// stripBoiler 函数和它的正则都还在，只查存在性的断言照样通过（假绿）。
// 这里直接把函数抠出来在 Node 里跑真实输入。
ok('★ 剥掉摘要的源站样板前缀', /function stripBoiler\(it\)/.test(radar));
ok('★ 样板正则覆盖「源名 + 月日 + 消息，」', /月\\s\*\\d\{1,2\}\\s\*日/.test(radar));

const stripSrc = (function () {
  const i = radar.indexOf('function stripBoiler(it)');
  if (i === -1) return '';
  // 从函数开头截到下一个顶层 function
  const rest = radar.slice(i);
  const end = rest.indexOf('\nfunction ', 10);
  return end === -1 ? rest.slice(0, 2000) : rest.slice(0, end);
})();
ok('前置：能截出 stripBoiler 函数体', stripSrc.length > 100, String(stripSrc.length));

// 用真实样板前缀跑一遍：剥离后不能还带着「IT之家 … 日消息，」
const boilerCases = [
  ['IT之家 12 月 15 日消息，小米 REDMI Pad 3 平板官宣将于 12 月 18 日 10:00 上市，主打大屏长续航。', '小米'],
  ['IT之家 12 月 15 日消息:苹果今日宣布 iCloud+ 订阅服务新增功能。', '苹果'],
  ['据 TechCrunch 报道，这家公司完成了新一轮融资。', '这家公司'],
];
if (stripSrc) {
  // 用 Function 构造一个只依赖 summaryOf 的版本，把函数跑起来
  const fnBody = stripSrc.replace('function stripBoiler(it)', 'function stripBoiler(it)');
  const factory = new Function('summaryOf', fnBody + '\nreturn stripBoiler;');
  const run = factory(function (it) { return it.summaryZh || it.summary || ''; });
  let allOk = true;
  const details = [];
  for (const [input, mustContain] of boilerCases) {
    const out = run({ summaryZh: input });
    const stillHasBoiler = /日消息[，,：:]/.test(out) || /^据.*报道[，,]/.test(out);
    const hasContent = out.indexOf(mustContain) !== -1;
    if (stillHasBoiler || !hasContent) allOk = false;
    details.push('「' + out.slice(0, 24) + '…」');
  }
  ok('★ stripBoiler 真的剥掉了样板前缀（跑真实输入验证）', allOk, details.join(' | '));
} else {
  ok('★ stripBoiler 真的剥掉了样板前缀（跑真实输入验证）', false, '截不出函数体');
}

// (6) 不能有重复的 row-preview 元素（我加代码时误加过一个）
const previewCount = (radar.match(/class="row-preview"/g) || []).length;
ok('★ 列表行只有一个摘要预览元素', previewCount === 1, '找到 ' + previewCount + ' 个');

// (7) 即便阈值提了，某些日期 HN 会同时冒出多条 900+，
//     那一节又会全红。所以渲染层还要按排序位置再收一次口。
const digestLib = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'digest.js'), 'utf8');
ok('★ 日报每节最多 2 条重点（渲染层兜底）',
  /TOP_PER_SECTION = 2/.test(digestLib) && /topSeen > TOP_PER_SECTION/.test(digestLib));

// 用真实当期日报验证这条约束真的生效（不是只写了常量）
const digestDir = path.join(ROOT, 'data', 'digest');
if (fs.existsSync(digestDir)) {
  const files = fs.readdirSync(digestDir).filter(function (f) { return f.endsWith('.json'); }).sort();
  if (files.length) {
    const raw = JSON.parse(fs.readFileSync(path.join(digestDir, files[files.length - 1]), 'utf8'));
    const g = raw.digest || raw;
    const secs = g.sections || [];
    ok('前置：真实日报有章节', secs.length > 0, String(secs.length));
    let maxTop = 0;
    let totalTop = 0;
    let totalItems = 0;
    for (const s of secs) {
      const items = s.items || [];
      const tops = items.filter(function (x) { return x.level === 'top'; }).length;
      maxTop = Math.max(maxTop, tops);
      totalTop += tops;
      totalItems += items.length;
    }
    ok('★ 真实日报里每节重点 ≤ 2 条', maxTop <= 2, '单节最多 ' + maxTop + ' 条');
    ok('★ 真实日报里重点占比 < 30%（重点太多等于没重点）',
      totalItems > 0 && totalTop / totalItems < 0.3,
      totalTop + '/' + totalItems + ' = ' + (totalItems ? Math.round(totalTop / totalItems * 100) : 0) + '%');
  }
}

/* ================================================================== */
console.log('\n' + '─'.repeat(60));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
  process.exitCode = 1;
}

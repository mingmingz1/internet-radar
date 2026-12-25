<script setup>
import { ref, computed, onMounted, onUnmounted, watch, provide, nextTick } from 'vue';
import { api, watchJob } from './api.js';
import { setModuleTheme } from './theme.js';
import RadarView from './components/RadarView.vue';
import DigestView from './components/DigestView.vue';
import NewsView from './components/NewsView.vue';
import InstalledView from './components/InstalledView.vue';
import JobsView from './components/JobsView.vue';
import SettingsView from './components/SettingsView.vue';
import AboutView from './components/AboutView.vue';
import WorkbenchView from './components/WorkbenchView.vue';
import AppIcon from './components/AppIcon.vue';
import CommandPalette from './components/CommandPalette.vue';

const VALID_TABS = ['workbench', 'radar', 'digest', 'news', 'installed', 'jobs', 'settings', 'about'];
/**
 * 从 hash 里取页签名。
 *
 * 必须先把 query 部分切掉：雷达页支持 `#radar?layout=compact&preview=on`
 * 这类参数，直接拿整段 hash 去比对 VALID_TABS 会不匹配，
 * 导致「带参数进来就跳回默认页」——参数白加了。
 */
function tabFromHash() {
  const h = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  // 曾经存在的 #media 直接回落到默认页，避免旧书签打开空白
  return VALID_TABS.indexOf(h) !== -1 ? h : 'radar';
}
const tab = ref(tabFromHash());

/**
 * 导航分两组：内容页与工具页。
 *
 * 之前 6 个页签平铺在一个胶囊里，但产品其实只有两类东西：
 *   内容页 —— 雷达（搜索结果）、日报、时间线：用户每天来看的
 *   工具页 —— 已安装、任务、设置：偶尔配置才用的
 * 平铺的结果是「已安装」和「设置」和「今日日报」长得一样重，
 * 用户每次都要在 6 个等权选项里找那 3 个真正想看的。
 * 现在内容页在左、工具页在右且弱化，扫一眼就知道该点哪。
 */
const CONTENT_TABS = [
  { id: 'workbench', label: '我的工作台', icon: 'workbench' },
  { id: 'radar', label: '今日雷达', icon: 'radar' },
  { id: 'digest', label: '今日日报', icon: 'digest' },
  { id: 'news', label: '时间线', icon: 'timeline' }
];
const TOOL_TABS = [
  { id: 'installed', label: '已安装', icon: 'installed' },
  { id: 'jobs', label: '任务', icon: 'jobs' },
  { id: 'settings', label: '设置', icon: 'settings' },
  { id: 'about', label: '关于', icon: 'about' }
];
const tabs = CONTENT_TABS.concat(TOOL_TABS);

/**
 * macOS 外壳状态：侧栏折叠 + Spotlight 命令面板。
 * 折叠状态写 localStorage，下次打开保持；读不到就用默认展开。
 */
const sidebarCollapsed = ref(false);
try { sidebarCollapsed.value = localStorage.getItem('radar.sidebarCollapsed') === '1'; } catch (e) { /* 忽略 */ }
function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try { localStorage.setItem('radar.sidebarCollapsed', sidebarCollapsed.value ? '1' : '0'); } catch (e) { /* 忽略 */ }
}

const paletteOpen = ref(false);
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const hotkeyLabel = IS_MAC ? '⌘K' : 'Ctrl K';

const toasts = ref([]);
let seq = 0;
function toast(message, kind) {
  const id = ++seq;
  toasts.value.push({ id: id, message: message, kind: kind || 'info' });
  setTimeout(function () {
    toasts.value = toasts.value.filter(function (t) { return t.id !== id; });
  }, 4200);
}
provide('toast', toast);

const collecting = ref(false);
const collectLog = ref([]);
const collectJobId = ref('');
let closeCollectStream = null;
let collectTickTimer = null;
const collectPanelOpen = ref(false);
const collectCollapsed = ref(false);
const collectState = ref({ phase: 'idle', startedAt: 0, endedAt: 0, ok: false, error: '' });
const collectNow = ref(Date.now());
const collectElapsedSec = computed(function () {
  const st = collectState.value;
  if (!st.startedAt) return 0;
  const end = st.endedAt || collectNow.value;
  return Math.max(0, Math.round((end - st.startedAt) / 1000));
});
const collectElapsedLabel = computed(function () {
  const sec = collectElapsedSec.value;
  return sec < 60 ? (sec + ' 秒') : (Math.floor(sec / 60) + ' 分 ' + String(sec % 60).padStart(2, '0') + ' 秒');
});
const collectLatestMsg = computed(function () {
  for (let i = collectLog.value.length - 1; i >= 0; i--) {
    const m = collectLog.value[i] && collectLog.value[i].message;
    if (m && String(m).trim()) return String(m).trim();
  }
  return '正在准备采集进程…';
});
const collectRecentLogs = computed(function () { return collectLog.value.slice(-8); });
function stopCollectTicker() {
  if (collectTickTimer) { clearInterval(collectTickTimer); collectTickTimer = null; }
}
async function cancelCollectTask() {
  try {
    await api.cancelCollect();
    toast('已请求取消采集任务', 'info');
  } catch (e) { toast('取消失败：' + e.message, 'err'); }
}
const refreshKey = ref(0);

function bump() { refreshKey.value++; }
provide('bump', bump);
provide('refreshKey', refreshKey);

/* 全站展示模式：列表（list） / 图谱（graph），一次切换，所有内容页同步生效。
   存在 localStorage，刷新保持；通过 provide 注入给各页面。 */
const displayMode = ref(function () {
  try { return localStorage.getItem('radar.displayMode') === 'graph' ? 'graph' : 'list'; }
  catch (e) { return 'list'; }
}());
function setDisplayMode(v) {
  displayMode.value = v === 'graph' ? 'graph' : 'list';
  try { localStorage.setItem('radar.displayMode', displayMode.value); } catch (e) {}
}
provide('displayMode', displayMode);
provide('setDisplayMode', setDisplayMode);

const aiOn = ref(false);

/* ---------- 工作台偏好：主题色 / 下班倒计时 ---------- */
const wbSettings = ref(null);
const THEME_IDS = ['vermilion', 'ink', 'cobalt', 'forest'];
const LEGACY_THEME_MAP = { teal: 'forest', amber: 'vermilion', indigo: 'cobalt', rose: 'vermilion' };

function applyTheme(theme) {
  const mapped = LEGACY_THEME_MAP[theme] || theme;
  const id = THEME_IDS.indexOf(mapped) !== -1 ? mapped : 'forest';
  document.documentElement.setAttribute('data-theme', id);
  try { localStorage.setItem('radar.theme', id); } catch (e) { /* 忽略 */ }
}
function onWbSettings(s) {
  wbSettings.value = s;
  // 用户在「偏好设置」里显式改过主题才跟随 workbench.json；
  // 默认 theme='vermilion' 不把全站从青绿强行染成朱红
  if (s && s.theme && s.theme !== 'vermilion') applyTheme(s.theme);
}

function toMin(s) {
  const p = String(s || '').split(':').map(Number);
  return p.length === 2 ? p[0] * 60 + p[1] : 0;
}
const wbMinutesToLeave = computed(function () {
  const s = wbSettings.value;
  if (!s || !s.showCountdown) return -1;
  if ((s.workdays || []).indexOf(now.value.getDay()) === -1) return -1;
  const cur = now.value.getHours() * 60 + now.value.getMinutes();
  const end = toMin(s.workEnd);
  return cur >= toMin(s.workStart) && cur <= end ? end - cur : -1;
});
const wbIsOffWork = computed(function () {
  const s = wbSettings.value;
  if (!s) return false;
  const cur = now.value.getHours() * 60 + now.value.getMinutes();
  return cur > toMin(s.workEnd) || (s.workdays || []).indexOf(now.value.getDay()) === -1;
});
const topCountdown = computed(function () {
  const s = wbSettings.value;
  if (!s || !s.showCountdown) return '';
  if ((s.workdays || []).indexOf(now.value.getDay()) === -1) return '休息日';
  const cur = now.value.getHours() * 60 + now.value.getMinutes();
  if (cur < toMin(s.workStart)) return '上班前';
  if (cur > toMin(s.workEnd)) return '已下班';
  const m = wbMinutesToLeave.value;
  return '下班 ' + Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0') + 'm';
});

async function loadWbSettings() {
  try {
    const r = await api.workbench();
    if (r && r.workbench) onWbSettings(r.workbench.settings);
  } catch (e) { /* 工作台不可用时不影响雷达 */ }
}

async function loadAiFlag() {
  try { const r = await api.getAi(); aiOn.value = !!r.enabled && !!r.hasKey; } catch (e) { aiOn.value = false; }
}

// AI 智能采集：先让用户填一句方向提示
const showAiDialog = ref(false);
const aiPrompt = ref('');

function openAiCollect() {
  if (collecting.value) return;
  aiPrompt.value = '';
  showAiDialog.value = true;
}

async function confirmAiCollect() {
  const p = aiPrompt.value.trim();
  showAiDialog.value = false;
  await startCollect('ai', p);
}

/**
 * 两种采集方式，对应界面上两个按钮：
 *   local → 本地化采集：内置查询 + 机翻，零 AI 成本
 *   ai    → AI 智能采集：用配置的 Key 策划关键词 + 写中文摘要
 */
async function startCollect(mode, prompt) {
  if (collecting.value) return;
  collecting.value = true;
  collectLog.value = [];
  collectState.value = { phase: 'running', startedAt: Date.now(), endedAt: 0, ok: false, error: '' };
  collectPanelOpen.value = true;
  collectCollapsed.value = false;
  collectNow.value = Date.now();
  stopCollectTicker();
  collectTickTimer = setInterval(function () { collectNow.value = Date.now(); }, 1000);
  const m = mode === 'ai' ? 'ai' : 'local';
  try {
    const r = await api.collect({ mode: m, prompt: prompt || '' });
    collectJobId.value = r.jobId || '';
    toast('已开始采集，右下角可查看实时进度', 'ok');
    closeCollectStream = watchJob(r.jobId, function (e) {
      collectLog.value.push(e);
      if (collectLog.value.length > 200) collectLog.value.shift();
    }, function (res) {
      collecting.value = false;
      stopCollectTicker();
      const ok = !!(res && res.ok);
      collectState.value = {
        phase: ok ? 'done' : 'error',
        startedAt: collectState.value.startedAt,
        endedAt: Date.now(),
        ok: ok,
        error: ok ? '' : ((res && res.error) || '未知错误')
      };
      bump();
      toast(ok ? '采集完成，日报已更新' : ('采集结束：' + ((res && res.error) || '未完成')), ok ? 'ok' : 'err');
    });
  } catch (e) {
    collecting.value = false;
    stopCollectTicker();
    collectPanelOpen.value = false;
    collectState.value = { phase: 'error', startedAt: 0, endedAt: 0, ok: false, error: e.message };
    toast(e.message, 'err');
  }
}

const online = ref(true);   // 乐观初始值，避免首屏误报离线
const probing = ref(false);

async function probeHealth() {
  if (probing.value) return;
  probing.value = true;
  try {
    await api.health();
    online.value = true;
  } catch (e) {
    online.value = false;
  } finally {
    probing.value = false;
  }
}
const stats = ref(null);
const now = ref(new Date());
setInterval(function () { now.value = new Date(); }, 30000);

/**
 * 滚动感知：顶栏本来就在 flex 布局里固定（body overflow:hidden，
 * 只有 .main 在滚），所以不需要 position:sticky。
 * 这里只在滚动超过 12px 时给顶栏加一道更实的分隔线——
 * 让「内容在下面动、顶栏钉在上面」这个层次被感知到，
 * 而不是每滚动一像素就做视觉变化（那会晕）。
 */
const hasScrolled = ref(false);
function onMainScroll(e) {
  const v = (e && e.target && e.target.scrollTop) || 0;
  const next = v > 12;
  if (next !== hasScrolled.value) hasScrolled.value = next;
}

const clock = computed(function () {
  const d = now.value;
  const p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getHours()) + ':' + p(d.getMinutes());
});

const dateLabel = computed(function () {
  const d = now.value;
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + wd;
});

/**
 * Spotlight 命令表：页面跳转 + 常用动作。
 * 所有命令都复用现有函数，不额外引入行为分支。
 */
const paletteCommands = computed(function () {
  const hints = {
    workbench: '待办日程、汇报素材、便签与办公小工具',
    radar: '查看今日收录、筛选、关注命中与一键安装',
    digest: '一页读完当天重点，一键复制发群或导出',
    news: '外部热点与历史时间线',
    installed: '管理从 GitHub 安装的开源小工具',
    jobs: '查看采集与安装任务记录',
    settings: '配置领域、资讯源、关键词与 AI',
    about: '三分钟上手、快捷键、数据隐私与常见问题'
  };
  const navCommands = tabs.map(function (t) {
    return {
      id: t.id,
      label: t.label,
      hint: hints[t.id] || '',
      icon: t.icon,
      group: CONTENT_TABS.some(function (x) { return x.id === t.id; }) ? '内容' : '工具',
      keywords: t.id + ' ' + t.label
    };
  });
  return navCommands.concat([
    {
      id: 'collect-local',
      label: '本地化采集',
      hint: '只用内置查询 + 机翻，零 AI 成本',
      icon: 'collect',
      group: '操作',
      keywords: 'local collect 采集 更新 刷新'
    },
    {
      id: 'collect-ai',
      label: 'AI 智能采集',
      hint: '用模型策划关键词并写中文摘要',
      icon: 'sparkle',
      group: '操作',
      keywords: 'ai 智能 采集 更新'
    },
    {
      id: 'toggle-sidebar',
      label: sidebarCollapsed.value ? '展开侧栏' : '收起侧栏',
      hint: '切换左侧导航的显示宽度',
      icon: 'sidebar',
      group: '界面',
      keywords: 'sidebar 侧栏 折叠 展开'
    },
    {
      id: 'refresh',
      label: '重新加载数据',
      hint: '重新拉取当前页数据与概览',
      icon: 'collect',
      group: '操作',
      keywords: 'refresh reload 重新加载 刷新'
    },
    {
      id: 'cycle-theme',
      label: '换个点缀色',
      hint: '信号朱红 / 纯墨黑 / 钴蓝 / 深林绿',
      icon: 'sparkle',
      group: '外观',
      keywords: 'theme 主题 换肤 颜色 点缀'
    },
    {
      id: 'agent-daily',
      label: '复制 Agent 晨间口令',
      hint: '让 Agent 通过 MCP 跑采集 + 日报 + 打开工作台，零本机 Key',
      icon: 'sparkle',
      group: '操作',
      keywords: 'agent mcp 每日 晨间 采集 口令 一键 自动'
    }
  ]);
});

function runPaletteCommand(id) {
  if (id === 'collect-local') { startCollect('local'); return; }
  if (id === 'collect-ai') { openAiCollect(); return; }
  if (id === 'toggle-sidebar') { toggleSidebar(); return; }
  if (id === 'refresh') { bump(); toast('已重新加载数据', 'ok'); return; }
  if (id === 'cycle-theme') {
    const cur = wbSettings.value && wbSettings.value.theme ? wbSettings.value.theme : 'teal';
    const next = THEME_IDS[(THEME_IDS.indexOf(cur) + 1) % THEME_IDS.length];
    applyTheme(next);
    if (wbSettings.value) wbSettings.value.theme = next;
    api.workbench().then(function (r) {
      if (!r || !r.workbench) return;
      r.workbench.settings.theme = next;
      return api.saveWorkbench(r.workbench);
    }).catch(function () { /* 忽略 */ });
    toast('主题已切换', 'ok');
    return;
  }
  if (id === 'agent-daily') {
    const prompt = '跑一遍今天的互联网雷达：先用 radar_daily_routine 看新鲜度，必要时 radar_collect 采集（MCP 模式不花我的 API Key），再 radar_digest_generate 生成日报，挑 3-5 条重点讲给我，最后 radar_open_workbench 打开工作台。';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(prompt).then(function () {
        toast('口令已复制，粘贴给你的 Agent 就行', 'ok');
      }).catch(function () { toast('复制失败，请到「我的工作台」手动复制', 'err'); });
    } else toast('请到「我的工作台 → Agent 每日开机流程」复制口令', 'ok');
    return;
  }
  if (VALID_TABS.indexOf(id) !== -1) tab.value = id;
}


function onGlobalKeydown(e) {
  if (showAiDialog.value) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    paletteOpen.value = !paletteOpen.value;
  }
}

async function loadStats() {
  try { stats.value = await api.stats(); } catch (e) { /* 概览失败不打扰用户 */ }
}

let healthTimer = null;

/**
 * 领域主题色：从 /api/domains 读用户配置的颜色。
 * 读不到就保持 theme.js 里的内置 8 色兜底，界面不会变灰也不会报错。
 * 这是 Round 1 唯一的「前端接线」——领域管理界面下一轮做。
 */
async function loadDomainTheme() {
  try {
    const r = await api.domains();
    setModuleTheme(r);
    bump(); // 颜色变化后让各视图重算样式
  } catch (e) { /* 接口不可用时用内置色兜底 */ }
}

onMounted(async function () {
  try {
    const saved = localStorage.getItem('radar.theme') || 'forest';
    applyTheme(saved);
  } catch (e) { applyTheme('forest'); }
  loadWbSettings();
  await probeHealth();
  await loadDomainTheme();
  await loadAiFlag();
  // 每 30 秒复查，服务恢复后指示灯自动变绿
  healthTimer = setInterval(probeHealth, 30000);
  await loadStats();
});

/**
 * macOS 侧栏选中态：用一块独立的高亮滑块在菜单项之间平滑滑动，
 * 而不是每个按钮各自闪一下背景。位置由真实 DOM 测量，折叠/缩放后自动重算。
 */
const asideEl = ref(null);
const sidebarIndicatorStyle = ref({ opacity: 0 });
const sidebarIndicatorReady = ref(false);
let indicatorRaf = 0;

function measureSidebarIndicator() {
  const aside = asideEl.value;
  if (!aside) { sidebarIndicatorStyle.value = { opacity: 0 }; return; }
  const btn = aside.querySelector('.sidebar-item.active');
  if (!btn) { sidebarIndicatorStyle.value = { opacity: 0 }; return; }
  const ar = aside.getBoundingClientRect();
  const br = btn.getBoundingClientRect();
  sidebarIndicatorStyle.value = {
    opacity: 1,
    top: (br.top - ar.top + aside.scrollTop) + 'px',
    left: (br.left - ar.left + aside.scrollLeft) + 'px',
    width: br.width + 'px',
    height: br.height + 'px'
  };
  if (!sidebarIndicatorReady.value) {
    requestAnimationFrame(function () { sidebarIndicatorReady.value = true; });
  }
}

function scheduleMeasureSidebar() {
  if (indicatorRaf) cancelAnimationFrame(indicatorRaf);
  indicatorRaf = requestAnimationFrame(function () {
    indicatorRaf = 0;
    measureSidebarIndicator();
  });
}

watch(tab, function () {
  // flush: 'post' 确保 active 类已落到 DOM 上再量位置；再补一次兜底字体/布局微调
  scheduleMeasureSidebar();
  setTimeout(scheduleMeasureSidebar, 420);
}, { flush: 'post' });
watch(sidebarCollapsed, function () {
  scheduleMeasureSidebar();
  setTimeout(scheduleMeasureSidebar, 340);
}, { flush: 'post' });

/**
 * Apple 官网卡片的鼠标跟随微光：只写 CSS 变量，不触发 Vue 重渲染。
 * 覆盖概览、卡片、日报与时间线卡片；触屏设备直接跳过。
 */
const GLOW_SELECTOR = '.card, .feature-card, .insight, .ah-card, .ah-sec-card, .ov-item';
function onMainPointerMove(e) {
  if (e.pointerType && e.pointerType !== 'mouse') return;
  const el = e.target && e.target.closest ? e.target.closest(GLOW_SELECTOR) : null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  el.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100).toFixed(1) + '%');
  el.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100).toFixed(1) + '%');
}

// 生命周期钩子必须在 setup 同步阶段注册：
// 放进 async onMounted 里 await 之后调用会拿不到当前组件实例。
onMounted(function () {
  window.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('resize', scheduleMeasureSidebar);
  nextTick(scheduleMeasureSidebar);
  setTimeout(scheduleMeasureSidebar, 180);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleMeasureSidebar).catch(function () { /* 忽略 */ });
  }
});
onUnmounted(function () {
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('resize', scheduleMeasureSidebar);
  if (indicatorRaf) cancelAnimationFrame(indicatorRaf);
  if (healthTimer) clearInterval(healthTimer);
  stopCollectTicker();
  if (closeCollectStream) closeCollectStream();
});

watch(refreshKey, loadStats);

/**
 * 每个页签记住自己的滚动位置。
 *
 * 这是「丝滑」最关键的一条：来回在「今日雷达（滚到第 80 条）」和
 * 「今日日报」之间切换时，不该每次都被弹回顶部。人的阅读是连续的，
 * 换页再回来还要重新滚 80 行，是最消耗耐心的一种「重新开始」。
 *
 * 实现：v-show 的页面不卸载，DOM 一直在，但 .main 是**共用**的滚动容器——
 * 切页时它的 scrollTop 会因为内容高度变化被浏览器重新钳制，
 * 表现就是「位置乱掉」。这里显式存 / 显式恢复，把行为变成确定的。
 */
const scrollMemory = ref({});

function saveScroll(id) {
  const main = document.querySelector('.main');
  if (!main || !id) return;
  scrollMemory.value = Object.assign({}, scrollMemory.value, { [id]: main.scrollTop });
}

/**
 * 恢复滚动位置。
 *
 * 为什么不能只设一次：
 *   切页会 bump() → 各页组件重新拉数据 → 内容高度变化 → 浏览器把
 *   scrollTop 钳回合法范围（内容变短时直接归零）。
 *   所以要「先设一次，再在数据落定后补一次」。
 */
function restoreScroll(id) {
  const main = document.querySelector('.main');
  if (!main) return;
  const y = scrollMemory.value[id] || 0;
  if (!y) return;
  const apply = function () { main.scrollTop = y; };
  requestAnimationFrame(apply);
  // 数据重新加载完成、DOM 高度稳定后再补一次
  setTimeout(apply, 120);
  setTimeout(apply, 400);
}

watch(tab, function (v, old) {
  // 注意：watch 回调里 tab.value 已经是**新**值了。
  // 保存旧页面的位置必须用 old，用 tab.value 会把旧位置存到新页签名下——
  // 表现就是「切回来位置永远是 0」。
  if (old) saveScroll(old);
  // 同步到地址栏，便于直接打开某个页签
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  bump();
  loadStats();
  restoreScroll(v);
});

// 浏览器前进/后退时同步页签
window.addEventListener('hashchange', function () {
  const t = tabFromHash();
  if (t !== tab.value) tab.value = t;
});
</script>

<template>
  <div class="app" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <header class="topbar" :class="{ scrolled: hasScrolled }">
      <!-- 采集进度线：用户点了「采集」后最需要知道「它在动」。
           原来只有按钮文字变成「采集中…」和一个日志面板，
           但日志面板在页面底部，用户看不到。
           这里给一条贴着顶栏下沿的极细进度线——不是营销页的跑马灯字幕，
           是真实反映后台任务的 indeterminate 进度指示（Linear/Vercel 的做法）。 -->
      <div v-if="collecting" class="collect-progress" role="progressbar" aria-label="正在采集">
        <span class="collect-progress-bar"></span>
      </div>
      <div class="brand">
        <span class="dot"><AppIcon name="radar" :size="15" /></span>
        <span class="brand-name">互联网雷达</span>
      </div>
      <div class="spacer"></div>
      <!-- 全站展示模式：列表 / 图谱，一处切换，雷达 / 日报 / 时间线同步 -->
      <div class="display-mode-switch" role="group" aria-label="切换展示模式">
        <button
          :class="{ on: displayMode === 'list' }"
          :aria-pressed="displayMode === 'list'"
          title="列表模式：规格化条目列表，线性阅读与筛选"
          @click="setDisplayMode('list')"
        ><AppIcon name="table" :size="14" /><span>列表</span></button>
        <button
          :class="{ on: displayMode === 'graph' }"
          :aria-pressed="displayMode === 'graph'"
          title="图谱模式：按领域星团与关联看全局"
          @click="setDisplayMode('graph')"
        ><AppIcon name="atlas" :size="14" /><span>图谱</span></button>
      </div>
      <button class="top-cmdk" @click="paletteOpen = true" title="搜索与快捷指令（Ctrl K）">
        <AppIcon name="search" :size="14" />
        <span class="top-cmdk-label">搜索 / 指令</span>
        <kbd>{{ hotkeyLabel }}</kbd>
      </button>
      <span v-if="topCountdown" class="wb-countdown" title="在「我的工作台 → 偏好设置」里设置上下班时间">{{ topCountdown }}</span>
      <span class="topbar-date">{{ dateLabel }}</span>
      <span class="clock">{{ clock }}</span>
      <!-- 在线状态：色点 + 文字。
           原来只有色点（绿/灰），靠颜色单独表意——色弱用户分不出，
           而且这违反 chart.md 里自己定的「所有色点都配文字」。
           文字用 sr-only 视觉隐藏但读屏可读，视觉上只留一个不占位的点，
           保持顶栏紧凑。 -->
      <span class="status-wrap" :class="online ? 'on' : 'off'" :title="online ? '服务在线' : '服务离线，正在重试…'">
        <span class="status-dot" aria-hidden="true"></span>
        <span class="sr-only">{{ online ? '服务在线' : '服务离线' }}</span>
      </span>
      <!-- 顶栏右侧：工具栏图标 + 唯一主要动作 -->
      <button
        class="toolbar-icon"
        :disabled="collecting"
        @click="startCollect('local')"
        title="本地化采集：只用内置查询 + 机翻，零 AI 成本"
      >
        <AppIcon name="collect" :size="16" />
      </button>
      <span class="toolbar-sep" aria-hidden="true"></span>
      <button class="primary" :disabled="collecting" @click="openAiCollect" title="用 AI 策划关键词、写中文摘要">
        <AppIcon name="sparkle" :size="15" />
        <span>{{ collecting ? '采集中…' : 'AI 智能采集' }}</span>
      </button>
    </header>

    <div class="app-body">
      <!-- Safari / macOS 侧栏：所有导航收进左侧，工具栏只留全局动作。
           图标 + 名称两组，选中项用 accent 色填充。
           内容从玻璃侧栏下方透过去，建立功能层与内容层的层次。 -->
      <aside ref="asideEl" class="app-sidebar" aria-label="主导航">
        <span
          class="sidebar-indicator"
          :class="{ ready: sidebarIndicatorReady }"
          :style="sidebarIndicatorStyle"
          aria-hidden="true"
        ></span>
        <div class="sidebar-group">
          <div class="sidebar-label">浏览</div>
          <button
            v-for="t in CONTENT_TABS"
            :key="t.id"
            class="sidebar-item"
            :class="{ active: tab === t.id }"
            :title="t.label"
            @click="tab = t.id"
          >
            <span class="sidebar-icon"><AppIcon :name="t.icon" :size="16" /></span>
            <span>{{ t.label }}</span>
          </button>
        </div>

        <div class="sidebar-group">
          <div class="sidebar-label">管理</div>
          <button
            v-for="t in TOOL_TABS"
            :key="t.id"
            class="sidebar-item"
            :class="{ active: tab === t.id }"
            :title="t.label"
            @click="tab = t.id"
          >
            <span class="sidebar-icon"><AppIcon :name="t.icon" :size="16" /></span>
            <span>{{ t.label }}</span>
          </button>
        </div>

        <div class="sidebar-foot">
          <span class="status-wrap" :class="online ? 'on' : 'off'">
            <span class="status-dot" aria-hidden="true"></span>
          </span>
          <span>{{ online ? '本地服务正常' : '本地服务离线' }}</span>
        </div>
      </aside>

      <main class="main" @scroll.passive="onMainScroll">
        <!-- 不要给 wrap 加 :key="tab"：切页会销毁重建所有子组件，
             状态和滚动位置全丢。v-show 不卸载组件，动画靠 CSS display 切换触发。 -->
        <div class="wrap">
        <WorkbenchView
          v-show="tab === 'workbench'"
          @settings="onWbSettings"
          @go="tab = $event"
        />
        <RadarView v-show="tab === 'radar'" :active="tab === 'radar'" :refresh-key="refreshKey" />
        <DigestView v-show="tab === 'digest'" :refresh-key="refreshKey" />
        <NewsView v-show="tab === 'news'" />
        <InstalledView v-show="tab === 'installed'" :refresh-key="refreshKey" />
        <JobsView v-show="tab === 'jobs'" :refresh-key="refreshKey" />
        <SettingsView v-show="tab === 'settings'" />
        <AboutView v-show="tab === 'about'" />
      </div>

      </main>
    </div>

    <div v-if="showAiDialog" class="modal-mask" role="dialog" aria-modal="true" aria-labelledby="ai-dialog-title" @click.self="showAiDialog = false" @keydown.esc="showAiDialog = false">
      <div class="modal" style="max-width:560px">
        <h3 id="ai-dialog-title">AI 智能采集</h3>
        <p class="hint" style="margin:0 0 14px">
          会先用你配置的 API Key 让模型策划搜索关键词，采集后再重写中文摘要。
        </p>
        <div class="field">
          <label>想重点找什么？（可选）</label>
          <textarea v-model="aiPrompt" rows="3" aria-label="本次采集想重点找的方向" placeholder="例如：帮用户找能替代 Acrobat 的 PDF 工具；或者 生活娱乐类的小工具"></textarea>
          <div class="hint">留空则完全由模型自由发挥。写一句方向提示，检索会更有针对性。</div>
        </div>
        <div class="actions">
          <button @click="showAiDialog = false">取消</button>
          <button class="primary" @click="confirmAiCollect">开始采集</button>
        </div>
      </div>
    </div>

    <!-- 采集实时进度：右下角固定悬浮，不再藏在页面底部；完成后保留供查看 -->
    <aside v-if="collectPanelOpen" class="cf-card" role="status" aria-label="采集进度">
      <div class="cf-head">
        <div class="cf-title-row">
          <span class="cf-dot" :class="collectState.phase"></span>
          <strong class="cf-title">
            {{ collecting ? '正在采集…' : (collectState.phase === 'done' ? '采集完成' : '采集未成功') }}
          </strong>
          <span class="cf-elapsed">{{ collectElapsedLabel }}</span>
        </div>
        <div class="cf-tools">
          <button class="cf-icon-btn" :title="collectCollapsed ? '展开详情' : '收起详情'" @click="collectCollapsed = !collectCollapsed">
            {{ collectCollapsed ? '展开' : '收起' }}
          </button>
          <button class="cf-icon-btn" title="关闭此面板" aria-label="关闭采集面板" @click="collectPanelOpen = false">×</button>
        </div>
      </div>
      <div class="cf-latest" :title="collectLatestMsg">{{ collectLatestMsg }}</div>
      <template v-if="!collectCollapsed">
        <div v-if="collectLog.length" class="cf-logs">
          <div v-for="(e, i) in collectRecentLogs" :key="i" class="cf-log-line" :class="{ err: e.phase === 'error' }">{{ e.message }}</div>
        </div>
        <div v-else class="cf-logs-empty">已提交任务，等待子进程输出第一条日志…</div>
        <div v-if="collectState.phase === 'error'" class="cf-err-box">{{ collectState.error }}</div>
      </template>
      <div class="cf-foot">
        <a href="#jobs" class="cf-link" @click="collectPanelOpen = false">去「任务」页看全部日志</a>
        <button v-if="collecting" class="cf-cancel-btn" @click="cancelCollectTask">取消采集</button>
        <button v-else class="cf-done-btn" @click="collectPanelOpen = false">知道了</button>
      </div>
    </aside>

    <CommandPalette
      :open="paletteOpen"
      :commands="paletteCommands"
      :shortcut="hotkeyLabel"
      @close="paletteOpen = false"
      @run="runPaletteCommand"
    />

    <div class="toast">
      <div v-for="t in toasts" :key="t.id" :class="t.kind">{{ t.message }}</div>
    </div>
  </div>
</template>
/* 采集进度右下角悬浮窗（Signal 纸面风） */
.cf-card {
  position: fixed; right: 22px; bottom: 22px; z-index: 880;
  width: 368px; max-width: calc(100vw - 32px);
  background: #FFFFFF; border: 1px solid var(--line-strong); border-radius: 10px;
  box-shadow: 0 10px 32px rgba(30, 28, 20, .13); padding: 12px 14px 10px;
}
.cf-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cf-title-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
.cf-title { font-size: 13.5px; color: var(--ink); font-weight: 700; }
.cf-elapsed { font-size: 12px; color: var(--ink-4); font-variant-numeric: tabular-nums; }
.cf-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ink); flex-shrink: 0; }
.cf-dot.running { background: var(--accent); animation: cfPulse 1.4s ease-in-out infinite; }
.cf-dot.done { background: var(--ok); }
.cf-dot.error { background: var(--err); }
@keyframes cfPulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
.cf-tools { display: flex; align-items: center; gap: 4px; }
.cf-icon-btn {
  border: 0; background: transparent; color: var(--ink-4); font-size: 12px; cursor: pointer;
  padding: 2px 6px; border-radius: 4px; box-shadow: none !important; height: 24px;
}
.cf-icon-btn:hover { background: var(--bg-sunk); color: var(--ink); }
.cf-latest {
  margin-top: 8px; font-size: 12.5px; font-weight: 600; color: var(--ink-2);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.cf-logs {
  margin-top: 8px; background: #FAF9F6; border: 1px solid var(--line-soft); border-radius: 6px;
  padding: 7px 9px; max-height: 132px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px;
}
.cf-log-line {
  font-family: var(--font-mono); font-size: 11.5px; line-height: 1.55; color: var(--ink-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.cf-log-line.err { color: var(--err); }
.cf-logs-empty { margin-top: 8px; font-size: 12px; color: var(--ink-4); padding: 4px 0; }
.cf-err-box {
  margin-top: 8px; font-size: 12px; color: var(--err); background: var(--hot-soft, rgba(201,59,34,.07));
  padding: 6px 9px; border-radius: 6px; line-height: 1.5; word-break: break-word;
}
.cf-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line-soft); }
.cf-link { font-size: 12px; color: var(--ink-4); text-decoration: none; }
.cf-link:hover { color: var(--ink); text-decoration: underline; }
.cf-cancel-btn { border: 1px solid var(--line-strong); background: #FFFFFF; color: var(--ink-2); font-size: 12px; height: 27px; padding: 0 10px; border-radius: 5px; box-shadow: none !important; }
.cf-cancel-btn:hover { border-color: var(--err); color: var(--err); background: #FFFFFF; transform: none; }
.cf-done-btn { background: var(--ink); color: #FFFFFF; border: 0; font-size: 12px; height: 27px; padding: 0 12px; border-radius: 5px; box-shadow: none !important; }
.cf-done-btn:hover { background: #33332E; color: #FFFFFF; transform: none; }


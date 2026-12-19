<script setup>
import { ref, computed, onMounted, onUnmounted, watch, provide } from 'vue';
import { api, watchJob } from './api.js';
import { setModuleTheme } from './theme.js';
import RadarView from './components/RadarView.vue';
import DigestView from './components/DigestView.vue';
import InstalledView from './components/InstalledView.vue';
import JobsView from './components/JobsView.vue';
import SettingsView from './components/SettingsView.vue';
import MediaView from './components/MediaView.vue';

const VALID_TABS = ['radar', 'digest', 'media', 'installed', 'jobs', 'settings'];
/**
 * 从 hash 里取页签名。
 *
 * 必须先把 query 部分切掉：雷达页支持 `#radar?layout=compact&preview=on`
 * 这类参数，直接拿整段 hash 去比对 VALID_TABS 会不匹配，
 * 导致「带参数进来就跳回默认页」——参数白加了。
 */
function tabFromHash() {
  const h = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
  return VALID_TABS.indexOf(h) !== -1 ? h : 'radar';
}
const tab = ref(tabFromHash());
const tabs = [
  { id: 'radar', label: '今日雷达' },
  { id: 'digest', label: '今日日报' },
  { id: 'media', label: '媒体资源' },
  { id: 'installed', label: '已安装' },
  { id: 'jobs', label: '任务' },
  { id: 'settings', label: '设置' }
];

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
const refreshKey = ref(0);

function bump() { refreshKey.value++; }
provide('bump', bump);
provide('refreshKey', refreshKey);

const aiOn = ref(false);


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
  const m = mode === 'ai' ? 'ai' : 'local';
  try {
    const r = await api.collect({ mode: m, prompt: prompt || '' });
    toast('已开始采集，请稍候…', 'ok');
    watchJob(r.jobId, function (e) {
      collectLog.value.push(e);
      if (collectLog.value.length > 200) collectLog.value.shift();
    }, function (res) {
      collecting.value = false;
      bump();
      if (res && res.ok) toast('采集完成', 'ok');
      else toast('采集失败：' + ((res && res.error) || '未知错误'), 'err');
    });
  } catch (e) {
    collecting.value = false;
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
  await probeHealth();
  await loadDomainTheme();
  await loadAiFlag();
  // 每 30 秒复查，服务恢复后指示灯自动变绿
  healthTimer = setInterval(probeHealth, 30000);
  onUnmounted(function () { if (healthTimer) clearInterval(healthTimer); });
  await loadStats();
});

watch(refreshKey, loadStats);

// 切换页签时自动刷新该页数据
watch(tab, function (v) {
  // 同步到地址栏，便于直接打开某个页签
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  bump();
  loadStats();
});

// 浏览器前进/后退时同步页签
window.addEventListener('hashchange', function () {
  const t = tabFromHash();
  if (t !== tab.value) tab.value = t;
});
</script>

<template>
  <div class="app">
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
        <span class="dot">◉</span>
        <span>互联网雷达</span>
        <small>RADAR HUB</small>
      </div>
      <nav class="tabs">
        <button
          v-for="t in tabs"
          :key="t.id"
          :class="{ active: tab === t.id }"
          @click="tab = t.id"
        >{{ t.label }}</button>
      </nav>
      <div class="spacer"></div>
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
      <button :disabled="collecting" @click="startCollect('local')" title="只用内置查询 + 机翻，零 AI 成本">
        {{ collecting ? '采集中…' : '本地化采集' }}
      </button>
      <button class="primary" :disabled="collecting" @click="openAiCollect" title="用 AI 策划关键词、写中文摘要">
        {{ collecting ? '采集中…' : 'AI 智能采集' }}
      </button>
    </header>

    <main class="main" @scroll.passive="onMainScroll">
      <div class="wrap">
        <RadarView v-show="tab === 'radar'" :refresh-key="refreshKey" />
        <DigestView v-show="tab === 'digest'" :refresh-key="refreshKey" />
        <InstalledView v-show="tab === 'installed'" :refresh-key="refreshKey" />
        <JobsView v-show="tab === 'jobs'" :refresh-key="refreshKey" />
        <MediaView v-show="tab === 'media'" />
        <SettingsView v-show="tab === 'settings'" />
      </div>

      <div v-if="collecting" class="panel" style="margin-top:16px">
        <h2>采集进度</h2>
        <div class="log">
          <div v-for="(e, i) in collectLog" :key="i" :class="{ err: e.phase === 'error', ok: e.phase === 'done' }">
            {{ e.message }}
          </div>
          <div v-if="!collectLog.length">等待输出…</div>
        </div>
      </div>
    </main>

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

    <div class="toast">
      <div v-for="t in toasts" :key="t.id" :class="t.kind">{{ t.message }}</div>
    </div>
  </div>
</template>

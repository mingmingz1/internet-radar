<script setup>
import { ref, computed, onMounted, onUnmounted, watch, provide } from 'vue';
import { api, watchJob } from './api.js';
import RadarView from './components/RadarView.vue';
import InstalledView from './components/InstalledView.vue';
import JobsView from './components/JobsView.vue';
import SettingsView from './components/SettingsView.vue';

const VALID_TABS = ['radar', 'installed', 'jobs', 'settings'];
function tabFromHash() {
  const h = (location.hash || '').replace(/^#\/?/, '');
  return VALID_TABS.indexOf(h) !== -1 ? h : 'radar';
}
const tab = ref(tabFromHash());
const tabs = [
  { id: 'radar', label: '今日雷达' },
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
const aiPlanning = ref(false);

async function loadAiFlag() {
  try { const r = await api.getAi(); aiOn.value = !!r.enabled && !!r.hasKey; } catch (e) { aiOn.value = false; }
}

/** 让本机 AI 先策划关键词，再带着这批关键词采集 */
async function planAndCollect() {
  if (collecting.value || aiPlanning.value) return;
  aiPlanning.value = true;
  try {
    const r = await api.suggestKeywords();
    const queries = (r.queries || []).map(function (k) { return { q: k.q, module: k.module }; });
    if (!queries.length) { toast('AI 没有给出关键词，改走普通采集', 'err'); return await startCollect(); }
    toast('AI 策好 ' + queries.length + ' 组关键词，开始采集', 'ok');
    await startCollect(queries);
  } catch (e) {
    toast('AI 策划失败，改走普通采集：' + e.message, 'err');
    await startCollect();
  } finally { aiPlanning.value = false; }
}

async function startCollect(extraQueries) {
  if (collecting.value) return;
  collecting.value = true;
  collectLog.value = [];
  try {
    const r = await api.collect(extraQueries || []);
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

const clock = computed(function () {
  const d = now.value;
  const p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getHours()) + ':' + p(d.getMinutes());
});

async function loadStats() {
  try { stats.value = await api.stats(); } catch (e) { /* 概览失败不打扰用户 */ }
}

let healthTimer = null;

onMounted(async function () {
  await probeHealth();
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
    <header class="topbar">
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
      <span class="status-dot" :class="online ? 'on' : 'off'" :title="online ? '服务在线' : '服务离线，正在重试…'"></span>
      <button v-if="aiOn" :disabled="collecting || aiPlanning" @click="planAndCollect">
        {{ aiPlanning ? 'AI 策划中…' : 'AI 采集' }}
      </button>
      <button class="primary" :disabled="collecting" @click="startCollect()">
        {{ collecting ? '采集中…' : '立即采集' }}
      </button>
    </header>

    <main class="main">
      <div class="wrap">
        <RadarView v-show="tab === 'radar'" :refresh-key="refreshKey" />
        <InstalledView v-show="tab === 'installed'" :refresh-key="refreshKey" />
        <JobsView v-show="tab === 'jobs'" :refresh-key="refreshKey" />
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

    <div class="toast">
      <div v-for="t in toasts" :key="t.id" :class="t.kind">{{ t.message }}</div>
    </div>
  </div>
</template>

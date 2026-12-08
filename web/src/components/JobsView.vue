<script setup>
import { ref, computed, watch, onMounted, inject } from 'vue';
import { api } from '../api.js';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');
const rows = ref([]);
const detail = ref(null);
const loading = ref(false);
const filter = ref('all');

const LABEL = { collect: '采集', install: '安装' };
const ICON = { collect: '◈', install: '⇩' };

const filtered = computed(function () {
  if (filter.value === 'all') return rows.value;
  return rows.value.filter(function (j) { return j.status === filter.value; });
});

const counts = computed(function () {
  const c = { all: rows.value.length, done: 0, failed: 0, running: 0, cancelled: 0 };
  rows.value.forEach(function (j) { if (c[j.status] !== undefined) c[j.status]++; });
  return c;
});

const STATUS = {
  done: { label: '完成', cls: 'ok', icon: '✓' },
  failed: { label: '失败', cls: 'err', icon: '✕' },
  running: { label: '进行中', cls: 'warn', icon: '…' },
  cancelled: { label: '已取消', cls: 'muted', icon: '⊘' }
};
function statusOf(s) { return STATUS[s] || { label: s, cls: '', icon: '•' }; }

async function load() {
  loading.value = true;
  try {
    const r = await api.jobs();
    rows.value = r.jobs || [];
  } catch (e) { toast(e.message, 'err'); }
  finally { loading.value = false; }
}

function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function duration(j) {
  if (j.status === 'running') return '进行中';
  if (!j.finishedAt) return '已中断';
  const s = Math.round((j.finishedAt - j.startedAt) / 1000);
  return s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
}
async function open(j) {
  try { detail.value = await api.job(j.id); }
  catch (e) { toast(e.message, 'err'); }
}

watch(function () { return props.refreshKey; }, load);
onMounted(load);
</script>

<template>
  <section>
    <div class="toolbar">
      <h2 style="margin:0;font-size:16px">任务记录</h2>
      <div class="chips">
        <button class="chip" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部 {{ counts.all }}</button>
        <button class="chip" :class="{ on: filter === 'done' }" @click="filter = 'done'">完成 {{ counts.done }}</button>
        <button class="chip" :class="{ on: filter === 'failed' }" @click="filter = 'failed'">失败 {{ counts.failed }}</button>
        <button class="chip" :class="{ on: filter === 'running' }" @click="filter = 'running'">进行中 {{ counts.running }}</button>
        <button class="chip" :class="{ on: filter === 'cancelled' }" @click="filter = 'cancelled'">已取消 {{ counts.cancelled }}</button>
      </div>
      <div class="spacer"></div>
      <button @click="load">刷新</button>
    </div>

    <div v-if="loading" class="empty"><div class="empty-sub">加载中…</div></div>

    <div v-else-if="!rows.length" class="empty">
      <div class="empty-icon">◷</div>
      <div class="empty-title">还没有任务记录</div>
      <div class="empty-sub">采集或安装任务会自动记录在这里</div>
    </div>

    <div v-else class="task-list">
      <button v-for="j in filtered" :key="j.id" type="button" class="task-row" :aria-label="'任务 ' + (LABEL[j.type] || j.type)" @click="open(j)">
        <div class="task-icon" :class="j.status">{{ ICON[j.type] || '•' }}</div>
        <div class="task-main">
          <div class="task-title">
            {{ LABEL[j.type] || j.type }}
            <span v-if="j.meta && j.meta.fullName" class="task-target">{{ j.meta.fullName }}</span>
          </div>
          <div class="task-sub">
            <span>{{ fmtTime(j.startedAt) }}</span>
            <span v-if="j.status === 'failed' && j.error" class="task-err">{{ j.error }}</span>
          </div>
        </div>
        <span class="badge" :class="statusOf(j.status).cls">
          {{ statusOf(j.status).label }}
        </span>
        <span class="task-dur">{{ duration(j) }}</span>
      </button>
    </div>

    <div v-if="detail" class="modal-mask" role="dialog" aria-modal="true" @click.self="detail = null">
      <div class="modal" style="max-width:660px">
        <h3>任务详情</h3>
        <dl class="kv">
          <dt>编号</dt><dd style="font-family:ui-monospace">{{ detail.id }}</dd>
          <dt>类型</dt><dd>{{ LABEL[detail.type] || detail.type }}</dd>
          <dt>状态</dt><dd>{{ statusOf(detail.status).label }}</dd>
          <dt v-if="detail.error">错误</dt>
          <dd v-if="detail.error" style="color:var(--err)">{{ detail.error }}</dd>
        </dl>
        <div class="log" style="margin-top:14px">
          <div v-for="(e, i) in (detail.events || [])" :key="i" :class="{ err: e.phase === 'error', ok: e.phase === 'done' }">
            {{ e.message }}
          </div>
          <div v-if="!(detail.events || []).length">无日志</div>
        </div>
        <div class="actions"><button @click="detail = null">关闭</button></div>
      </div>
    </div>
  </section>
</template>

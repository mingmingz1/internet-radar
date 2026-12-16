<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { api } from '../api.js';

const toast = inject('toast');
const data = ref({ sources: [], errors: [], health: null, date: null });
const loading = ref(false);
const sortBy = ref('count');

const maxCount = computed(function () {
  if (!data.value.sources.length) return 1;
  return Math.max(1, ...data.value.sources.map(function (s) { return s.count; }));
});

const sorted = computed(function () {
  const list = data.value.sources.slice();
  if (sortBy.value === 'score') list.sort(function (a, b) { return b.score - a.score; });
  else list.sort(function (a, b) { return b.count - a.count; });
  return list;
});

const palette = ['#4d8dff', '#8b5cf6', '#2ee59d', '#ffb347', '#ff6b9d', '#22b8cf', '#ff7a45', '#7c8fff', '#a8b0c2'];

const LEVEL_TEXT = { good: '健康', ok: '一般', weak: '偏弱' };

function scoreColor(s) {
  if (s.level === 'good') return 'var(--ok)';
  if (s.level === 'ok') return 'var(--warn)';
  return 'var(--err)';
}

async function load() {
  loading.value = true;
  try {
    data.value = await api.sources();
  } catch (e) { toast(e.message, 'err'); }
  finally { loading.value = false; }
}

onMounted(load);
</script>

<template>
  <div class="panel sources-panel">
    <div class="trend-head">
      <h2>来源健康度</h2>
      <span v-if="data.date" class="badge">{{ data.date }}</span>
      <div class="spacer"></div>
      <button class="chip" :class="{ on: sortBy === 'count' }" @click="sortBy = 'count'">按条数</button>
      <button class="chip" :class="{ on: sortBy === 'score' }" @click="sortBy = 'score'">按健康</button>
    </div>

    <div v-if="loading" class="empty" style="padding:24px">加载中…</div>

    <div v-else-if="!data.sources.length" class="empty" style="padding:24px">暂无来源数据</div>

    <template v-else>
      <div v-if="data.health" class="health-summary">
        <div class="hs-item">
          <b>{{ data.health.totalSources }}</b>
          <span>数据源</span>
        </div>
        <div class="hs-item">
          <b :style="{ color: data.health.avgScore >= 70 ? 'var(--ok)' : (data.health.avgScore >= 40 ? 'var(--warn)' : 'var(--err)') }">
            {{ data.health.avgScore }}
          </b>
          <span>平均健康分</span>
        </div>
        <div class="hs-item">
          <b :style="{ color: data.health.errorCount ? 'var(--err)' : 'var(--ok)' }">
            {{ data.health.errorCount }}
          </b>
          <span>失败查询</span>
        </div>
      </div>

      <div class="src-list">
        <div v-for="(s, i) in sorted" :key="s.name" class="src-row" :title="s.name + ' · 近 ' + s.days + ' 天出现 · 健康分 ' + s.score">
          <span class="src-dot" :style="{ background: palette[i % palette.length] }"></span>
          <span class="src-name">{{ s.name }}</span>
          <div class="src-bar">
            <i :style="{ transform: 'scaleX(' + (s.count / maxCount) + ')', background: palette[i % palette.length] }"></i>
          </div>
          <span class="src-count">{{ s.count }}</span>
          <span class="src-score" :style="{ color: scoreColor(s) }">{{ s.score }}</span>
        </div>
      </div>

      <div v-if="data.errors && data.errors.length" class="src-errors">
        <div class="src-errors-title">{{ data.errors.length }} 个失败</div>
        <div v-for="(e, i) in data.errors" :key="i">{{ e }}</div>
      </div>
    </template>
  </div>
</template>

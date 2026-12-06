<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { api } from '../api.js';
import TrendPanel from './TrendPanel.vue';
import SourcesPanel from './SourcesPanel.vue';

const toast = inject('toast');
const stats = ref(null);
const trends = ref([]);
const sources = ref([]);
const expanded = ref(localStorage.getItem('radar.statsExpanded') === 'on');

const spark = computed(function () {
  const d = trends.value.slice(-14);
  if (d.length < 2) return '';
  const vals = d.map(function (x) { return x.total || 0; });
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = Math.max(1, max - min);
  const w = 76;
  const h = 22;
  return d.map(function (x, i) {
    const px = (i / (d.length - 1)) * w;
    const py = h - ((x.total - min) / range) * (h - 4) - 2;
    return (i === 0 ? 'M' : 'L') + px.toFixed(1) + ',' + py.toFixed(1);
  }).join(' ');
});

const topSources = computed(function () {
  return sources.value.slice(0, 4);
});

const palette = ['#4d8dff', '#8b5cf6', '#2ee59d', '#ffb347'];

async function load() {
  try {
    const [s, t, src] = await Promise.all([api.stats(), api.trends(), api.sources()]);
    stats.value = s;
    trends.value = t.days || [];
    sources.value = src.sources || [];
  } catch (e) { /* 概览失败静默处理，不打扰主流程 */ }
}

function toggle() {
  expanded.value = !expanded.value;
  try { localStorage.setItem('radar.statsExpanded', expanded.value ? 'on' : 'off'); } catch (e) {}
}

defineExpose({ load });
onMounted(load);
</script>

<template>
  <div class="statsbar">
    <div class="sb-main">
      <div class="sb-num">
        <b>{{ stats ? stats.latestTotal : '—' }}</b>
        <span>今日收录</span>
      </div>
      <div class="sb-sep"></div>
      <div class="sb-num">
        <b>{{ stats ? stats.editions : '—' }}</b>
        <span>累计期数</span>
      </div>
      <div class="sb-sep"></div>
      <div class="sb-num">
        <b>{{ stats ? stats.installedCount : '—' }}</b>
        <span>已装工具</span>
      </div>

      <svg v-if="spark" class="sb-spark" viewBox="0 0 76 22" preserveAspectRatio="none">
        <path :d="spark" fill="none" stroke="url(#sbGrad)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" />
        <defs>
          <linearGradient id="sbGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#4d8dff" stop-opacity=".5" />
            <stop offset="100%" stop-color="#8b5cf6" />
          </linearGradient>
        </defs>
      </svg>

      <div class="sb-sources">
        <span v-for="(s, i) in topSources" :key="s.name" class="sb-src">
          <i :style="{ background: palette[i % palette.length] }"></i>{{ s.name }} {{ s.count }}
        </span>
      </div>

      <div class="sb-spacer"></div>
      <button class="sb-toggle" :class="{ on: expanded }" @click="toggle">
        {{ expanded ? '收起统计' : '展开统计' }}
      </button>
    </div>

    <div v-if="expanded" class="sb-panels">
      <TrendPanel />
      <SourcesPanel />
    </div>
  </div>
</template>

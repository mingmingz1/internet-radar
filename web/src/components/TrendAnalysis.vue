<script setup>
import { ref, onMounted, computed } from 'vue';
import { api } from '../api.js';

const data = ref(null);
const loading = ref(true);
const err = ref('');

const maxDelta = computed(function () {
  if (!data.value) return 1;
  const vals = data.value.moduleTrend.map(function (m) { return Math.abs(m.deltaFirst); });
  return Math.max.apply(null, vals.concat([1]));
});

/**
 * 返回 scaleX 变换而不是宽度百分比。
 * 用 width 的话每帧都要重排，scaleX 只走合成层。
 * 注意 CSS 里已设 transform-origin: left center，所以从左往右长。
 */
function barScale(v) {
  return 'scaleX(' + Math.min(1, Math.abs(v) / maxDelta.value) + ')';
}

async function load() {
  loading.value = true;
  err.value = '';
  try {
    data.value = await api.trendsAnalysis();
  } catch (e) {
    err.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="panel trend-analysis">
    <div class="trend-head">
      <h2>历史趋势分析</h2>
      <span v-if="data" class="badge">{{ data.stats.editions }} 期 · {{ data.stats.uniqueRepos }} 个仓库</span>
      <div class="spacer"></div>
      <button class="chip" @click="load">刷新</button>
    </div>

    <div v-if="loading" class="empty" style="padding:28px">加载中…</div>
    <div v-else-if="err" class="empty" style="padding:28px">{{ err }}</div>

    <template v-else-if="data">
      <div class="ta-stats">
        <div class="ta-stat">
          <b>{{ data.stats.avgPerDay }}</b>
          <span>日均收录</span>
        </div>
        <div class="ta-stat">
          <b>{{ data.stats.repeatRate }}%</b>
          <span>重复出现率</span>
        </div>
        <div class="ta-stat">
          <b>{{ data.stats.uniqueRepos }}</b>
          <span>累计仓库</span>
        </div>
      </div>

      <h4 class="ta-title">模块增长（相对首期）</h4>
      <div class="ta-bars">
        <div v-for="m in data.moduleTrend" :key="m.module" class="ta-row">
          <span class="ta-label">{{ m.module }}</span>
          <div class="ta-track">
            <i :class="{ neg: m.deltaFirst < 0 }" :style="{ transform: barScale(m.deltaFirst) }"></i>
          </div>
          <span class="ta-num" :class="{ neg: m.deltaFirst < 0 }">{{ m.deltaFirst > 0 ? '+' : '' }}{{ m.deltaFirst }}</span>
        </div>
      </div>

      <h4 class="ta-title">星数增长最快</h4>
      <div class="ta-list">
        <div v-for="(t, i) in data.topMovers" :key="t.fullName" class="ta-item">
          <span class="ta-rank">{{ i + 1 }}</span>
          <span class="ta-name">{{ t.title }}</span>
          <span class="ta-gain">+{{ t.starGain.toLocaleString() }}</span>
          <span class="ta-days">{{ t.appearances }} 次</span>
        </div>
      </div>

      <template v-if="data.fading.length">
        <h4 class="ta-title">逐渐淡出</h4>
        <div class="ta-list">
          <div v-for="t in data.fading" :key="t.fullName" class="ta-item faded">
            <span class="ta-name">{{ t.title }}</span>
            <span class="ta-days">最后出现在 {{ t.lastDate }}</span>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

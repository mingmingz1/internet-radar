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
  return sources.value.slice(0, 5);
});

/**
 * 来源色阶：同色系递减，不是彩虹。
 *
 * 原来这里是 ['#4d8dff','#8b5cf6','#2ee59d','#ffb347']——蓝紫绿橙四色。
 * 那正是「一个图表里塞一堆没有含义的颜色」，用户看到会以为颜色本身
 * 有含义（比如蓝=重要、橙=警告），实际上只是序号。
 *
 * 改成主色的四档明度：越靠前越深，天然表达「占比从大到小」，
 * 不需要图例也读得懂。
 */
const palette = ['#176b75', '#3d8892', '#6ba6ad', '#99c4c8', '#c2dbdd'];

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
      <!-- 三个数字保留但**降级**：用户每天看的是内容，不是统计。
           原来做成「大号主色数字」是把仪表盘放在了信息工具里。
           现在用小字一行，够用就行。 -->
      <div class="sb-nums">
        <span class="sb-num"><b>{{ stats ? stats.latestTotal : '—' }}</b> 今日收录</span>
        <span class="sb-dot-sep">·</span>
        <span class="sb-num"><b>{{ stats ? stats.editions : '—' }}</b> 累计期数</span>
        <span class="sb-dot-sep">·</span>
        <span class="sb-num"><b>{{ stats ? stats.installedCount : '—' }}</b> 已装工具</span>
      </div>

      <!-- 来源分布：这是本产品的「亮处」。
           用户判断一条内容值不值得点，很大程度看它来自哪、多热。
           这里给真实占比条，不是装饰。 -->
      <div v-if="topSources.length" class="sb-sources" aria-label="今日内容来源分布">
        <span v-for="(s, i) in topSources" :key="s.name" class="sb-src">
          <i :style="{ background: palette[i % palette.length] }" aria-hidden="true"></i>
          <span class="sb-src-name">{{ s.name }}</span>
          <b>{{ s.count }}</b>
        </span>
      </div>

      <div class="sb-spacer"></div>
      <button class="sb-toggle" :class="{ on: expanded }" @click="toggle">
        {{ expanded ? '收起' : '趋势与来源' }}
      </button>
    </div>

    <div v-if="expanded" class="sb-panels">
      <TrendPanel />
      <SourcesPanel />
    </div>
  </div>
</template>

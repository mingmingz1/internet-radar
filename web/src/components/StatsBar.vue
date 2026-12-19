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

/**
 * 数据新鲜度。
 *
 * 评审指出一个真问题：页签叫「今日雷达」，但日期选择器停在 12-15，
 * 而当天是 12-19——用户以为看的是最新的，实际落后 4 天，
 * 界面上却没有任何提示。
 *
 * 后端 /api/stats 已经返回 latestDate，只是没展示。这里补上：
 *   · 落后 ≤1 天：正常显示
 *   · 落后 ≥2 天：琥珀色 + 「已落后 N 天」——这是要提醒用户去采集的信号
 */
const freshness = computed(function () {
  const d = (stats.value && stats.value.latestDate) || '';
  if (!d) return { text: '', stale: false };
  const today = new Date();
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const parts = String(d).split('-').map(Number);
  const ld = new Date(parts[0], parts[1] - 1, parts[2]);
  const days = Math.round((t0 - ld) / 86400000);
  const text = (parts[1] + '月' + parts[2] + '日');
  if (days <= 1) return { text: '数据截至 ' + text, stale: false, days: days };
  return { text: '数据截至 ' + text + ' · 已落后 ' + days + ' 天', stale: true, days: days };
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
 * 改成主色的五档明度：越靠前越深，天然表达「占比从大到小」，
 * 不需要图例也读得懂。
 *
 * 第一版用的是 [#176b75 ... #c2dbdd]，实测相邻 ΔE 只有 11.2，
 * 属于「勉强可区分」——投影时前几名糊成一片。现在把跨度拉大
 * （最深 #0f5a63、最浅 #cfe4e4），相邻最小 ΔE 提到 14.7。
 *
 * 为什么不换成分散色相：这 5 个点表达的是**排名**，深浅递减本身
 * 就是语义（越深越多）。换成红紫绿黄之后颜色不再表达大小关系，
 * 用户会误以为颜色有类别含义。
 */
const palette = ['#0f5a63', '#2b808a', '#5aa6ab', '#94c8c9', '#cfe4e4'];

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
        <!-- 数据新鲜度：告诉用户「你看到的是哪天的数据」。
             落后超过一天时变琥珀色，提醒去采集。 -->
        <span v-if="freshness.text" class="sb-fresh" :class="{ stale: freshness.stale }">
          {{ freshness.text }}
        </span>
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

<script setup>
import { ref, computed, onMounted, watch, inject } from 'vue';
import { api } from '../api.js';
import { moduleColor } from '../theme.js';

const toast = inject('toast');
const days = ref([]);
const modules = ref([]);
const loading = ref(false);
const mode = ref('total'); // total | repos | articles
const hover = ref(null);

const chartW = 640;
const chartH = 150;
const padL = 34;
const padR = 10;
const padT = 12;
const padB = 26;

const maxVal = computed(function () {
  if (!days.value.length) return 1;
  const key = mode.value;
  return Math.max(1, ...days.value.map(function (d) { return d[key] || d.total || 0; }));
});

const points = computed(function () {
  const n = days.value.length;
  if (n === 0) return [];
  const innerW = chartW - padL - padR;
  const innerH = chartH - padT - padB;
  return days.value.map(function (d, i) {
    const v = d[mode.value] || d.total || 0;
    const x = padL + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = padT + innerH - (v / maxVal.value) * innerH;
    return { x: x, y: y, v: v, date: d.date, data: d, i: i };
  });
});

const linePath = computed(function () {
  if (!points.value.length) return '';
  return points.value.map(function (p, i) { return (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join(' ');
});

const areaPath = computed(function () {
  if (!points.value.length) return '';
  const innerH = chartH - padT - padB;
  const base = padT + innerH;
  const first = points.value[0];
  const last = points.value[points.value.length - 1];
  return linePath.value + ' L' + last.x.toFixed(1) + ',' + base + ' L' + first.x.toFixed(1) + ',' + base + ' Z';
});

const gridLines = computed(function () {
  const out = [];
  for (let i = 0; i <= 4; i++) {
    const y = padT + ((chartH - padT - padB) / 4) * i;
    out.push({ y: y, label: Math.round(maxVal.value - (maxVal.value / 4) * i) });
  }
  return out;
});

const totalRange = computed(function () {
  if (!days.value.length) return { min: 0, max: 0 };
  const vals = days.value.map(function (d) { return d.total || 0; });
  return { min: Math.min(...vals), max: Math.max(...vals) };
});

async function load() {
  loading.value = true;
  try {
    const r = await api.trends();
    days.value = r.days || [];
    const m = r.modules || {};
    modules.value = (m.order || []).map(function (k) {
      return { key: k, name: (m.modules[k] && m.modules[k].name) || k, color: moduleColor(k) };
    });
  } catch (e) { toast(e.message, 'err'); }
  finally { loading.value = false; }
}

function barWidth() {
  const n = days.value.length;
  if (n === 0) return 10;
  return Math.max(4, Math.min(28, (chartW - padL - padR) / n - 6));
}

onMounted(load);
</script>

<template>
  <div class="panel trend-panel">
    <div class="trend-head">
      <h2>收录趋势</h2>
      <div class="chips">
        <button class="chip" :class="{ on: mode === 'total' }" @click="mode = 'total'">总量</button>
        <button class="chip" :class="{ on: mode === 'repos' }" @click="mode = 'repos'">开源项目</button>
        <button class="chip" :class="{ on: mode === 'articles' }" @click="mode = 'articles'">文章</button>
      </div>
      <div class="spacer"></div>
      <span v-if="days.length" class="badge">近 {{ days.length }} 天</span>
    </div>

    <div v-if="loading" class="trend-skeleton"></div>

    <svg
      v-else-if="days.length"
      class="trend-svg"
      :viewBox="'0 0 ' + chartW + ' ' + chartH"
      preserveAspectRatio="none"
      @mouseleave="hover = null"
    >
      <defs>
        <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#4d8dff" stop-opacity=".32" />
          <stop offset="100%" stop-color="#4d8dff" stop-opacity="0" />
        </linearGradient>
        <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#4d8dff" />
          <stop offset="100%" stop-color="#8b5cf6" />
        </linearGradient>
      </defs>

      <g v-for="g in gridLines" :key="g.y">
        <line :x1="padL" :y1="g.y" :x2="chartW - padR" :y2="g.y" stroke="rgba(255,255,255,.05)" stroke-width="1" />
        <text :x="padL - 8" :y="g.y + 3.5" text-anchor="end" class="axis-label">{{ g.label }}</text>
      </g>

      <path :d="areaPath" fill="url(#areaGrad)" />
      <path :d="linePath" fill="none" stroke="url(#lineGrad)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />

      <g v-for="p in points" :key="p.date">
        <circle
          :cx="p.x" :cy="p.y"
          :r="hover && hover.date === p.date ? 4.5 : 2.6"
          fill="#0d0f16"
          stroke="#4d8dff"
          :stroke-width="hover && hover.date === p.date ? 2.4 : 1.6"
          style="transition: r .15s, stroke-width .15s"
        />
        <rect
          :x="p.x - 14" :y="padT" width="28" :height="chartH - padT - padB"
          fill="transparent"
          @mouseenter="hover = p"
        />
      </g>

      <g v-for="(p, i) in points" :key="'lb' + p.date">
        <text
          v-if="i === 0 || i === points.length - 1 || i === Math.floor(points.length / 2)"
          :x="p.x" :y="chartH - 8"
          text-anchor="middle"
          class="axis-label"
        >{{ p.date.slice(5) }}</text>
      </g>
    </svg>

    <div v-else class="empty" style="padding:32px">还没有足够的数据绘制趋势</div>

    <div v-if="hover" class="trend-tip">
      <b>{{ hover.date }}</b>
      <span>共 {{ hover.data.total }} 条 · 项目 {{ hover.data.repos }} · 文章 {{ hover.data.articles }}</span>
    </div>

    <div v-if="days.length" class="trend-foot">
      <span>每日平均 <b>{{ Math.round(days.reduce(function(a,d){return a + (d.total||0);},0) / days.length) }}</b> 条</span>
      <span>波动区间 <b>{{ totalRange.min }} – {{ totalRange.max }}</b></span>
    </div>
  </div>
</template>

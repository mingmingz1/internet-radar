<script setup>
/**
 * 日报图谱视图：把「按领域分节的清单」变成一张可读的星图。
 * 每个领域是一颗星团，星团内的条目按重要度（重点 > 关注 > 普通）排布，
 * 悬停看「为什么值得看」玻璃卡，点标题直接打开原文。
 * 与主色 + 玻璃体系一致，不引入额外色相。
 */
import { ref, computed } from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps({
  sections: { type: Array, default: function () { return []; } },
  lead: { type: String, default: '' }
});

const SIZE = 820;
const CX = SIZE / 2;
const active = ref('');
const hoverId = ref('');
const activeSection = computed(function () {
  return props.sections.find(function (s) { return s.domain === active.value; }) || null;
});

const clusters = computed(function () {
  const list = props.sections.filter(function (s) { return (s.items || []).length; });
  const n = list.length || 1;
  return list.map(function (s, i) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const radius = n <= 4 ? 215 : 255;
    return {
      domain: s.domain, title: s.title, count: s.count, items: s.items,
      x: Math.round(CX + Math.cos(a) * radius),
      y: Math.round(CX + Math.sin(a) * radius),
      r: Math.round(30 + Math.min(18, (s.items || []).length * 2)),
      angle: a,
      active: active.value === s.domain
    };
  });
});

const points = computed(function () {
  const golden = 2.3999632297;
  const out = [];
  for (const g of clusters.value) {
    (g.items || []).forEach(function (it, i) {
      const dist = 46 + Math.sqrt(i + 1) * 20;
      const a = g.angle + i * golden;
      const rank = it.level === 'top' ? 3 : (it.level === 'high' ? 2 : 1);
      out.push({
        id: (g.domain || '') + '#' + i,
        domain: g.domain || '',
        item: it,
        gx: g.x, gy: g.y,
        x: Math.round(g.x + Math.cos(a) * dist),
        y: Math.round(g.y + Math.sin(a) * dist),
        r: 3.5 + rank * 1.4,
        top: rank === 3
      });
    });
  }
  return out;
});

const hoverPoint = computed(function () {
  return hoverId.value ? (points.value.find(function (p) { return p.id === hoverId.value; }) || null) : null;
});

function pick(g) {
  active.value = active.value === g.domain ? '' : g.domain;
}
</script>

<template>
  <div class="dag">
    <div class="dag-stage">
      <svg class="dag-svg" :viewBox="'0 0 ' + SIZE + ' ' + SIZE">
        <g v-for="(g, gi) in clusters" :key="g.domain" :style="{ '--i': gi }">
          <line :x1="CX" :y1="CX" :x2="g.x" :y2="g.y" class="dag-link" />
          <circle :cx="g.x" :cy="g.y" :r="g.r" class="dag-halo" :class="{ on: g.active }" />
          <circle :cx="g.x" :cy="g.y" :r="g.r * 0.62" class="dag-hub" @click="pick(g)" />
        </g>
        <g v-for="(p, pi) in points" :key="p.id" :style="{ '--i': pi }">
          <line :x1="p.gx" :y1="p.gy" :x2="p.x" :y2="p.y" class="dag-thread" />
          <circle
            :cx="p.x" :cy="p.y" :r="p.r" class="dag-node" :class="{ top: p.top, on: hoverId === p.id }"
            @mouseenter="hoverId = p.id" @mouseleave="hoverId = ''"
            @click="active = active === p.domain ? '' : p.domain"
          />
        </g>
        <circle :cx="CX" :cy="CX" :r="36" class="dag-core" />
      </svg>
      <div class="dag-core-label" :style="{ left: CX + 'px', top: CX + 'px' }">
        <AppIcon name="digest" :size="16" />
        <span>今日主线</span>
      </div>
      <button
        v-for="g in clusters" :key="'lab-' + g.domain"
        class="dag-label" :class="{ on: g.active }"
        :style="{ left: g.x + 'px', top: (g.y - g.r - 14) + 'px' }"
        @click="pick(g)"
      >{{ g.title }} <b>{{ g.count }}</b></button>
      <div
        v-if="hoverPoint"
        class="dag-tip"
        :style="{ left: Math.min(hoverPoint.x + 16, SIZE - 280) + 'px', top: Math.max(12, hoverPoint.y - 60) + 'px' }"
      >
        <div class="dag-tip-title">{{ hoverPoint.item.title }}</div>
        <div v-if="hoverPoint.item.why" class="dag-tip-why">{{ hoverPoint.item.why }}</div>
        <div class="dag-tip-hint">点击节点锁定该领域 · 标题下方可打开原文</div>
      </div>
    </div>

    <!-- 当前选中的领域：重点条目卡片（没有选中时给一句引导） -->
    <div class="dag-detail">
      <template v-if="activeSection">
        <div class="dag-detail-head">
          <h3>{{ activeSection.title }}</h3>
          <span class="badge accent">{{ activeSection.items.length }} 条精选</span>
          <button class="sm ghost" @click="active = ''">取消锁定</button>
        </div>
        <ul class="dag-detail-list">
          <li v-for="(it, i) in activeSection.items" :key="it.id || it.url || i" class="dag-detail-item">
            <span v-if="it.level === 'top'" class="badge err">重点</span>
            <span v-else-if="it.level === 'high'" class="badge warn">关注</span>
            <a :href="it.url" target="_blank" rel="noopener noreferrer">{{ it.title }}</a>
            <div v-if="it.why" class="dag-detail-why">{{ it.why }}</div>
          </li>
        </ul>
      </template>
      <div v-else class="dag-detail-empty">
        <AppIcon name="atlas" :size="18" />
        <span>点击任意星团，展开这个领域的重点条目与「为什么值得看」</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dag { display: flex; flex-direction: column; gap: 14px; }
.dag-stage {
  position: relative; width: 100%; height: min(68vh, 620px);
  overflow: hidden; border-radius: var(--radius-lg); border: 1px solid var(--line);
  background:
    radial-gradient(circle at 50% 50%, rgba(var(--accent-rgb),.06), transparent 62%),
    radial-gradient(rgba(var(--accent-rgb),.1) 1px, transparent 1px) 0 0 / 28px 28px,
    var(--surface);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.9);
}
.dag-svg { width: 100%; height: 100%; display: block; }
.dag-link { stroke: rgba(var(--accent-rgb),.2); stroke-width: 1.2; stroke-dasharray: 4 5; }
.dag-thread { stroke: rgba(var(--accent-rgb),.14); stroke-width: 1; }
.dag-halo { fill: rgba(var(--accent-rgb),.05); stroke: rgba(var(--accent-rgb),.14); stroke-width: 1; }
.dag-halo.on { fill: var(--accent-soft); stroke: var(--accent); }
.dag-hub { fill: var(--accent-soft); stroke: var(--accent); stroke-width: 1.4; cursor: pointer; }
.dag-core { fill: var(--accent); stroke: rgba(255,255,255,.85); stroke-width: 3; filter: drop-shadow(0 4px 14px rgba(var(--accent-rgb),.28)); }
.dag-node { fill: rgba(var(--accent-rgb),.42); stroke: rgba(255,255,255,.9); stroke-width: 1.3; cursor: pointer; }
.dag-node.top { fill: var(--accent); }
.dag-node.on { fill: var(--accent-ink); stroke: #fff; stroke-width: 2; }
.dag-core-label {
  position: absolute; transform: translate(-50%,-50%); pointer-events: none;
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  color: #fff; font-size: 11px; font-weight: 600;
}
.dag-label {
  position: absolute; transform: translate(-50%,-50%);
  white-space: nowrap; font-size: 12px; font-weight: 600; color: var(--ink-2);
  background: var(--glass-bg-strong); border: 1px solid var(--line);
  padding: 2px 9px; border-radius: var(--radius-pill);
  box-shadow: 0 2px 8px -4px rgba(24,44,52,.18);
}
.dag-label.on, .dag-label:hover { border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
.dag-label b { font-weight: 600; color: var(--accent-ink); font-variant-numeric: tabular-nums; margin-left: 3px; }
.dag-tip {
  position: absolute; z-index: 4; pointer-events: none; max-width: 270px;
  padding: 10px 12px; border-radius: var(--radius);
  background: var(--glass-bg-strong); backdrop-filter: var(--glass-blur-strong);
  border: 1px solid rgba(var(--accent-rgb),.2);
  box-shadow: var(--glass-inner), 0 8px 24px -10px rgba(24,44,52,.3);
}
.dag-tip-title { font-size: 12.5px; font-weight: 600; color: var(--ink); line-height: 1.5; }
.dag-tip-why { font-size: 12px; color: var(--ink-3); line-height: 1.6; margin-top: 5px; }
.dag-tip-hint { font-size: 10.5px; color: var(--ink-4); margin-top: 6px; }
.dag-detail {
  border: 1px solid var(--line); border-radius: var(--radius);
  background: var(--surface-2); padding: 16px 18px;
}
.dag-detail-head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.dag-detail-head h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--ink); }
.dag-detail-head button { margin-left: auto; }
.dag-detail-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.dag-detail-item {
  display: flex; align-items: baseline; gap: 9px; flex-wrap: wrap;
  padding: 9px 10px; border-radius: 8px; background: var(--surface);
  border: 1px solid var(--line-soft);
}
.dag-detail-item > a { font-size: 13px; font-weight: 600; color: var(--ink); text-decoration: none; }
.dag-detail-item > a:hover { color: var(--accent-ink); }
.dag-detail-why { flex: 1 1 100%; font-size: 12px; color: var(--ink-3); line-height: 1.6; padding-left: 2px; }
.dag-detail-item > button { flex: 0 0 auto; }
.dag-detail-empty {
  display: flex; align-items: center; justify-content: center; gap: 9px;
  min-height: 56px; font-size: 12.5px; color: var(--ink-4);
}
</style>


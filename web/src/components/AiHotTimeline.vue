<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { api } from '../api.js';

const toast = inject('toast');
const loading = ref(false);
const topics = ref([]);
const daily = ref(null);
const err = ref('');
const showAll = ref(false);

const visibleTopics = computed(function () {
  return showAll.value ? topics.value : topics.value.slice(0, 5);
});

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = function (n) { return String(n).padStart(2, '0'); };
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function load() {
  loading.value = true;
  err.value = '';
  try {
    const r = await api.aihot('all');
    topics.value = r.topics || [];
    daily.value = r.daily || null;
  } catch (e) {
    err.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="panel aihot-panel">
    <div class="trend-head">
      <h2>AI 热点时间线</h2>
      <span class="badge accent">AIHOT 精选</span>
      <div class="spacer"></div>
      <span v-if="daily && daily.date" class="badge">{{ daily.date }}</span>
      <button class="chip" @click="load">刷新</button>
    </div>

    <div v-if="loading" class="empty" style="padding:28px">加载中…</div>
    <div v-else-if="err" class="empty" style="padding:28px">
      <div class="empty-sub">拉取失败：{{ err }}</div>
      <div class="hint" style="margin-top:8px">AIHOT 是外部公开服务，可能临时不可达；本地数据不受影响。</div>
    </div>

    <template v-else>
      <div v-if="daily && daily.lead" class="ah-lead">
        <div class="ah-lead-tag">
          今日头条
          <span v-if="daily.lead.source" class="ah-lead-src">· {{ daily.lead.source }}</span>
        </div>
        <h3>
          <a v-if="daily.lead.url" :href="daily.lead.url" target="_blank" rel="noopener">{{ daily.lead.title }}</a>
          <span v-else>{{ daily.lead.title }}</span>
        </h3>
        <p>{{ daily.lead.leadParagraph }}</p>
        <div class="ah-lead-actions">
          <a v-if="daily.lead.url" :href="daily.lead.url" target="_blank" rel="noopener" class="ah-link">阅读原文 ↗</a>
          <a v-if="daily.dailyUrl" :href="daily.dailyUrl" target="_blank" rel="noopener" class="ah-link muted">AIHOT 日报 ↗</a>
        </div>
      </div>

      <div class="ah-timeline">
        <div v-for="t in visibleTopics" :key="t.rank" class="ah-item">
          <div class="ah-rank" :class="'r' + (t.rank <= 3 ? t.rank : 'rest')">{{ t.rank }}</div>
          <div class="ah-body">
            <a class="ah-title" :href="t.url" target="_blank" rel="noopener">{{ t.title }}</a>
            <div class="ah-meta">
              <span v-if="t.latestAt">{{ fmtTime(t.latestAt) }}</span>
              <span v-if="t.sourceCount" class="ah-src-count">{{ t.sourceCount }} 家报道</span>
              <span v-if="t.signalCount">{{ t.signalCount }} 个信号</span>
            </div>
            <div v-if="(t.sourceNames || []).length" class="ah-sources">
              <span v-for="(s, i) in t.sourceNames.slice(0, 3)" :key="i" class="tag">{{ s }}</span>
              <span v-if="t.sourceNames.length > 3" class="tag">+{{ t.sourceNames.length - 3 }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="topics.length > 5" class="ah-more">
        <button class="chip" @click="showAll = !showAll">
          {{ showAll ? '收起' : '查看全部 ' + topics.length + ' 条' }}
        </button>
      </div>

      <div v-if="daily && (daily.highlights || []).length" class="ah-highlights">
        <h4>本期精选</h4>
        <div v-for="h in daily.highlights" :key="h.id || h.title" class="ah-hl-item">
          <a :href="h.url" target="_blank" rel="noopener">{{ h.title }}</a>
          <p>{{ h.summary }}</p>
          <div v-if="h.source" class="ah-hl-src">{{ h.source }}</div>
        </div>
      </div>

      <div v-if="daily && (daily.sections || []).length" class="ah-daily">
        <div v-for="(sec, si) in daily.sections" :key="si" class="ah-sec">
          <h4>{{ sec.label }}</h4>
          <div v-for="(it, ii) in sec.items" :key="ii" class="ah-sec-item">
            <a v-if="it.url" :href="it.url" target="_blank" rel="noopener">{{ it.title }}</a>
            <span v-else class="ah-sec-title">{{ it.title }}</span>
            <p>{{ it.summary }}</p>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

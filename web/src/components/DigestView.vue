<script setup>
// 今日日报：把当期 100+ 条压缩成一页可读的日报。
//
// 设计契约 第三节。顶部必须如实标明 generatedBy：
//   ai       → 「本日报由 AI 生成」
//   template → 「本日报由规则生成（未配置 AI）」
// 两者绝不混淆——用户要能一眼看出这份日报是怎么来的。
//
// 无日报时显示引导（不是空列表），并且引导里要给出「怎么才能有」的具体动作。
import { ref, computed, onMounted, watch, inject } from 'vue';
import { api } from '../api.js';
import { moduleColor } from '../theme.js';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');

const loading = ref(false);
const generating = ref(false);
const error = ref('');
const digest = ref(null);
const dates = ref([]);
const todayStr = ref('');
const aiReady = ref(false);
const aiReason = ref('');
const date = ref('');

const isAi = computed(function () { return digest.value && digest.value.generatedBy === 'ai'; });

const byLabel = computed(function () {
  if (!digest.value) return '';
  return isAi.value ? '本日报由 AI 生成' : '本日报由规则生成（未配置 AI）';
});

const statsLine = computed(function () {
  const s = (digest.value && digest.value.stats) || {};
  return '共 ' + (s.total || 0) + ' 条 · 开源 ' + (s.repos || 0) + ' · 资讯 ' + (s.articles || 0);
});

function fmtDate(d) {
  if (!d) return '';
  const parts = String(d).split('-');
  if (parts.length !== 3) return d;
  return parts[0] + ' 年 ' + Number(parts[1]) + ' 月 ' + Number(parts[2]) + ' 日';
}

async function loadIndex() {
  loading.value = true;
  error.value = '';
  try {
    const r = await api.digestIndex();
    dates.value = r.dates || [];
    todayStr.value = r.today || '';
    aiReady.value = !!r.aiReady;
    aiReason.value = r.aiReason || '';
    // 默认打开：今天有就看今天，否则看最新一期
    if (!date.value) {
      date.value = (r.dates || []).indexOf(r.today) !== -1 ? r.today : (r.latest || r.today || '');
    }
    if (r.digest && r.digest.date === date.value) {
      digest.value = r.digest;
    } else if (date.value) {
      await loadDate(date.value);
    }
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function loadDate(d) {
  if (!d) return;
  loading.value = true;
  error.value = '';
  try {
    const r = await api.digest(d);
    digest.value = r.digest || null;
    if (digest.value && dates.value.indexOf(d) === -1) {
      dates.value = [d].concat(dates.value).sort().reverse();
    }
  } catch (e) {
    // 404 是正常状态（当天还没采集），不当作错误弹窗
    digest.value = null;
    error.value = e.status === 404 ? '' : e.message;
    if (e.status === 404) error.value = e.message;
  } finally {
    loading.value = false;
  }
}

function pickDate(d) {
  if (!d || d === date.value) return;
  date.value = d;
  loadDate(d);
}

async function regenerate() {
  if (!date.value) return;
  generating.value = true;
  try {
    const r = await api.generateDigest({ date: date.value });
    digest.value = r.digest || null;
    if (dates.value.indexOf(date.value) === -1) {
      dates.value = [date.value].concat(dates.value).sort().reverse();
    }
    toast(r.digest && r.digest.generatedBy === 'ai'
      ? '日报已用 AI 重新生成'
      : '日报已用规则重新生成', 'ok');
  } catch (e) {
    toast('生成失败：' + e.message, 'err');
  } finally {
    generating.value = false;
  }
}

onMounted(loadIndex);
// 采集完成后 App 会 bump()，这里重新拉一次（新日报可能刚生成好）
watch(function () { return props.refreshKey; }, function (v, old) {
  if (v !== old) loadIndex();
});

defineExpose({ loadIndex });
</script>

<template>
  <section>
    <div class="panel dg-panel">
      <div class="dg-head">
        <div class="dg-head-main">
          <h2>今日日报</h2>
          <span v-if="digest" class="badge" :class="isAi ? 'accent' : 'muted'">{{ byLabel }}</span>
        </div>
        <div class="dg-head-actions">
          <select
            v-if="dates.length > 1"
            :value="date"
            aria-label="选择日报日期"
            @change="pickDate($event.target.value)"
          >
            <option v-for="d in dates" :key="d" :value="d">{{ d }}{{ d === todayStr ? '（今天）' : '' }}</option>
          </select>
          <button class="sm" :disabled="generating || !date" @click="regenerate">
            {{ generating ? '生成中…' : '重新生成' }}
          </button>
        </div>
      </div>

      <!-- 加载中 -->
      <div v-if="loading" class="hint" style="padding:20px 0">正在读取日报…</div>

      <!-- 无日报：引导（不是空列表） -->
      <div v-else-if="!digest" class="dg-empty">
        <div class="dg-empty-icon" aria-hidden="true">▤</div>
        <div class="dg-empty-title">
          {{ error || (date ? '还没有 ' + fmtDate(date) + ' 的日报' : '还没有生成过日报') }}
        </div>
        <div class="dg-empty-body">
          <p v-if="error && /没有.*采集数据/.test(error)">
            日报是从当天的采集结果里生成的。<b>先跑一次采集</b>，日报会自动出现。
          </p>
          <p v-else>
            日报在每次采集完成后自动生成，把当天的 100+ 条内容压缩成一页可读的摘要。
          </p>
          <div class="dg-empty-actions">
            <button class="primary" :disabled="generating || !date" @click="regenerate">
              {{ generating ? '生成中…' : '用现有数据生成' }}
            </button>
          </div>
          <p class="hint" style="margin-top:12px">
            不需要 API Key：没有配置 AI 时，日报会用规则拼装（导语 + 每领域 top 5 + 一句话理由），
            内容完整可读。
          </p>
        </div>
      </div>

      <template v-else>
        <!-- 元信息条：生成方式 + 统计 -->
        <div class="dg-meta">
          <span class="dg-meta-by" :class="isAi ? 'ai' : 'rule'">
            <span class="dg-dot" aria-hidden="true"></span>
            {{ byLabel }}
          </span>
          <span class="dg-sep">·</span>
          <span>{{ statsLine }}</span>
          <span v-if="digest.meta && digest.meta.model" class="dg-sep">·</span>
          <span v-if="digest.meta && digest.meta.model" class="dg-model">{{ digest.meta.model }}</span>
        </div>
        <div v-if="digest.meta && digest.meta.aiError" class="dg-note warn">
          {{ digest.meta.note }}
        </div>
        <div v-else-if="digest.meta && digest.meta.note && !isAi" class="dg-note">
          {{ digest.meta.note }}
        </div>

        <!-- 导语 -->
        <p v-if="digest.lead" class="dg-lead">{{ digest.lead }}</p>

        <!-- 按领域分节。标题左侧的色带和雷达页卡片同源（moduleColor），
             让「这个领域是红的/紫的」在两页之间保持一致，用户扫视时不用重新学。 -->
        <div v-if="(digest.sections || []).length" class="dg-sections">
          <section v-for="sec in digest.sections" :key="sec.domain" class="dg-section">
            <div class="dg-sec-head" :style="{ borderLeftColor: moduleColor(sec.domain) }">
              <h3>{{ sec.title }}</h3>
              <span class="dg-sec-count">{{ sec.count }} 条</span>
              <span v-if="sec.items.length < sec.count" class="dg-sec-more">
                展示前 {{ sec.items.length }} 条
              </span>
            </div>
            <ol class="dg-items">
              <li v-for="(it, i) in sec.items" :key="(it.id || it.url || i)" class="dg-item">
                <div class="dg-item-head">
                  <span v-if="it.level === 'top'" class="badge err" title="今日重要度最高">重点</span>
                  <span v-else-if="it.level === 'high'" class="badge warn">关注</span>
                  <a
                    class="dg-item-title"
                    :href="it.url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >{{ it.title }}</a>
                  <span v-if="it.kind === 'repo' && it.stars" class="dg-item-num">★{{ it.stars }}</span>
                  <span v-else-if="it.kind !== 'repo' && it.points" class="dg-item-num">{{ it.points }} 分</span>
                </div>
                <div v-if="it.why" class="dg-item-why">{{ it.why }}</div>
                <div class="dg-item-meta">
                  <span v-if="it.source">{{ it.source }}</span>
                  <span v-for="(s, si) in (it.signals || [])" :key="si" class="dg-signal">{{ s }}</span>
                </div>
              </li>
            </ol>
          </section>
        </div>

        <div v-else class="hint" style="padding:18px 0">
          当天的采集结果里没有可归入领域的内容。检查一下领域配置，或者换个资讯源。
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.dg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.dg-head-main { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dg-head-main h2 { margin: 0; }
.dg-head-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.dg-head-actions select { width: auto; min-width: 150px; }

.dg-meta {
  display: flex;
  gap: 7px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--ink-4);
  margin-top: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line-soft);
}
.dg-meta-by { display: inline-flex; align-items: center; gap: 5px; font-weight: 550; }
.dg-meta-by.ai { color: var(--accent-ink); }
.dg-meta-by.rule { color: var(--ink-3); }
.dg-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dg-sep { opacity: .4; }
.dg-model { font-family: var(--font-mono); font-size: 11px; }

.dg-note {
  margin-top: 10px;
  padding: 7px 11px;
  border-radius: 6px;
  background: var(--bg-sunk);
  font-size: 11.5px;
  color: var(--ink-3);
  line-height: 1.6;
}
.dg-note.warn { background: var(--amber-soft); color: var(--amber-ink); }

.dg-lead {
  margin: 16px 0 4px;
  font-size: 14px;
  line-height: 1.85;
  color: var(--ink-2);
  font-family: var(--font-serif);
}

.dg-sections { margin-top: 22px; display: flex; flex-direction: column; gap: 26px; }
.dg-section { }
.dg-sec-head {
  display: flex;
  align-items: baseline;
  gap: 9px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding-left: 9px;
  border-left: 3px solid var(--line-strong);
}
.dg-sec-head h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--ink); }
.dg-sec-count { font-size: 11.5px; color: var(--ink-4); font-family: var(--font-mono); }
.dg-sec-more { font-size: 11px; color: var(--ink-4); }

.dg-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.dg-item {
  padding: 2px 0 2px 13px;
  border-left: 2px solid var(--line-soft);
  transition: border-color .2s var(--ease), background-color .2s var(--ease);
  border-radius: 0 6px 6px 0;
}
.dg-item:hover {
  border-left-color: var(--accent);
  background: linear-gradient(90deg, var(--accent-soft), transparent 70%);
}
.dg-item-head { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; }
.dg-item-title {
  font-size: 13.5px;
  font-weight: 570;
  color: var(--ink);
  text-decoration: none;
  line-height: 1.55;
  letter-spacing: -.005em;
}
.dg-item-title:hover { color: var(--accent-ink); text-decoration: underline; text-underline-offset: 2px; }
.dg-item-num {
  font-size: 11px;
  color: var(--ink-4);
  font-family: var(--font-mono);
  padding: 0 5px;
  border-radius: 4px;
  background: var(--bg-sunk);
}
.dg-item-why {
  font-size: 12.5px;
  color: var(--ink-3);
  line-height: 1.72;
  margin-top: 4px;
  /* why 前面加一条极淡的主色竖线，把「为什么值得看」和标题分开 */
  padding-left: 8px;
  border-left: 1px solid var(--line);
}
.dg-item-meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
  font-size: 10.5px;
  color: var(--ink-4);
  align-items: center;
}
.dg-signal {
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--bg-sunk);
  border: 1px solid var(--line-soft);
}

/* 「重点 / 关注」标签：原来是实心方块，太重。
   改成「小圆点 + 字」的轻标记，靠颜色区分层级，不抢标题的视觉重量。 */
.dg-item .badge.err,
.dg-item .badge.warn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px 1px 6px;
  font-size: 10.5px;
  font-weight: 600;
  border-radius: 5px;
  letter-spacing: .01em;
  flex-shrink: 0;
}
.dg-item .badge.err::before,
.dg-item .badge.warn::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.dg-empty { padding: 34px 20px 26px; text-align: center; }
.dg-empty-icon { font-size: 30px; opacity: .3; margin-bottom: 10px; }
.dg-empty-title { font-size: 14px; font-weight: 560; color: var(--ink-2); margin-bottom: 8px; }
.dg-empty-body { max-width: 460px; margin: 0 auto; font-size: 12.5px; color: var(--ink-3); line-height: 1.8; }
.dg-empty-body p { margin: 0 0 6px; }
.dg-empty-actions { margin-top: 14px; }
</style>

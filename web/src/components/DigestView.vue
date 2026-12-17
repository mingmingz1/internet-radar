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

/**
 * why 文案里是否已经提到来源名。
 *
 * 后端 whyOf() 经常产出「来自 Hacker News。」这种句子，
 * 下面元信息行又挂一个「Hacker News」标签，同一条信息说了两遍。
 * 这里做去重：why 里提到了就不再单独显示来源。
 */
function whyHasSource(it) {
  const why = String((it && it.why) || '');
  const src = String((it && it.source) || '').trim();
  if (!why || !src) return false;
  return why.indexOf(src) !== -1;
}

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
          <!-- 生成方式不再挂成标题旁的徽章。
               原来这里写「本日报由规则生成（未配置 AI）」，而顶栏右侧
               正摆着一个实心「AI 智能采集」按钮——同一屏两处自相矛盾，
               而且把实现细节（有没有配 Key）当状态挂在最显眼处。
               现在只在真的用了 AI 时标一下；规则生成不标（那是默认状态，
               不需要解释），AI 失败回退时由下面的 dg-note 说明。 -->
          <span v-if="isAi" class="badge accent">AI 生成</span>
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
        <!-- 元信息条：只放「规则生成/AI 生成」不说的那部分信息。
             原来这里显示「共 103 条 · 开源 39 · 资讯 64」，而下面导语第一句
             就是「今日收录 103 条（开源 39 条、资讯 64 条）」——
             同一组三个数字隔 30px 写了两遍。现在统计只在导语里出现一次；
             这条只留模型名（AI 生成时才有意义）。 -->
        <div v-if="digest.meta && digest.meta.model" class="dg-meta">
          <span class="dg-model">{{ digest.meta.model }}</span>
        </div>
        <!-- 异常/提示单独一条，只在真的有额外信息时出现（不是每次都来一遍免责声明） -->
        <div v-if="digest.meta && digest.meta.aiError" class="dg-note warn">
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
              <!-- 「展示前 N 条」原来是个死胡同：告诉用户还有 11 条没显示，
                   却不给任何查看入口。现在补一个跳转，带领域筛选去雷达页。
                   这是评审指出的问题——日报每节只给 5 条，用户想看全就没有路。 -->
              <a
                v-if="sec.items.length < sec.count"
                class="dg-sec-more"
                :href="'#radar?module=' + encodeURIComponent(sec.domain)"
                :title="'去雷达页看全部 ' + sec.count + ' 条'"
              >还有 {{ sec.count - sec.items.length }} 条 →</a>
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
                <!-- 元信息行：来源名在 why 里已经出现过就不再重复。
                     实测日报里大量条目 why 是「来自 Hacker News」，
                     下面又挂一个「Hacker News」标签，同一信息说了两遍。 -->
                <div class="dg-item-meta">
                  <span v-if="it.source && !whyHasSource(it)">{{ it.source }}</span>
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
.dg-sec-more {
  font-size: 11px;
  color: var(--ink-4);
  text-decoration: none;
  padding: 2px 7px;
  border-radius: 5px;
  transition: background-color .14s var(--ease), color .14s var(--ease);
}
.dg-sec-more:hover {
  color: var(--accent-ink);
  background: var(--accent-soft);
}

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

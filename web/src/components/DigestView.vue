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
import AppIcon from './AppIcon.vue';
import DigestAtlas from './DigestAtlas.vue';
import { moduleColor } from '../theme.js';
import { formatGroup, formatWeekly, toWordHtml, toCsv, downloadText, copyText, todayStamp } from '../utils/briefFormat.js';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');
const displayMode = inject('displayMode', null);
const setDisplayMode = inject('setDisplayMode', function () {});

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

const aiWriteOpen = ref(false);

const aiPromptText = computed(function () {
  const d = date.value || todayStr.value || '';
  const origin = (typeof window !== 'undefined' && window.location && window.location.origin) || 'http://127.0.0.1:8790';
  return [
    '请帮我生成「互联网雷达」的 AI 精写日报（日期：' + d + '），不要用我本机配置的 API Key（已欠费），请用你自己的模型亲自撰写。',
    '',
    '【方法一：优先，走 MCP 工具】（若你已连接 internet-radar 的 MCP）',
    '1. 调用 radar_digest_generate，参数 { date: "' + d + '" }，它会返回候选材料包（mode=caller-write）。',
    '2. 你亲自阅读材料，写一个 2-3 句有判断力的中文导语 lead；每个领域从候选里挑 3-5 条，写 30-50 字中文推荐理由 why（说清为什么值得看，不复述标题、不编造数字）。',
    '3. 调用 radar_digest_save，参数 { date: "' + d + '", lead, sections: [{ domain, picks: [{ i, why }] }], model: "你的模型名" } 保存为正式日报。',
    '',
    '【方法二：无需 MCP，直接走本机 HTTP 接口】',
    '1. 执行：curl -s "' + origin + '/api/digest/ai-material?date=' + d + '" 获取候选材料 JSON。',
    '2. 你亲自写好 lead 和每领域 picks 后，把草稿 JSON 存成临时文件 draft.json，再执行：',
    '   curl -s -X POST "' + origin + '/api/digest/save-ai" -H "Content-Type: application/json" --data-binary @draft.json',
    '   draft.json 格式：{"date":"' + d + '","lead":"...","sections":[{"domain":"领域id","picks":[{"i":1,"why":"..."}]}],"model":"你的模型名"}',
    '',
    '保存成功后回复我「日报已更新」即可。'
  ].join('\n');
});

async function copyAiPrompt() {
  const ok = await copyText(aiPromptText.value);
  if (ok) {
    aiWriteOpen.value = false;
    toast('生成指令已复制，直接粘贴（Ctrl+V）发给 AI 助手即可', 'ok');
  } else {
    toast('自动复制失败，请手动选中指令复制', 'err');
  }
}

async function refreshAfterAiWrite() {
  await loadDate(date.value);
  if (isAi.value) toast('已加载最新的 AI 精写日报', 'ok');
  else toast('刷新后仍是规则版：请确认助手那边已提示「保存成功」', 'info');
}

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

/**
 * 过滤掉没有信息量的信号标签。
 *
 * 「热度较高」和标题旁的「489 分」说的是同一件事，
 * 两条都挂等于同一信息说两遍——而且它是最无聊的一条，
 * 会把真正有价值的信号（增长快、极新、多家报道）挤下去。
 */
function usefulSignals(it) {
  const skip = /^(热度较高|高热度|一般|较低)$/;
  return ((it && it.signals) || []).filter(function (s) {
    const t = String(s || '').trim();
    return t && !skip.test(t);
  });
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

const digestItems = computed(function () {
  if (!digest.value || !Array.isArray(digest.value.sections)) return [];
  const out = [];
  for (const sec of digest.value.sections) {
    for (const it of (sec.items || [])) {
      out.push({
        title: it.title,
        summary: it.why || '',
        url: it.url || '',
        source: it.source || sec.title || '',
        module: sec.domain || ''
      });
    }
  }
  return out;
});

const aiErrShort = computed(function () {
  const raw = String((digest.value && digest.value.meta && digest.value.meta.aiError) || '');
  if (/402|insufficient|balance|额度/i.test(raw)) return 'API 账户额度不足或计费受限（402）';
  if (/401|403|key/i.test(raw)) return 'API Key 无效或未授权';
  return '接口连接异常';
});

async function copyDigest(kind) {
  const list = digestItems.value;
  if (!list.length) { toast('当前日报没有可导出的条目', 'info'); return; }
  let text = '';
  let label = '';
  if (kind === 'group') {
    text = formatGroup(list, { title: '资讯日报 ' + (digest.value.date || todayStamp()), includeSummary: true });
    label = '群发版日报（含一句话摘要和链接）';
  } else {
    // 纯要点版：只有标题和链接，发群清爽不刷屏
    text = formatGroup(list, { title: '资讯日报 ' + (digest.value.date || todayStamp()), includeSummary: false });
    label = '简洁版日报（标题 + 链接）';
  }
  const ok = await copyText(text);
  toast(ok ? ('已复制' + label + '，直接粘贴到微信群/邮件即可') : '复制失败，请重试', ok ? 'ok' : 'err');
}

function exportDigest(kind) {
  const list = digestItems.value;
  if (!list.length) { toast('当前日报没有可导出的条目', 'info'); return; }
  const d = digest.value.date || todayStamp();
  if (kind === 'word') {
    const title = '资讯日报（' + d + '）';
    downloadText('资讯日报-' + d + '.doc', toWordHtml(title, list, { lead: digest.value.lead || '' }), 'application/msword;charset=utf-8');
  } else {
    downloadText('资讯日报-' + d + '.csv', toCsv(list), 'text/csv;charset=utf-8');
  }
  toast('已开始下载，可直接用 Office / WPS 打开', 'ok');
}

onMounted(loadIndex);
// 采集完成后 App 会 bump()，这里重新拉一次（新日报可能刚生成好）
watch(function () { return props.refreshKey; }, function (v, old) {
  if (v !== old) loadIndex();
});

defineExpose({ loadIndex });
</script>

<template>
  <section class="digest-shell">
    <!-- 页面头部：和「今日雷达」「时间线」用同一套结构（英文小标 + 中文标题 + 一句话）。
         之前日报的头部塞在 .panel 里，和另外两页的裸头部不在一个层级上，
         切页时页面顶部会「跳」一下。 -->
    <div class="page-head">
      <div class="page-head-main">
        <h2>今日日报</h2>
        <p class="page-head-sub">把今天收录的 100+ 条压成一页，每条附一句「为什么值得看」。</p>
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

    <!-- 全站展示模式的本页提示：图谱模式下日报改用「领域星图」呈现 -->
    <div v-if="displayMode && displayMode === 'graph' && digest" class="dg-graph-banner">
      <AppIcon name="atlas" :size="14" />
      <span>图谱模式：日报按领域星团呈现，点节点看「为什么值得看」；切回列表可继续复制发群 / 导出。</span>
    </div>

    <div class="panel dg-panel">
      <div class="dg-head">
        <div class="dg-head-main">
          <!-- 生成方式不再挂成标题旁的徽章。
               原来这里写「本日报由规则生成（未配置 AI）」，而顶栏右侧
               正摆着一个实心「AI 智能采集」按钮——同一屏两处自相矛盾，
               而且把实现细节（有没有配 Key）当状态挂在最显眼处。
               现在只在真的用了 AI 时标一下；规则生成不标（那是默认状态，
               不需要解释），AI 失败回退时由下面的 dg-note 说明。 -->
          <span v-if="isAi" class="badge accent">AI 生成</span>
          <span v-else-if="digest" class="dg-rule-label">规则版 · 可免费升级 AI 精写</span>
        </div>
      </div>

      <!-- 加载中 -->
      <div v-if="loading" class="loading-note" style="padding:20px 0">正在读取日报…</div>

      <!-- 无日报：引导（不是空列表） -->
      <div v-else-if="!digest" class="dg-empty">
        <div class="empty-icon" aria-hidden="true"><AppIcon name="digest" :size="24" /></div>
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
        <div v-if="isAi && digest.meta && digest.meta.model" class="dg-meta">
          <span class="dg-model">供稿模型：{{ digest.meta.model }}</span>
        </div>
        <!-- AI 摘要失败时给出人话解释和出路，不把原始报错甩给用户 -->
        <div v-if="digest.meta && digest.meta.aiError" class="dg-note warn" :title="digest.meta.note || ''">
          <span>API 账户额度不足（{{ aiErrShort }}），当前为本地规则版（内容完整可读）。不用充钱也可以 <button class="dg-inline-btn" @click="aiWriteOpen = true">免费借 AI 助手精写 →</button>，或去「<a href="#settings">设置</a>」检查 Key。</span>
        </div>

        <!-- 一键交付：复制发群 / 导出 Office 文件（图谱模式不需要整期交付条） -->
        <div v-if="displayMode !== 'graph'" class="dg-deliver-bar">
          <span class="dg-deliver-label">把这期日报交出去</span>
          <div class="dg-deliver-btns">
            <button class="dg-btn ai-free-btn" :class="{ 'is-ink': !isAi }" title="借用你正在用的 AI 助手模型亲自撰写日报，不消耗本机 API Key" @click="aiWriteOpen = true">AI 免费精写</button>
            <button class="dg-btn primary" :disabled="!digestItems.length" @click="copyDigest('group')">复制群发版</button>
            <button class="dg-btn" :disabled="!digestItems.length" title="只带标题和链接，发群不刷屏" @click="copyDigest('short')">复制简洁版</button>
            <button class="dg-btn" :disabled="!digestItems.length" @click="exportDigest('word')">导出 Word</button>
            <button class="dg-btn" :disabled="!digestItems.length" @click="exportDigest('csv')">导出 Excel</button>
          </div>
        </div>

        <!-- 导语（图谱模式放在星图下方，先给视觉，再给文字） -->
        <p v-if="digest.lead && displayMode !== 'graph'" class="dg-lead">{{ digest.lead }}</p>

        <!-- 图谱模式：日报的领域星图（复用同一套玻璃 + 主色几何） -->
        <DigestAtlas v-if="displayMode && displayMode === 'graph'" :sections="digest.sections || []" :lead="digest.lead || ''" />

        <!-- 按领域分节。标题左侧的色带和雷达页卡片同源（moduleColor），
             让「这个领域是红的/紫的」在两页之间保持一致，用户扫视时不用重新学。 -->
        <div v-else-if="(digest.sections || []).length" class="dg-sections">
          <section v-for="sec in digest.sections" :key="sec.domain" class="dg-section">
            <div class="dg-sec-head">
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
                     下面又挂一个「Hacker News」标签，同一信息说了两遍。
                     信号标签也过滤掉「热度较高」这种——它和标题旁的分数说的是同一件事，
                     挂两遍只会让真正的信号（增长快、极新）被淹没。 -->
                <div class="dg-item-meta">
                  <span v-if="it.source && !whyHasSource(it)">{{ it.source }}</span>
                  <span v-for="(s, si) in usefulSignals(it)" :key="si" class="dg-signal">{{ s }}</span>
                </div>
              </li>
            </ol>
          </section>
        </div>

        <div v-else class="hint" style="padding:18px 0">
          当天的采集结果里没有可归入领域的内容。检查一下领域配置，或者换个资讯源。
        </div>

        <p v-if="digest.lead && displayMode === 'graph'" class="dg-lead" style="margin-top:16px">{{ digest.lead }}</p>
      </template>
    </div>
  
    <!-- AI 免费精写：借用当前 AI 助手（WorkBuddy 等）的模型，不花本机 API Key -->
    <div v-if="aiWriteOpen" class="modal-mask" role="dialog" aria-modal="true" aria-label="AI 免费精写日报" @click.self="aiWriteOpen = false" @keydown.esc="aiWriteOpen = false">
      <div class="modal dg-ai-modal">
        <h3>用 AI 免费精写这份日报</h3>
        <p class="dg-ai-desc">
          借用你正在用的 AI 助手（如 WorkBuddy）自己的模型来写，<b>完全不消耗本机 API Key</b>，也不受欠费 402 影响。
          模型会读完今天的候选条目，亲自写导语和每条的「为什么值得看」，保存后替换这份规则版。
        </p>
        <div class="dg-ai-steps">
          <div><b>1.</b> 点下方「复制生成指令」，粘贴发送给你的 AI 助手对话窗口。</div>
          <div><b>2.</b> 等助手回复「日报已更新 / 已保存」，回来点「刷新看最新日报」。</div>
        </div>
        <textarea class="dg-ai-prompt" :value="aiPromptText" rows="9" readonly aria-label="AI 日报生成指令" @focus="$event.target.select()"></textarea>
        <div class="dg-ai-modal-actions">
          <button class="primary" @click="copyAiPrompt">复制生成指令</button>
          <button @click="refreshAfterAiWrite">刷新看最新日报</button>
          <button class="dg-ai-close" @click="aiWriteOpen = false">关闭</button>
        </div>
        <div class="dg-ai-alt" v-if="aiReady || date">
          本机 Key 已充值恢复？也可以
          <button class="dg-inline-btn" :disabled="generating" @click="aiWriteOpen = false; regenerate()">直接用本机 Key 重新生成</button>。
        </div>
      </div>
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
.dg-head:empty, .dg-head-main:empty { display: none; }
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
.dg-meta-by { display: inline-flex; align-items: center; gap: 5px; font-weight: 500; }
.dg-meta-by.ai { color: var(--accent-ink); }
.dg-meta-by.rule { color: var(--ink-3); }
.dg-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.dg-sep { opacity: .4; }
.dg-model { font-family: var(--font-mono); font-size: 11px; }

.dg-note {
  margin-top: 10px;
  padding: 7px 11px;
  border-radius: 8px;
  background: var(--bg-sunk);
  font-size: 11.5px;
  color: var(--ink-3);
  line-height: 1.6;
}
.dg-note.warn { background: var(--amber-soft); color: var(--amber-ink); }

/* 导语：日报的「一句话结论」。
   原来用衬线体（--font-serif），在通篇无衬线的界面里显得像引用块，
   而且和下面条目正文的字重一样——导语应该是**这一页最醒目的一段话**，
   所以改成无衬线 + 稍大字号 + 左边主色竖线，一眼看出「这是总结」。 */
.dg-lead {
  margin: 14px 0 6px;
  padding: 12px 16px;
  font-size: 14.5px;
  line-height: 1.85;
  color: var(--ink);
  font-weight: 500;
  background: #FCFBF9;
  border-left: 2px solid var(--ink);
  border-radius: 0;
}

.dg-sections { margin-top: 26px; display: flex; flex-direction: column; gap: 30px; }
.dg-section { }
/* 分节标题：色带 + 名称 + 条数，一行说完，不换行 */
.dg-sec-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding-left: 11px;
  border-left: 3px solid var(--line-strong);
}
.dg-sec-head h3 {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--ink);
  letter-spacing: -.012em;
}
.dg-sec-count { font-size: 11.5px; color: var(--ink-4); font-family: var(--font-mono); }
.dg-sec-more {
  font-size: 11px;
  color: var(--ink-4);
  text-decoration: none;
  padding: 2px 7px;
  border-radius: 8px;
  transition: background-color .14s var(--ease), color .14s var(--ease);
}
.dg-sec-more:hover {
  color: var(--accent-ink);
  background: var(--accent-soft);
}

/* 条目：原来是「左侧一条淡竖线 + 灰色文字」的连续列表，
   20 条排下来就是一整片灰。改成卡片：白底 + 边框，
   标题是卡里最重的元素，「为什么值得看」压低一档但仍可读。 */
.dg-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 9px; }
.dg-item {
  padding: 12px 15px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  border-radius: 10px;
  transition: border-color .18s var(--ease), background-color .18s var(--ease), box-shadow .2s var(--ease);
}
.dg-item:hover {
  border-color: var(--line-strong);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
}
.dg-item-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.dg-item-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
  text-decoration: none;
  line-height: 1.55;
  letter-spacing: -.008em;
}
.dg-item-title:hover { color: var(--accent-ink); text-decoration: underline; text-underline-offset: 2px; }
.dg-item-num {
  font-size: 11px;
  color: var(--ink-4);
  font-family: var(--font-mono);
  padding: 0 5px;
  border-radius: 8px;
  background: var(--bg-sunk);
}
/* 「为什么值得看」：用左竖线+浅色底和标题分开，
   但不再用更大的字号抢戏——它是辅助信息。 */
.dg-item-why {
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.72;
  margin-top: 6px;
  padding-left: 9px;
  border-left: 2px solid var(--line);
}
.dg-item-meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 7px;
  font-size: 10.5px;
  color: var(--ink-4);
  align-items: center;
}
.dg-signal {
  padding: 1px 7px;
  border-radius: 8px;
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
  border-radius: 8px;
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
.dg-empty-title { font-size: 14px; font-weight: 600; color: var(--ink); margin-bottom: 8px; }
.dg-graph-banner {
  display: flex; align-items: center; gap: 9px; padding: 9px 14px; margin-bottom: 12px;
  border-radius: var(--radius); background: var(--accent-soft);
  border: 1px solid rgba(var(--accent-rgb),.16); font-size: 12.5px; color: var(--ink-2);
}
.dg-graph-banner > span { flex: 1; }
.dg-graph-banner > svg { color: var(--accent-ink); }
.dg-empty-body { max-width: 460px; margin: 0 auto; font-size: 12.5px; color: var(--ink-3); line-height: 1.8; }
.dg-empty-body p { margin: 0 0 6px; }
.dg-empty-actions { margin-top: 14px; }

/* 可读性精调：卡片框随字号同步放宽，不再大框小字 */
.dg-model { font-size: 12.5px; }
.dg-note { font-size: 13px; padding: 8px 12px; }
.dg-lead { font-size: 15.5px; }
.dg-sec-head h3 { font-size: 16px; }
.dg-sec-count { font-size: 13px; color: var(--ink-3); }
.dg-sec-more { font-size: 13px; color: var(--accent-ink); }
.dg-items { gap: 10px; }
.dg-item { padding: 14px 18px; }
.dg-item-title { font-size: 15px; line-height: 1.55; }
.dg-item-num { font-size: 12.5px; }
.dg-item-why { font-size: 13.5px; line-height: 1.7; margin-top: 8px; }
.dg-item-meta { font-size: 12.5px; margin-top: 8px; color: var(--ink-3); }
.dg-signal { font-size: 12px; padding: 2px 8px; }
.dg-item .badge.err, .dg-item .badge.warn { font-size: 12px; padding: 2px 8px; }
.dg-empty-body { font-size: 14px; }

/* ---------- Signal 编辑排版：发丝线分条，去掉卡中卡和胶囊徽章 ---------- */
.digest-shell :deep(.dg-panel) {
  border-radius: 12px;
  box-shadow: none;
  border: 1px solid var(--line);
  padding: 24px 28px 12px;
}
.dg-lead {
  margin: 4px 0 6px;
  padding: 14px 0 14px 18px;
  font-size: 15.5px;
  line-height: 1.85;
  font-weight: 500;
  color: var(--ink);
  background: transparent;
  border-left: 2px solid var(--ink);
  border-radius: 0;
}
.dg-note {
  border-radius: 6px;
  background: var(--bg-sunk);
  border: 1px solid var(--line-soft);
  color: var(--ink-3);
}
.dg-note.warn { background: var(--bg-sunk); color: var(--ink-3); border-left: 2px solid var(--amber); }
.dg-sections { margin-top: 22px; gap: 28px; }
.dg-sec-head {
  border-left: 0 !important;
  padding-left: 0 !important;
  margin-bottom: 4px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
  align-items: baseline;
}
.dg-sec-head h3 { font-size: 16.5px; font-weight: 600; letter-spacing: -.015em; }
.dg-sec-count { font-size: 13px; color: var(--ink-4); margin-left: 2px; }
.dg-sec-more { font-size: 13px; color: var(--ink-3); margin-left: auto; padding: 2px 0; }
.dg-sec-more:hover { background: transparent; color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
.dg-items { gap: 0; }
.dg-item {
  background: transparent !important;
  border: 0 !important;
  border-bottom: 1px solid var(--line-soft) !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  padding: 15px 0 !important;
  transform: none !important;
}
.dg-item:last-child { border-bottom: 0 !important; }
.dg-item:hover { background: transparent !important; }
.dg-item-title { font-size: 15.5px; font-weight: 600; letter-spacing: -.01em; color: var(--ink); }
.dg-item-title:hover { color: var(--accent-ink); text-decoration-color: currentColor; }
.dg-item-num { font-size: 13px; font-family: var(--font-mono); color: var(--ink-4); }
.dg-item-why {
  font-size: 13.5px;
  line-height: 1.75;
  margin-top: 6px;
  padding-left: 0;
  border-left: 0;
  color: var(--ink-3);
  max-width: 92ch;
}
.dg-item-meta { font-size: 12.5px; margin-top: 7px; color: var(--ink-4); gap: 10px; }
.dg-signal { background: transparent; border: 0; padding: 0; font-size: 12.5px; color: var(--ink-4); }
.dg-signal::before { content: '·'; margin-right: 8px; color: var(--line-strong); }
.dg-item .badge.err,
.dg-item .badge.warn {
  background: transparent !important;
  border: 0 !important;
  padding: 0 !important;
  border-radius: 0 !important;
  font-size: 12px !important;
  font-weight: 600;
}
.dg-item .badge.err { color: var(--accent-ink) !important; }
.dg-item .badge.warn { color: var(--ink-4) !important; }
.dg-item .badge.err::before,
.dg-item .badge.warn::before { width: 5px; height: 5px; border-radius: 1px; }

/* Signal 收口：导语与提示条去色块 */
.dg-lead { background: transparent !important; border-left: 2px solid var(--ink) !important; padding: 4px 0 4px 14px !important; margin: 12px 0 16px !important; font-size: 14.5px !important; line-height: 1.85 !important; }
.dg-note, .dg-note.warn { background: transparent !important; border: 0 !important; border-left: 2px solid #D6D4CA !important; color: var(--ink-4) !important; border-radius: 0 !important; padding: 2px 0 2px 10px !important; font-size: 12.5px !important; margin: 4px 0 0 !important; }
.dg-model { color: var(--ink-4); font-size: 12.5px; }


.dg-deliver-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  margin: 14px 0 6px; padding: 10px 12px; background: #F7F6F2; border: 1px solid var(--line); border-radius: 8px;
}
.dg-deliver-label { font-size: 13px; font-weight: 600; color: var(--ink-2); }
.dg-deliver-btns { display: flex; flex-wrap: wrap; gap: 7px; }
.dg-btn {
  height: 32px; padding: 0 12px; border-radius: 6px; font-size: 12.5px; font-weight: 600;
  border: 1px solid var(--line-strong); background: #FFFFFF; color: var(--ink); box-shadow: none !important; cursor: pointer;
}
.dg-btn:hover:not(:disabled) { background: var(--bg-sunk); color: var(--ink); transform: none; }
.dg-btn.primary { background: var(--ink); border-color: var(--ink); color: #FFFFFF; }
.dg-btn.primary:hover:not(:disabled) { background: #33332E; border-color: #33332E; color: #FFFFFF; }
.dg-btn.subtle { color: var(--ink-3); font-weight: 500; }
.dg-btn:disabled { opacity: .45; cursor: not-allowed; }

.dg-note.warn a { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }

.dg-rule-label { font-size: 12px; color: var(--ink-4); }
.dg-btn.ai-free-btn { border-color: var(--line-strong); color: var(--ink); }
.dg-btn.ai-free-btn.is-ink { border-color: var(--ink); font-weight: 700; }
.dg-inline-btn {
  border: 0; background: transparent; padding: 0; margin: 0; font-size: inherit; font-weight: 700;
  color: var(--accent-ink); cursor: pointer; box-shadow: none !important; text-decoration: underline; text-underline-offset: 3px;
}
.dg-inline-btn:hover { background: transparent; color: var(--ink); }
.dg-inline-btn:disabled { opacity: .5; cursor: not-allowed; }
.dg-ai-modal { max-width: 620px; }
.dg-ai-modal h3 { margin: 0 0 10px; font-size: 17px; color: var(--ink); }
.dg-ai-desc { margin: 0 0 12px; font-size: 13.5px; line-height: 1.8; color: var(--ink-2); }
.dg-ai-steps { margin-bottom: 12px; font-size: 13px; line-height: 1.9; color: var(--ink-3); background: var(--surface-2); border-radius: 7px; padding: 9px 12px; }
.dg-ai-steps b { color: var(--ink); margin-right: 4px; }
.dg-ai-prompt {
  width: 100%; box-sizing: border-box; font-family: var(--font-mono); font-size: 12px; line-height: 1.65;
  padding: 10px 12px; border: 1px solid var(--line-strong); border-radius: 7px; background: #FCFBF9; color: var(--ink-2);
  resize: vertical; min-height: 170px;
}
.dg-ai-modal-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; align-items: center; }
.dg-ai-close { margin-left: auto; }
.dg-ai-alt { margin-top: 12px; font-size: 12.5px; color: var(--ink-4); }
</style>








<script setup>
// 关键词管理：按领域分组，每条显示「跑了 N 次 / 贡献 M 条 / 入选 K 条」。
//
// 设计契约原则 3：四类关键词全部可增删改查。这里管的是「采集关键词」
// （domains.json 各领域的 keywords），另有全局补充词（keywords.json 的 custom），
// 两者语义不同，界面上必须说清楚，否则用户不知道该把词加在哪。
//
// 零 Key：AI 扩展按钮在没有 Key 时自动退回本地词根表，界面明说「当前是本地词根表建议」。
import { ref, computed, onMounted, inject } from 'vue';
import { api } from '../api.js';
import { verdictOf } from '../domain-ui.js';

const toast = inject('toast');

const domains = ref([]);
const effectiveness = ref(null);
const loading = ref(false);
const busy = ref('');

/** 每个领域的「添加关键词」输入框内容：{ domainId: text } */
const newWord = ref({});
/** 正在编辑的关键词：{ domainId, q } */
const editingKw = ref(null);
const editValue = ref('');

const aiExpanding = ref(false);
const aiResult = ref(null);

/** 全局补充词（keywords.json 的 custom）——与领域词语义不同 */
const globalKw = ref({ enabled: true, custom: [] });
const globalText = ref('');
const globalSaving = ref(false);

async function loadAll() {
  loading.value = true;
  try {
    const [d, e] = await Promise.all([
      api.domains(),
      api.keywordEffectiveness().catch(function () { return null; })
    ]);
    domains.value = d.domains || [];
    effectiveness.value = e;
  } catch (err) { toast('关键词加载失败：' + err.message, 'err'); }
  finally { loading.value = false; }
}

async function loadGlobal() {
  try {
    const r = await api.getKeywords();
    globalKw.value = { enabled: r.enabled !== false, custom: r.custom || [] };
    globalText.value = (r.custom || []).map(function (k) { return typeof k === 'string' ? k : k.q; }).join('\n');
  } catch (e) { /* 忽略 */ }
}

/**
 * 关键词效果索引：domain\u0001q → 统计。
 * effectiveness 返回的是扁平列表，这里建索引，避免每个词都线性查找。
 */
const effectIndex = computed(function () {
  const map = {};
  const items = (effectiveness.value && effectiveness.value.items) || [];
  for (const it of items) map[it.domain + '\u0001' + it.q] = it;
  return map;
});

function effectOf(domainId, q) {
  return effectIndex.value[domainId + '\u0001' + q] || null;
}

/** 合并两个来源的统计：/api/domains 内联的 stats 优先，回退到 effectiveness */
function statsOf(d, k) {
  const inline = k.stats || null;
  const eff = effectOf(d.id, k.q);
  const runs = inline ? inline.runs : (eff ? eff.runs : 0);
  const raw = inline ? inline.raw : (eff ? eff.raw : 0);
  const adopted = inline ? inline.adopted : (eff ? eff.adopted : 0);
  const verdict = (inline && inline.verdict) || (eff && eff.verdict) || 'untested';
  return { runs: runs || 0, raw: raw || 0, adopted: adopted || 0, verdict: verdict };
}

const grouped = computed(function () {
  return domains.value.map(function (d) {
    const kws = (d.keywords || []).map(function (k) {
      return { raw: k, stats: statsOf(d, k) };
    });
    // 有问题的排前面（dead / weak），方便用户一眼看到该换哪个词
    const rank = { dead: 0, weak: 1, untested: 2, ok: 3, good: 4 };
    kws.sort(function (a, b) {
      const ra = rank[a.stats.verdict] == null ? 5 : rank[a.stats.verdict];
      const rb = rank[b.stats.verdict] == null ? 5 : rank[b.stats.verdict];
      if (ra !== rb) return ra - rb;
      return b.stats.adopted - a.stats.adopted;
    });
    return { domain: d, keywords: kws };
  });
});

const deadCount = computed(function () {
  let n = 0;
  for (const g of grouped.value) for (const k of g.keywords) if (k.stats.verdict === 'dead') n++;
  return n;
});

/* ================= 增删改 ================= */

async function addWord(d) {
  const q = String(newWord.value[d.id] || '').trim();
  if (!q) return;
  busy.value = d.id;
  try {
    await api.addDomainKeyword(d.id, { q: q, source: 'manual' });
    newWord.value = Object.assign({}, newWord.value, { [d.id]: '' });
    await loadAll();
    toast('已添加「' + q + '」到「' + d.name + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busy.value = ''; }
}

async function removeWord(d, k) {
  busy.value = d.id;
  try {
    await api.removeDomainKeyword(d.id, k.q);
    await loadAll();
    toast('已删除「' + k.q + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busy.value = ''; }
}

async function toggleWord(d, k) {
  busy.value = d.id;
  try {
    await api.updateDomainKeyword(d.id, { from: k.q, q: k.q, enabled: k.enabled === false });
    await loadAll();
  } catch (e) { toast(e.message, 'err'); }
  finally { busy.value = ''; }
}

function startEdit(d, k) {
  editingKw.value = { domainId: d.id, q: k.q };
  editValue.value = k.q;
}

async function saveEdit(d) {
  const ed = editingKw.value;
  if (!ed) return;
  const next = String(editValue.value || '').trim();
  if (!next) { toast('关键词不能为空', 'err'); return; }
  busy.value = d.id;
  try {
    await api.updateDomainKeyword(d.id, { from: ed.q, q: next });
    editingKw.value = null;
    await loadAll();
    toast('已改为「' + next + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busy.value = ''; }
}

/* ================= AI 扩展（无 Key 走词根表） ================= */

async function expandWithAi(d) {
  aiExpanding.value = true;
  aiResult.value = null;
  try {
    const r = await api.aiExpandKeywords({ domain: d.id, name: d.name });
    aiResult.value = { domain: d, data: r };
  } catch (e) { toast('生成建议失败：' + e.message, 'err'); }
  finally { aiExpanding.value = false; }
}

/** 把 AI/词根表给的候选批量加进该领域 */
async function applyAiSuggestions() {
  const r = aiResult.value;
  if (!r) return;
  const qs = (r.data.queries || []).map(function (x) { return x.q || x.keyword; }).filter(Boolean);
  if (!qs.length) { toast('没有可用的建议词', 'info'); return; }
  busy.value = r.domain.id;
  try {
    const b = await api.addDomainKeywordsBatch(r.domain.id, qs.map(function (q) {
      return { q: q, sort: 'stars', perPage: 20, source: 'ai' };
    }));
    await loadAll();
    aiResult.value = null;
    toast('已保存 ' + b.added + ' 个' + (b.skipped ? '，跳过 ' + b.skipped + ' 个（已存在）' : ''), 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busy.value = ''; }
}

/* ================= 全局补充词 ================= */

async function saveGlobal() {
  globalSaving.value = true;
  try {
    const lines = globalText.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    const r = await api.saveKeywords({ enabled: globalKw.value.enabled, custom: lines });
    globalKw.value = { enabled: r.enabled !== false, custom: r.custom || [] };
    toast('全局补充词已保存，下次采集生效', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { globalSaving.value = false; }
}

onMounted(function () {
  loadAll();
  loadGlobal();
});

defineExpose({ loadAll });
</script>

<template>
  <div class="panel">
    <div class="kw-head">
      <h2>关键词管理</h2>
      <span v-if="deadCount" class="badge warn">{{ deadCount }} 个词没采到内容</span>
    </div>

    <div class="hint kw-intro">
      关键词分两种，加错地方就不会生效：
      <br />
      <b>领域采集词</b>（下面按领域分组）——只在它所属的领域里搜索，有启停和效果统计，<b>推荐用这个</b>。
      <br />
      <b>全局补充词</b>（页面底部）——不属于任何领域，每次采集都会带上，适合临时找点东西。
    </div>

    <div v-if="loading && !domains.length" class="hint">正在读取关键词…</div>

    <!-- 效果总览 -->
    <div v-if="effectiveness && !effectiveness.empty" class="kw-summary">
      <div class="kw-stat">
        <b>{{ effectiveness.summary.keywords }}</b>
        <span>个关键词</span>
      </div>
      <div class="kw-stat">
        <b>{{ effectiveness.summary.runs }}</b>
        <span>次运行</span>
      </div>
      <div class="kw-stat">
        <b>{{ effectiveness.summary.raw }}</b>
        <span>条贡献</span>
      </div>
      <div class="kw-stat">
        <b>{{ effectiveness.summary.adopted }}</b>
        <span>条入选</span>
      </div>
      <div class="kw-stat" :class="{ warn: effectiveness.summary.dead > 0 }">
        <b>{{ effectiveness.summary.dead }}</b>
        <span>个没采到</span>
      </div>
    </div>
    <div v-else-if="effectiveness && effectiveness.empty" class="kw-empty">
      还没有采集记录，所以暂时没有效果数据。跑一次采集后这里会显示每个词的真实表现。
    </div>

    <!-- 按领域分组 -->
    <div v-for="g in grouped" :key="g.domain.id" class="kw-group">
      <div class="kw-group-head">
        <span class="kw-group-icon" :style="{ borderColor: g.domain.color }" aria-hidden="true">{{ g.domain.icon }}</span>
        <b>{{ g.domain.name }}</b>
        <span class="hint-inline">{{ g.keywords.length }} 个词</span>
        <span v-if="g.domain.builtin" class="badge muted">内置</span>
        <span v-if="g.domain.enabled === false" class="badge muted">已禁用</span>
      </div>

      <div v-if="!g.keywords.length" class="kw-none">
        这个领域还没有采集词。
        <span class="hint-inline">在下面加一个英文词，或者去「我的领域」点「立即试采」自动生成。</span>
      </div>

      <div v-for="k in g.keywords" :key="k.raw.q" class="kw-row" :class="{ dead: k.stats.verdict === 'dead' }">
        <!-- 编辑态 -->
        <template v-if="editingKw && editingKw.domainId === g.domain.id && editingKw.q === k.raw.q">
          <input v-model="editValue" class="kw-edit" aria-label="编辑关键词" @keydown.enter="saveEdit(g.domain)" />
          <button class="sm primary" @click="saveEdit(g.domain)">保存</button>
          <button class="sm" @click="editingKw = null">取消</button>
        </template>

        <!-- 展示态 -->
        <template v-else>
          <label class="kw-switch" :title="k.raw.enabled === false ? '已停用，不会参与采集' : '启用中'">
            <input
              type="checkbox"
              :checked="k.raw.enabled !== false"
              :aria-label="'启用关键词 ' + k.raw.q"
              :disabled="busy === g.domain.id"
              @change="toggleWord(g.domain, k.raw)"
            />
          </label>
          <code class="kw-q">{{ k.raw.q }}</code>
          <span class="badge" :class="verdictOf(k.stats.verdict).cls">{{ verdictOf(k.stats.verdict).label }}</span>
          <span class="kw-stats">
            跑了 {{ k.stats.runs }} 次 · 贡献 {{ k.stats.raw }} 条 → 入选 {{ k.stats.adopted }} 条
            <template v-if="k.stats.raw > 0">
              （{{ Math.round((k.stats.adopted / k.stats.raw) * 100) }}%）
            </template>
          </span>
          <span class="kw-ops">
            <button class="sm ghost" :disabled="busy === g.domain.id" @click="startEdit(g.domain, k.raw)">改</button>
            <button class="sm danger" :disabled="busy === g.domain.id" @click="removeWord(g.domain, k.raw)">删</button>
          </span>
        </template>

        <div v-if="k.stats.verdict === 'dead'" class="kw-dead-tip">
          这个词连续没采到内容，考虑换一个。
        </div>
      </div>

      <div class="kw-add">
        <input
          v-model="newWord[g.domain.id]"
          :aria-label="'给「' + g.domain.name + '」添加关键词'"
          placeholder="加一个英文关键词，例如 geotech"
          @keydown.enter="addWord(g.domain)"
        />
        <button class="sm" :disabled="busy === g.domain.id || !newWord[g.domain.id]" @click="addWord(g.domain)">添加</button>
        <button class="sm" :disabled="aiExpanding" @click="expandWithAi(g.domain)">
          {{ aiExpanding ? '生成中…' : 'AI 扩展' }}
        </button>
      </div>
    </div>

    <!-- AI / 词根表建议结果 -->
    <div v-if="aiResult" class="kw-ai">
      <div class="kw-ai-head">
        <b>「{{ aiResult.domain.name }}」的候选关键词</b>
        <span class="badge" :class="aiResult.data.generatedBy === 'ai' ? 'accent' : 'muted'">
          {{ aiResult.data.generatedBy === 'ai' ? 'AI 生成' : '本地词根表建议' }}
        </span>
      </div>
      <div class="hint">
        {{ aiResult.data.generatedBy === 'ai'
          ? '这些是模型根据领域名想出来的词，保存后下次采集会使用。'
          : '当前没有配置 AI Key，所以这些是本地词根表给出的建议——不联网、不花钱，效果同样可用。' }}
        <span v-if="aiResult.data.note"> {{ aiResult.data.note }}</span>
      </div>
      <div v-if="(aiResult.data.queries || []).length" class="kw-ai-list">
        <code v-for="(q, i) in aiResult.data.queries" :key="i" class="dm-word">{{ q.q || q.keyword }}</code>
      </div>
      <div v-else class="hint">没有生成出候选词。给领域名加上更具体的描述（例如「岩土工程 · 边坡监测」）再试。</div>
      <div class="actions" style="margin-top:10px">
        <button class="sm" @click="aiResult = null">关闭</button>
        <button
          class="sm primary"
          :disabled="!(aiResult.data.queries || []).length || busy === aiResult.domain.id"
          @click="applyAiSuggestions"
        >全部加入「{{ aiResult.domain.name }}」</button>
      </div>
    </div>

    <!-- 全局补充词 -->
    <div class="kw-global">
      <div class="kw-global-head">
        <b>全局补充词</b>
        <label class="switch">
          <input type="checkbox" v-model="globalKw.enabled" aria-label="启用全局补充词" />
          <span>启用</span>
        </label>
      </div>
      <div class="hint">
        不属于任何领域，每次采集都会额外带上这些词。适合「临时想看点什么」，
        但它抓到的内容会按分类规则落到对应领域，不一定是你想要的地方。
      </div>
      <textarea
        v-model="globalText"
        rows="4"
        aria-label="全局补充关键词，一行一个"
        placeholder="一行一个，例如：&#10;pdf converter&#10;markdown editor"
      ></textarea>
      <div class="actions" style="margin-top:10px">
        <button class="primary" :disabled="globalSaving" @click="saveGlobal">
          {{ globalSaving ? '保存中…' : '保存全局补充词' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kw-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.kw-head h2 { margin: 0; }
.kw-intro { line-height: 1.9; margin-bottom: 14px; }
.kw-intro b { color: var(--ink-2); }

.kw-summary {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.kw-stat {
  flex: 1 1 90px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  text-align: center;
}
.kw-stat b { display: block; font-size: 17px; font-family: var(--font-mono); color: var(--ink); line-height: 1.3; }
.kw-stat span { font-size: 11.5px; color: var(--ink-4); }
.kw-stat.warn { border-color: var(--amber); background: var(--amber-soft); }
.kw-stat.warn b { color: var(--amber-ink); }

.kw-empty {
  padding: 12px 14px;
  background: var(--bg-sunk);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  color: var(--ink-3);
  margin-bottom: 16px;
}

.kw-group {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  margin-bottom: 12px;
  overflow: hidden;
}
.kw-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--line-soft);
  font-size: 13px;
  color: var(--ink);
  flex-wrap: wrap;
}
.kw-group-icon {
  width: 24px; height: 24px;
  display: flex; align-items: center; justify-content: center;
  font-size: 13px;
  border: 1px solid var(--line);
  border-left-width: 3px;
  border-radius: 6px;
  background: var(--surface);
}
.kw-none { padding: 12px; font-size: 12.5px; color: var(--ink-4); }

.kw-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line-soft);
  font-size: 12.5px;
  flex-wrap: wrap;
}
.kw-row:last-of-type { border-bottom: none; }
.kw-row.dead { background: var(--amber-soft); }
.kw-switch input { width: auto; accent-color: var(--accent); cursor: pointer; }
.kw-q {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--ink);
  background: var(--bg-sunk);
  padding: 1px 7px;
  border-radius: 4px;
  border: 1px solid var(--line-soft);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.kw-stats { font-size: 11.5px; color: var(--ink-4); }
.kw-ops { margin-left: auto; display: flex; gap: 5px; }
.kw-edit { flex: 1 1 220px; font-family: var(--font-mono); font-size: 12px; padding: 4px 8px; }
.kw-dead-tip {
  flex: 1 1 100%;
  font-size: 11.5px;
  color: var(--amber-ink);
  padding-left: 26px;
}

.kw-add {
  display: flex;
  gap: 6px;
  padding: 9px 12px;
  background: var(--surface-2);
  border-top: 1px solid var(--line-soft);
  align-items: center;
}
.kw-add input { flex: 1; font-size: 12.5px; padding: 5px 9px; }

.kw-ai {
  border: 1px solid var(--accent);
  background: var(--accent-soft);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  margin-bottom: 14px;
}
.kw-ai-head { display: flex; align-items: center; gap: 9px; margin-bottom: 5px; font-size: 13px; flex-wrap: wrap; }
.kw-ai-list { margin-top: 9px; line-height: 2; }

.kw-global {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  margin-top: 16px;
  background: var(--surface-2);
}
.kw-global-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 5px; font-size: 13px; }
.kw-global textarea { margin-top: 9px; font-family: var(--font-mono); font-size: 12px; }

.switch { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ink-3); cursor: pointer; }
.switch input { width: auto; accent-color: var(--accent); }
.hint-inline { font-size: 11.5px; color: var(--ink-4); }
.dm-word {
  display: inline-block;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 6px;
  margin: 1px 3px 1px 0;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-2);
}
</style>

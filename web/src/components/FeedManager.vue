<script setup>
// 资讯源管理面板：列表 + 健康度 + 添加（自动发现）+ 单源操作。
//
// 设计契约 原则 5：「RSS 源 CRUD 优先于接新源」。
// 用户手里通常是一个网站首页 URL，不是 feed 地址——所以「添加」的主路径是
// 「粘贴网址 → 自动发现 → 选一个 → 确认」，而不是让用户自己去找 /feed.xml。
//
// 零 Key：整个面板不依赖 AI，纯本地 HTTP 探测。
import { ref, computed, onMounted, inject, watch } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  // 领域卡片点「N 个资讯源」跳进来时带上：{ id, name }
  // 有值时只显示归属该领域的源，避免用户在一长串里自己找。
  filterDomain: { type: Object, default: null }
});

const toast = inject('toast');

const feeds = ref([]);
const domains = ref([]);
const summary = ref({ total: 0, enabled: 0, failing: 0, builtin: 0 });
const loading = ref(false);
const busyId = ref('');
const testingId = ref('');

/**
 * 领域过滤（Round 4）：从领域卡片跳过来时只看该领域的源。
 * 用本地状态而不是纯 prop，是因为用户要能自己点「显示全部」退出过滤——
 * 一个关不掉的过滤比没有过滤更烦人。
 */
const domainFilter = ref(props.filterDomain ? props.filterDomain.id : '');
function watchFilterDomain() {
  domainFilter.value = props.filterDomain ? props.filterDomain.id : '';
}
const filterName = computed(function () {
  if (!domainFilter.value) return '';
  const d = domains.value.find(function (x) { return x.id === domainFilter.value; });
  return (d && d.name) || (props.filterDomain && props.filterDomain.name) || '该领域';
});
const shownFeeds = computed(function () {
  if (!domainFilter.value) return feeds.value;
  return feeds.value.filter(function (f) { return f.domain === domainFilter.value; });
});

/** id → 最近一次测试结果（点「立即测试」后显示细节） */
const testResults = ref({});

/* ================= 列表 ================= */

async function load() {
  loading.value = true;
  try {
    const r = await api.feeds();
    feeds.value = r.feeds || [];
    domains.value = r.domains || [];
    summary.value = r.summary || { total: 0, enabled: 0, failing: 0, builtin: 0 };
  } catch (e) {
    toast('资讯源加载失败：' + e.message, 'err');
  } finally {
    loading.value = false;
  }
}

const domainNameOf = computed(function () {
  const map = {};
  for (const d of domains.value) map[d.id] = d.name;
  return map;
});

function domainLabel(f) {
  if (!f.domain) return '按内容分类';
  return domainNameOf.value[f.domain] || '未知领域';
}

/** 健康状态：正常 / 失败 N 次 / 还没抓过 */
function statusOf(f) {
  const h = f.health || {};
  const fails = Number(h.consecutiveFailures) || 0;
  if (f.enabled === false) return { label: '已禁用', cls: 'muted' };
  if (fails > 0) return { label: '失败 ' + fails + ' 次', cls: 'warn' };
  if (h.lastStatus === 'ok') return { label: '正常', cls: 'ok' };
  if (h.lastStatus === 'error') return { label: '抓取失败', cls: 'warn' };
  return { label: '还没抓过', cls: 'muted' };
}

function lastFetchLabel(f) {
  const t = f.health && f.health.lastFetchAt;
  if (!t) return '—';
  const ts = Date.parse(t);
  if (!Number.isFinite(ts)) return '—';
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + ' 分钟前';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + ' 小时前';
  return Math.floor(hours / 24) + ' 天前';
}

/** 失败源的一句话建议（契约：标黄 + 错误原因 + 一句话建议） */
function adviceOf(f) {
  const h = f.health || {};
  const msg = String(h.lastError || '');
  if (!msg) return '';
  if (/超时|timeout|abort/i.test(msg)) return '对方站点响应太慢，可以稍后再试，或先禁用它。';
  if (/ENOTFOUND|解析失败|getaddrinfo/i.test(msg)) return '域名解析不到，确认网址是否拼错。';
  if (/404/.test(msg)) return '这个地址已经不存在了，建议用「自动发现」重新找一次。';
  if (/403|401|拒绝/i.test(msg)) return '对方可能屏蔽了自动抓取，换一个公开源试试。';
  if (/429/.test(msg)) return '被对方限流了，过几分钟再试。';
  if (/5\d\d/.test(msg)) return '对方服务器出错，这不是你的配置问题，稍后再试。';
  return '可以先点「立即测试」看看现在的状态，或改用「自动发现」重新找地址。';
}

/* ================= 单源操作 ================= */

async function toggleEnabled(f) {
  busyId.value = f.id;
  try {
    await api.updateFeed(f.id, { enabled: f.enabled === false });
    await load();
    toast(f.enabled === false ? '已启用「' + f.name + '」' : '已禁用「' + f.name + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busyId.value = ''; }
}

async function removeFeed(f) {
  if (f.builtin) { toast('内置资讯源不能删除，可以改为禁用', 'info'); return; }
  if (!window.confirm('删除「' + f.name + '」？\n\n它以后不会再被采集，已收录的内容会保留。')) return;
  busyId.value = f.id;
  try {
    await api.removeFeed(f.id);
    await load();
    toast('已删除「' + f.name + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busyId.value = ''; }
}

async function testOne(f) {
  testingId.value = f.id;
  try {
    const r = await api.testFeed(f.id);
    testResults.value = Object.assign({}, testResults.value, { [f.id]: r });
    await load();
    toast(r.ok
      ? '「' + f.name + '」正常，抓到 ' + r.itemCount + ' 条'
      : '「' + f.name + '」失败：' + r.reason, r.ok ? 'ok' : 'err');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    testingId.value = '';
  }
}

/** 恢复内置源默认值：内置源被改名 / 改了领域后的唯一回退路径 */
const restoring = ref(false);
async function restoreDefaults() {
  if (!window.confirm('把内置资讯源恢复到默认的名称和归属领域？\n\n你自己添加的源不受影响，启用/禁用的选择也会保留。')) return;
  restoring.value = true;
  try {
    const r = await api.restoreFeeds();
    await load();
    toast(r.message || '已恢复默认', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    restoring.value = false;
  }
}

/* ================= 添加：粘贴网址 → 自动发现 ================= */

const showAdd = ref(false);
const addUrl = ref('');
const discovering = ref(false);
const discoverResult = ref(null);
const pickedUrl = ref('');
const addDomain = ref('');
const addName = ref('');
const saving = ref(false);

/** 候选列表折叠：默认只展示前 5 个，其余收起（oschina 这类站点一次能探测出几十个） */
const showAllCandidates = ref(false);
const CANDIDATE_PREVIEW = 5;

const visibleCandidates = computed(function () {
  const list = (discoverResult.value && discoverResult.value.candidates) || [];
  if (showAllCandidates.value) return list;
  return list.slice(0, CANDIDATE_PREVIEW);
});

const hiddenCandidates = computed(function () {
  const list = (discoverResult.value && discoverResult.value.candidates) || [];
  return Math.max(0, list.length - visibleCandidates.value.length);
});

function openAdd() {
  showAdd.value = true;
  addUrl.value = '';
  discoverResult.value = null;
  pickedUrl.value = '';
  addName.value = '';
  addDomain.value = '';
  showAllCandidates.value = false;
}

function closeAdd() {
  showAdd.value = false;
  discoverResult.value = null;
  pickedUrl.value = '';
  showAllCandidates.value = false;
}

async function runDiscover() {
  const target = addUrl.value.trim();
  if (!target) { toast('先粘贴一个网址', 'err'); return; }
  discovering.value = true;
  discoverResult.value = null;
  pickedUrl.value = '';
  try {
    const r = await api.discoverFeed(target);
    discoverResult.value = r;
    const list = r.candidates || [];
    if (list.length) {
      pickedUrl.value = list[0].url;
      // 用 feed 的标题（或网站标题）预填名称，用户可以改
      addName.value = list[0].title || r.pageTitle || '';
    } else {
      toast(r.reason || '没有找到订阅地址', 'info');
    }
  } catch (e) {
    toast('自动发现失败：' + e.message, 'err');
  } finally {
    discovering.value = false;
  }
}

function pickCandidate(c) {
  pickedUrl.value = c.url;
  if (!addName.value || (discoverResult.value && (discoverResult.value.candidates || []).some(function (x) {
    return x.url !== c.url && x.title === addName.value;
  }))) {
    addName.value = c.title || '';
  }
}

async function confirmAdd() {
  if (!pickedUrl.value) { toast('先选一个订阅地址', 'err'); return; }
  saving.value = true;
  try {
    await api.addFeed({
      name: addName.value.trim() || undefined,
      url: pickedUrl.value,
      domain: addDomain.value || '',
    });
    await load();
    closeAdd();
    toast('已添加资讯源，下次采集就会生效', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    saving.value = false;
  }
}

/** 直接添加：用户已经知道 feed 地址时，跳过发现直接保存 */
const showManual = ref(false);
const manualUrl = ref('');
const manualName = ref('');

function openManual() {
  showManual.value = true;
  manualUrl.value = '';
  manualName.value = '';
}

async function confirmManual() {
  const u = manualUrl.value.trim();
  if (!u) { toast('先填订阅地址', 'err'); return; }
  saving.value = true;
  try {
    await api.addFeed({ name: manualName.value.trim() || undefined, url: u, domain: '' });
    await load();
    showManual.value = false;
    toast('已添加资讯源，下次采集就会生效', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    saving.value = false;
  }
}

onMounted(load);
watch(function () { return props.filterDomain && props.filterDomain.id; }, watchFilterDomain);

defineExpose({ load });
</script>
<template>
  <div class="panel">
    <div class="fm-head">
      <h2>资讯源</h2>
      <div class="fm-head-actions">
        <button class="primary" @click="openAdd">+ 添加资讯源</button>
        <button class="sm" @click="openManual">直接填地址</button>
        <button
          class="sm"
          :disabled="restoring"
          title="把内置源恢复到默认名称和归属领域，你自己加的源不受影响"
          @click="restoreDefaults"
        >{{ restoring ? '恢复中…' : '恢复内置源默认值' }}</button>
      </div>
    </div>

    <div class="hint" style="margin-bottom:14px">
      除了 GitHub 项目，雷达也能盯行业资讯。把你常看的网站加进来，
      采集时会自动抓取它的最新文章，并归入你选的领域。
      <br />
      全部在本机完成，不需要 API Key。
    </div>

    <div v-if="summary.total" class="fm-summary">
      <div class="fm-stat"><b>{{ summary.enabled }}</b><span>启用中</span></div>
      <div class="fm-stat"><b>{{ summary.total }}</b><span>全部源</span></div>
      <div class="fm-stat">
        <b :style="{ color: summary.failing ? 'var(--amber-ink)' : 'var(--ink)' }">{{ summary.failing }}</b>
        <span>有失败的</span>
      </div>
    </div>

    <div v-if="domainFilter" class="fm-filter">
      <span>只显示「{{ filterName }}」的资讯源</span>
      <span class="fm-filter-count">{{ shownFeeds.length }} 个</span>
      <button class="link-btn" @click="domainFilter = ''">显示全部</button>
    </div>

    <div v-if="loading && !feeds.length" class="hint">正在读取资讯源…</div>

    <div v-else-if="!feeds.length" class="empty" style="padding:36px 12px">
      <div class="empty-icon">◱</div>
      <div class="empty-title">还没有任何资讯源</div>
      <div class="empty-sub">
        点上面的「添加资讯源」，粘一个网站首页就行，系统会自动找它的订阅地址。
      </div>
    </div>

    <!-- 领域过滤下没有源：说清「这个领域还没有」，而不是「还没有任何源」 -->
    <div v-else-if="!shownFeeds.length" class="empty" style="padding:36px 12px">
      <div class="empty-icon">◱</div>
      <div class="empty-title">「{{ filterName }}」还没有资讯源</div>
      <div class="empty-sub">
        可以点上面的「添加资讯源」手动加，或者回到领域卡片重新走一次向导，勾选推荐源。
      </div>
      <button class="sm" style="margin-top:12px" @click="domainFilter = ''">显示全部资讯源</button>
    </div>

    <div v-else class="fm-list">
      <div
        v-for="f in shownFeeds"
        :key="f.id"
        class="fm-row"
        :class="{ off: f.enabled === false, bad: statusOf(f).cls === 'warn' }"
      >
        <div class="fm-main">
          <div class="fm-name">
            <span class="fm-title">{{ f.name }}</span>
            <span v-if="f.builtin" class="badge muted">内置</span>
            <span class="badge" :class="statusOf(f).cls">{{ statusOf(f).label }}</span>
            <span class="badge muted">{{ domainLabel(f) }}</span>
          </div>
          <div class="fm-meta">
            <span class="fm-url" :title="f.url">{{ f.url }}</span>
          </div>
          <div class="fm-meta">
            <span>最近抓取 {{ lastFetchLabel(f) }}</span>
            <span class="fm-sep">·</span>
            <span>上次 {{ (f.health && f.health.itemCount) || 0 }} 条</span>
            <span class="fm-sep">·</span>
            <span>上限 {{ f.limit }} 条</span>
          </div>
          <div v-if="(f.health && f.health.lastError)" class="fm-error">
            <span class="fm-error-dot" aria-hidden="true"></span>
            <span>
              <b>{{ f.health.lastError }}</b>
              <br />
              {{ adviceOf(f) }}
            </span>
          </div>
          <div v-if="testResults[f.id]" class="fm-test" :class="testResults[f.id].ok ? 'ok' : 'bad'">
            <template v-if="testResults[f.id].ok">
              测试通过：{{ testResults[f.id].ms }}ms 抓到 {{ testResults[f.id].itemCount }} 条
              <div v-if="(testResults[f.id].sample || []).length" class="fm-sample">
                <div v-for="(s, i) in testResults[f.id].sample" :key="i">· {{ s.title }}</div>
              </div>
            </template>
            <template v-else>
              测试失败：{{ testResults[f.id].reason }}
              <div v-if="testResults[f.id].advice" class="fm-advice">{{ testResults[f.id].advice }}</div>
            </template>
          </div>
        </div>

        <div class="fm-actions">
          <button class="sm" :disabled="testingId === f.id" @click="testOne(f)">
            {{ testingId === f.id ? '测试中…' : '立即测试' }}
          </button>
          <button class="sm" :disabled="busyId === f.id" @click="toggleEnabled(f)">
            {{ f.enabled === false ? '启用' : '禁用' }}
          </button>
          <button
            class="sm danger"
            :disabled="busyId === f.id || f.builtin"
            :title="f.builtin ? '内置源只能禁用，不能删除' : '删除这个源'"
            @click="removeFeed(f)"
          >删除</button>
        </div>
      </div>
    </div>
  </div>

  <!-- ================= 添加：自动发现 ================= -->
  <div v-if="showAdd" class="modal-mask" @click.self="closeAdd">
    <div class="modal" style="max-width:620px" role="dialog" aria-modal="true" aria-labelledby="feed-add-title">
      <h3 id="feed-add-title">添加资讯源</h3>

      <div class="field">
        <label>网站地址</label>
        <div class="row" style="gap:8px">
          <input
            v-model="addUrl"
            aria-label="网站首页地址"
            placeholder="例如：https://www.example.com"
            @keydown.enter="runDiscover"
          />
          <button class="primary" :disabled="discovering" @click="runDiscover">
            {{ discovering ? '查找中…' : '自动查找' }}
          </button>
        </div>
        <div class="hint">
          粘网站首页就行，不用自己找 RSS 地址。系统会读页面上声明的订阅地址，
          找不到时再试几个常见路径（/feed、/rss、/feed.xml 等），最多等 10 秒。
        </div>
      </div>

      <div v-if="discovering" class="hint">正在查找这个网站的订阅地址…</div>

      <!-- 失败：明确原因 + 建议（不是笼统的「失败」） -->
      <div v-else-if="discoverResult && !discoverResult.ok" class="fm-fail">
        <div class="fm-fail-title">{{ discoverResult.reason }}</div>
        <div class="fm-fail-body">{{ discoverResult.advice }}</div>
      </div>

      <!-- 成功：候选列表让用户选 -->
      <template v-else-if="discoverResult && discoverResult.ok">
        <div v-if="discoverResult.note" class="hint" style="margin-bottom:10px">{{ discoverResult.note }}</div>
        <div class="fm-cands">
          <label
            v-for="c in visibleCandidates"
            :key="c.url"
            class="fm-cand"
            :class="{ on: pickedUrl === c.url }"
          >
            <input
              type="radio"
              name="feed-candidate"
              :value="c.url"
              :checked="pickedUrl === c.url"
              :aria-label="'选择订阅地址 ' + c.url"
              @change="pickCandidate(c)"
            />
            <span class="fm-cand-body">
              <span class="fm-cand-title">
                {{ c.title || '未命名订阅源' }}
                <span class="badge muted">{{ c.type === 'atom' ? 'Atom' : (c.type === 'rss' ? 'RSS' : '未知格式') }}</span>
                <span v-if="c.itemCount != null" class="badge" :class="c.itemCount > 0 ? 'ok' : 'warn'">
                  {{ c.itemCount }} 条
                </span>
              </span>
              <span class="fm-cand-url">{{ c.url }}</span>
              <span v-if="c.note" class="fm-cand-note">{{ c.note }}</span>
            </span>
          </label>
        </div>
        <button
          v-if="hiddenCandidates > 0 || showAllCandidates"
          class="sm fm-more"
          @click="showAllCandidates = !showAllCandidates"
        >
          {{ showAllCandidates ? '收起' : ('还有 ' + hiddenCandidates + ' 个候选，展开查看') }}
        </button>

        <div class="field" style="margin-top:14px">
          <label>显示名称</label>
          <input v-model="addName" aria-label="资讯源显示名称" placeholder="例如：岩土工程资讯" />
          <div class="hint">留空会用网站标题。这个名字会显示在每条内容的来源上。</div>
        </div>

        <div class="field">
          <label>归入哪个领域</label>
          <select v-model="addDomain" aria-label="资讯源归属领域">
            <option value="">按内容自动分类（推荐）</option>
            <option v-for="d in domains" :key="d.id" :value="d.id">
              {{ d.name }}{{ d.enabled === false ? '（已禁用）' : '' }}
            </option>
          </select>
          <div class="hint">
            选「自动分类」时，每条内容会按标题和摘要判断属于哪个领域；
            指定领域则整源都归到那一个领域（适合同一主题的垂直站点）。
          </div>
        </div>
      </template>

      <div class="actions">
        <button @click="closeAdd">取消</button>
        <button class="primary" :disabled="saving || !pickedUrl" @click="confirmAdd">
          {{ saving ? '添加中…' : '确认添加' }}
        </button>
      </div>
    </div>
  </div>

  <!-- ================= 直接填地址 ================= -->
  <div v-if="showManual" class="modal-mask" @click.self="showManual = false">
    <div class="modal" style="max-width:520px" role="dialog" aria-modal="true" aria-labelledby="feed-manual-title">
      <h3 id="feed-manual-title">直接填订阅地址</h3>
      <div class="hint" style="margin-bottom:14px">
        已经知道 RSS / Atom 地址时用这个。地址必须以 http 或 https 开头。
      </div>
      <div class="field">
        <label>订阅地址</label>
        <input v-model="manualUrl" aria-label="订阅地址" placeholder="https://example.com/feed.xml" />
      </div>
      <div class="field">
        <label>显示名称（可选）</label>
        <input v-model="manualName" aria-label="资讯源显示名称" placeholder="留空用网站域名" />
      </div>
      <div class="actions">
        <button @click="showManual = false">取消</button>
        <button class="primary" :disabled="saving" @click="confirmManual">
          {{ saving ? '添加中…' : '确认添加' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fm-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.fm-head h2 { margin: 0; }
.fm-head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
/* 领域过滤条（Round 4）：从领域卡片跳进来时显示，可一键退出 */
.fm-filter {
  display: flex; align-items: center; gap: 9px; flex-wrap: wrap;
  padding: 8px 12px;
  margin-bottom: 12px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  font-size: 12.5px;
  color: var(--accent-ink);
}
.fm-filter-count { font-family: var(--font-mono); font-size: 11.5px; opacity: .8; }
.fm-filter .link-btn { margin-left: auto; }

.fm-summary {
  display: flex;
  gap: 22px;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: var(--bg-sunk);
  border-radius: var(--radius-sm);
}
.fm-stat { display: flex; flex-direction: column; gap: 1px; }
.fm-stat b { font-size: 17px; font-family: var(--font-mono); font-weight: 600; color: var(--ink); }
.fm-stat span { font-size: 11px; color: var(--ink-4); }

.fm-list { display: flex; flex-direction: column; gap: 9px; }
.fm-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--bg-sunk);
  transition: border-color .16s;
}
.fm-row:hover { border-color: var(--line-strong); }
.fm-row.off { opacity: .58; }
.fm-row.bad { border-left: 3px solid var(--amber); }

.fm-main { flex: 1; min-width: 0; }
.fm-name { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.fm-title { font-size: 13.5px; font-weight: 600; color: var(--ink); }
.fm-meta {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--ink-4);
  margin-top: 3px;
}
.fm-url {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-4);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.fm-sep { opacity: .45; }

.fm-error {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 7px;
  padding: 6px 9px;
  background: var(--amber-soft);
  border-radius: 5px;
  font-size: 11.5px;
  color: var(--amber-ink);
  line-height: 1.6;
}
.fm-error b { font-weight: 600; }
.fm-error-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); margin-top: 5px; flex: 0 0 6px; }

.fm-test {
  margin-top: 7px;
  padding: 6px 9px;
  border-radius: 5px;
  font-size: 11.5px;
  line-height: 1.6;
}
.fm-test.ok { background: var(--ok-soft); color: #276a4e; }
.fm-test.bad { background: var(--hot-soft); color: var(--hot); }
.fm-sample { margin-top: 4px; opacity: .85; }
.fm-advice { margin-top: 3px; }

.fm-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }

.fm-fail {
  padding: 12px 14px;
  background: var(--amber-soft);
  border-radius: var(--radius-sm);
  color: var(--amber-ink);
  line-height: 1.7;
}
.fm-fail-title { font-weight: 600; font-size: 13px; }
.fm-fail-body { font-size: 12px; margin-top: 3px; }

.fm-cands { display: flex; flex-direction: column; gap: 7px; max-height: 300px; overflow-y: auto; }
/* 候选过多时的展开按钮：左对齐、轻量，不抢主按钮的注意力 */
.fm-more { align-self: flex-start; margin-top: 6px; }
.fm-cand {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  cursor: pointer;
}
.fm-cand:hover { border-color: var(--line-strong); }
.fm-cand.on { border-color: var(--accent); background: var(--accent-soft); }
.fm-cand input { width: auto; margin-top: 3px; flex: 0 0 auto; accent-color: var(--accent); }
.fm-cand-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.fm-cand-title { font-size: 12.5px; font-weight: 550; color: var(--ink); display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
.fm-cand-url { font-family: var(--font-mono); font-size: 11px; color: var(--ink-4); word-break: break-all; }
.fm-cand-note { font-size: 11px; color: var(--amber-ink); }
</style>

<script setup>
// 「这个领域没有预置源」的自救闭环（Round 5）。
//
// 为什么要有这个组件（契约 4.5）：
//   Round 4 的空态只说了「暂时没有预置资讯源，你可以去资讯源面板手动加 / 用自动发现」。
//   用户被推去做两件事、还跨了一个面板，而且不知道贴什么网址。
//   实测 discoverFeeds 对垂直行业站的命中率只有 8/20 = 40%，所以光内嵌 discover 也不够。
//
// 三步出口（缺一不可）：
//   ① 贴一个你常看的行业网站 → 内嵌自动发现 → 候选勾选 → 直接加进当前领域
//   ② 从相近领域借源（同族 / 人工 related / 名字相似）
//   ③ 只有 GitHub 也能正常采集（明确告诉用户「不折腾也能用」）
//
// 失败也必须给出路：403 反爬 / 无 RSS / 404 / 5xx / 超时 各有各的下一步，
// 文案来自后端 kind（不是前端正则猜中文）。
//
// 零 Key：整条链路只有本地 HTTP 探测，不碰 AI。
import { ref, computed, watch, inject, onMounted } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  // { id, name, desc }；向导里 id 为空字符串（草稿领域）
  domain: { type: Object, default: function () { return { id: '', name: '', desc: '' }; } },
  // 草稿模式：不落盘，只把选中的 URL 交给父组件
  draft: { type: Boolean, default: false },
  // 当前领域已经有的源（避免重复勾选；父组件可传 url 数组）
  existingUrls: { type: Array, default: function () { return []; } },
  // 已勾选/已加入的 URL（草稿模式下由父组件持有）
  pickedUrls: { type: Array, default: function () { return []; } },
});

const emit = defineEmits(['pick', 'unpick', 'added']);

/* ================= 通知（用父组件的 toast，拿不到就退化成 console） ================= */

const injectedToast = inject('toast', null);
let notify = function (msg, kind) {
  if (typeof injectedToast === 'function') { injectedToast(msg, kind); return; }
  if (kind === 'err') console.warn(msg); else console.log(msg);
};

/** 失败提示里要说「在浏览器里搜『网站名 + RSS』」——网站名取用户贴的域名 */
const domainLabel = computed(function () {
  const raw = String(url.value || '').trim();
  if (!raw) return (props.domain && props.domain.name) || '这个网站';
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return (props.domain && props.domain.name) || '这个网站';
  }
});

/* ================= 第 ① 步：贴网址自动发现 ================= */

const url = ref('');
const discovering = ref(false);
const result = ref(null);
// 候选勾选状态：url → true
const candPicked = ref({});
const showAll = ref(false);
const CANDIDATE_PREVIEW = 4;

const candidates = computed(function () {
  return (result.value && result.value.candidates) || [];
});
const visibleCandidates = computed(function () {
  return showAll.value ? candidates.value : candidates.value.slice(0, CANDIDATE_PREVIEW);
});
const hiddenCount = computed(function () {
  return Math.max(0, candidates.value.length - visibleCandidates.value.length);
});

/**
 * 失败后的「下一步」文案。
 * 后端已经给了 advice，这里只在**后端没给**时兜底——两份文案同时存在时必须以后端为准，
 * 否则界面说「稍后再试」而后端说「这是反爬」，用户会照着错的那条做。
 */
const FALLBACK_ADVICE = {
  blocked: '这个网站拒绝自动访问（反爬），不是你的问题。'
    + '手动搜索「网站名 + RSS」找到订阅地址，粘贴到下面的输入框直接添加；或者换一个同类站点。',
  ratelimit: '对方在限流。过几分钟再试，或者手动搜索「网站名 + RSS」拿到地址直接填。',
  notfound: '这个网址不存在，检查一下拼写（尤其是域名部分）。',
  server: '对方服务器出错，这不是你的配置问题，稍后再试或换一个同类站点。',
  timeout: '检查一下网址是否正确、网络是否正常；一直超时的话换一个同类站点。',
  dns: '域名解析不到，检查网址是否拼错、网站是否还在。',
  network: '连不上这个地址，确认它在浏览器里能打开。',
  tls: '证书有问题，试试把地址改成 http:// 再打开一次。',
  nofeed: '这个网站可能不提供 RSS。试试它的「新闻」或「博客」子页面'
    + '（在网址后面加 /news 或 /blog），把那个页面的地址粘进来重新找。',
  invalid: '地址格式不对，需要以 http:// 或 https:// 开头的完整网址。',
};

const failAdvice = computed(function () {
  if (!result.value || result.value.ok) return '';
  const r = result.value;
  return r.advice || FALLBACK_ADVICE[r.kind] || '可以直接把这个网站的订阅地址填进来。';
});
const failKind = computed(function () {
  return (result.value && result.value.kind) || 'other';
});

async function runDiscover() {
  const target = url.value.trim();
  if (!target) { notify('先粘贴一个网址', 'err'); return; }
  discovering.value = true;
  result.value = null;
  candPicked.value = {};
  showAll.value = false;
  try {
    const r = await api.discoverFeed(target);
    result.value = r;
    // 只有一个候选时默认勾上，用户少点一次
    if (r.ok && (r.candidates || []).length === 1) {
      candPicked.value = { [r.candidates[0].url]: true };
    }
    if (!r.ok) notify(r.reason || '没有找到订阅地址', 'info');
  } catch (e) {
    result.value = {
      ok: false, kind: 'network', reason: '自动发现请求失败：' + e.message,
      advice: '确认服务还在运行，然后再试一次。',
      candidates: [],
    };
  } finally {
    discovering.value = false;
  }
}

function toggleCand(u) {
  candPicked.value = Object.assign({}, candPicked.value, { [u]: !candPicked.value[u] });
}

const pickedCandList = computed(function () {
  return candidates.value.filter(function (c) { return candPicked.value[c.url]; });
});

/* ================= 第 ② 步：从相近领域借源 ================= */

const related = ref({ items: [], familyLabel: '', hint: '' });
const relatedLoading = ref(false);
const openRelated = ref('');
const relatedPicked = ref({});

async function loadRelated() {
  relatedLoading.value = true;
  try {
    const r = await api.relatedDomains({
      id: props.domain.id || '',
      name: props.domain.name || '',
      desc: props.domain.desc || '',
    });
    related.value = {
      items: r.items || [],
      familyLabel: r.familyLabel || '',
      hint: r.hint || '',
      message: r.message || '',
    };
    // 默认展开第一个，省一次点击
    if ((r.items || []).length && !openRelated.value) openRelated.value = r.items[0].domain;
  } catch (e) {
    related.value = { items: [], familyLabel: '', hint: '', message: '相近领域暂时读不出来，可以直接贴一个网址让我找订阅地址。' };
  } finally {
    relatedLoading.value = false;
  }
}

function toggleRelated(domainId) {
  openRelated.value = openRelated.value === domainId ? '' : domainId;
}

function toggleRelatedFeed(u) {
  relatedPicked.value = Object.assign({}, relatedPicked.value, { [u]: !relatedPicked.value[u] });
}

const pickedRelatedList = computed(function () {
  const out = [];
  for (const it of related.value.items) {
    for (const f of (it.feeds || [])) {
      if (relatedPicked.value[f.url]) out.push({ url: f.url, name: f.name, from: it.label });
    }
  }
  return out;
});

/* ================= 合并「要加哪些」 ================= */

const allPicked = computed(function () {
  const out = [];
  for (const c of pickedCandList.value) out.push({ url: c.url, name: c.title || c.url, from: '你贴的网站' });
  for (const f of pickedRelatedList.value) out.push(f);
  return out;
});

const alreadyHave = computed(function () {
  const set = {};
  for (const u of props.existingUrls) set[u] = true;
  for (const u of props.pickedUrls) set[u] = true;
  return set;
});

const toAdd = computed(function () {
  return allPicked.value.filter(function (x) { return !alreadyHave.value[x.url]; });
});

const adding = ref(false);

async function confirmAdd() {
  const list = toAdd.value;
  if (!list.length) { notify('先勾选要订阅的源', 'err'); return; }
  if (props.draft || !props.domain.id) {
    // 草稿领域：不落盘，把 URL 交给父组件暂存，等「确认启用」时一起提交
    for (const x of list) emit('pick', x);
    notify('已记下 ' + list.length + ' 个源，点「确认启用」后一起订阅', 'ok');
    resetPicks();
    return;
  }
  adding.value = true;
  try {
    const r = await api.applySuggestedFeeds(props.domain.id, list.map(function (x) { return x.url; }));
    // applySuggestedFeeds 只接受「推荐列表里已有的 URL」。用户自己发现的地址不在推荐里，
    // 所以剩下的走 addFeed 逐个加（这才是「贴网址 → 直接加进当前领域」的关键）。
    let addedByDiscover = 0;
    for (const x of list) {
      if (r.feeds && r.feeds.some(function (f) { return f.url === x.url; })) continue;
      try {
        await api.addFeed({ name: x.name, url: x.url, domain: props.domain.id });
        addedByDiscover++;
      } catch (e) {
        // 已存在 / 非法地址：不打断其余，最后一起汇报
        if (!/已经添加过/.test(e.message)) notify(x.url + ' 添加失败：' + e.message, 'err');
      }
    }
    const total = (r.added || 0) + addedByDiscover;
    notify(total ? '已订阅 ' + total + ' 个源，下次采集就会生效' : '这些源已经订阅过了', total ? 'ok' : 'info');
    emit('added', total);
    resetPicks();
  } catch (e) {
    notify('订阅失败：' + e.message, 'err');
  } finally {
    adding.value = false;
  }
}

function resetPicks() {
  candPicked.value = {};
  relatedPicked.value = {};
}

onMounted(function () { loadRelated(); });

// 领域名 / 描述变了要重拉相近领域（向导里用户随时改名字）
watch(function () { return (props.domain.name || '') + '\u0000' + (props.domain.desc || ''); }, function () {
  if (!props.domain.id) loadRelated();
});

defineExpose({ runDiscover, loadRelated });
</script>

<template>
  <div class="sr">
    <div class="sr-title">这个领域暂时没有预置资讯源</div>
    <div class="sr-sub">不用换领域，下面三条路任选一条就行。</div>

    <!-- ============ ① 贴网址自动发现 ============ -->
    <div class="sr-step">
      <div class="sr-step-head">
        <span class="sr-num" aria-hidden="true">①</span>
        <span>贴一个你常看的行业网站，我帮你找订阅地址</span>
      </div>
      <div class="row" style="gap:8px">
        <input
          v-model="url"
          class="sr-input"
          aria-label="要自动发现订阅地址的网站网址"
          placeholder="https://www.example.com"
          @keydown.enter="runDiscover"
        />
        <button class="primary" :disabled="discovering" @click="runDiscover">
          {{ discovering ? '查找中…' : '自动发现' }}
        </button>
      </div>
      <div class="hint">粘网站首页就行，不用自己找 RSS 地址。最多等 10 秒。</div>

      <!-- 发现成功：候选列表（复用资讯源面板的候选样式） -->
      <div v-if="result && result.ok" class="sr-result">
        <div v-if="result.note" class="hint">{{ result.note }}</div>
        <label
          v-for="c in visibleCandidates"
          :key="c.url"
          class="fm-cand"
          :class="{ on: candPicked[c.url] }"
        >
          <input
            type="checkbox"
            :checked="!!candPicked[c.url]"
            :aria-label="'是否订阅 ' + (c.title || c.url)"
            @change="toggleCand(c.url)"
          />
          <span class="fm-cand-body">
            <span class="fm-cand-title">
              {{ c.title || '未命名订阅源' }}
              <span class="badge muted">{{ c.type === 'atom' ? 'Atom' : 'RSS' }}</span>
              <span v-if="c.itemCount != null" class="badge" :class="c.itemCount > 0 ? 'ok' : 'warn'">
                {{ c.itemCount }} 条
              </span>
            </span>
            <span class="fm-cand-url">{{ c.url }}</span>
            <span v-if="c.note" class="fm-cand-note">{{ c.note }}</span>
          </span>
        </label>
        <button v-if="hiddenCount > 0 || showAll" class="sm sr-more" @click="showAll = !showAll">
          {{ showAll ? '收起' : ('还有 ' + hiddenCount + ' 个候选，展开查看') }}
        </button>
      </div>

      <!-- 发现失败：必须给出下一步，不能只说「失败了」 -->
      <div v-else-if="result && !result.ok" class="sr-fail" :class="'k-' + failKind">
        <div class="sr-fail-title">{{ result.reason }}</div>
        <div class="sr-fail-advice">{{ failAdvice }}</div>
        <div v-if="failKind === 'blocked' || failKind === 'ratelimit'" class="sr-fail-tip">
          提示：在浏览器里搜「{{ domainLabel }} RSS」，通常第一条就是订阅地址。
        </div>
      </div>
    </div>

    <!-- ============ ② 从相近领域借源 ============ -->
    <div class="sr-step">
      <div class="sr-step-head">
        <span class="sr-num" aria-hidden="true">②</span>
        <span>或者，从这些同类领域借源</span>
      </div>
      <div v-if="relatedLoading" class="hint">正在找相近领域…</div>
      <template v-else-if="related.items.length">
        <div class="hint">
          <template v-if="related.familyLabel">这些领域{{ related.hint ? '都' + related.hint + '，' : '和你选的领域相近，' }}</template>
          它们的源也能看到相关动态，先借来用，以后有专属源了再换。
        </div>
        <div class="sr-chips">
          <button
            v-for="it in related.items"
            :key="it.domain"
            class="sr-chip"
            :class="{ on: openRelated === it.domain }"
            :aria-expanded="openRelated === it.domain"
            :aria-label="'查看相近领域「' + it.label + '」的资讯源'"
            @click="toggleRelated(it.domain)"
          >{{ it.label }}<span class="sr-chip-n">{{ (it.feeds || []).length }}</span></button>
        </div>
        <div v-for="it in related.items" v-show="openRelated === it.domain" :key="'b' + it.domain" class="sr-related-list">
          <label
            v-for="f in it.feeds"
            :key="f.url"
            class="fm-cand"
            :class="{ on: relatedPicked[f.url] }"
          >
            <input
              type="checkbox"
              :checked="!!relatedPicked[f.url]"
              :aria-label="'是否订阅 ' + f.name"
              @change="toggleRelatedFeed(f.url)"
            />
            <span class="fm-cand-body">
              <span class="fm-cand-title">
                {{ f.name }}
                <!-- 契约 3.2：显示「近 14 天 N 条」，因为 itemCount（源内总数）会骗人。
                     ScienceDaily 源内 60 条，14 天内只有 10 条，只显示 60 就是假承诺。 -->
                <span v-if="f.recentKnown" class="badge" :class="f.recentCount > 0 ? 'ok' : 'warn'">
                  近 14 天 {{ f.recentCount }} 条
                </span>
                <span v-else-if="f.itemCount" class="badge muted">{{ f.itemCount }} 条</span>
              </span>
              <span class="fm-cand-url">{{ f.url }}</span>
              <!-- 近 14 天 0 条必须明说「可能已停更」，否则用户订了个死源还以为正常。
                   实测：6 个 IEEE Spectrum 源都是源内有 30 条但 14 天内 0 条。 -->
              <span v-if="f.recentKnown && f.recentCount === 0" class="fm-cand-note">
                这个源最近 14 天没有新内容，可能已停更；先订上也不影响，收不到再换。
              </span>
              <span v-else-if="f.recentKnown && f.itemCount > f.recentCount" class="fm-cand-note">
                源内共 {{ f.itemCount }} 条，按 14 天窗口采集
              </span>
              <span v-if="f.note" class="fm-cand-note">{{ f.note }}</span>
            </span>
          </label>
        </div>
      </template>
      <div v-else class="hint">
        {{ related.message || '暂时找不到明显相近的领域。用上面的第 ① 步贴一个网址更直接。' }}
      </div>
    </div>

    <!-- ============ ③ GitHub 兜底 ============ -->
    <div class="sr-step sr-step-last">
      <div class="sr-step-head">
        <span class="sr-num" aria-hidden="true">③</span>
        <span>只有 GitHub 也能正常采集，不影响使用</span>
      </div>
      <div class="hint">
        不订阅任何资讯源，这个领域也会按关键词去 GitHub 找项目，每天进你的日报。
        上面两步只是「多一条腿」，不是必填项。
      </div>
    </div>

    <!-- ============ 勾选汇总 + 确认 ============ -->
    <div v-if="toAdd.length" class="sr-commit">
      <span>已勾选 {{ toAdd.length }} 个源</span>
      <button class="primary" :disabled="adding" @click="confirmAdd">
        {{ adding ? '添加中…' : (draft ? '记下这些源' : '加进「' + (domain.name || '这个领域') + '」') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.sr {
  padding: 12px 13px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface);
}
.sr-title { font-size: 13px; font-weight: 600; color: var(--ink-2); }
.sr-sub { font-size: 12px; color: var(--ink-4); margin-top: 2px; }

.sr-step { margin-top: 14px; }
.sr-step-last { margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--line); }
.sr-step-head {
  display: flex; align-items: baseline; gap: 7px;
  font-size: 12.5px; font-weight: 550; color: var(--ink-2);
  margin-bottom: 7px;
}
.sr-num { font-family: var(--font-mono); color: var(--accent-ink); font-weight: 700; }
.sr-input { flex: 1; min-width: 0; }

.sr-result { margin-top: 9px; display: flex; flex-direction: column; gap: 7px; }
.sr-more { align-self: flex-start; }

/* 失败块：每种 kind 用同一条左边框强调，文案差异由后端 kind 决定 */
.sr-fail {
  margin-top: 9px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--amber);
  border-radius: var(--radius-sm);
  background: var(--bg-sunk);
  font-size: 12.5px;
}
.sr-fail-title { font-weight: 600; color: var(--ink); }
.sr-fail-advice { margin-top: 3px; color: var(--ink-2); }
.sr-fail-tip { margin-top: 5px; color: var(--ink-4); font-size: 11.5px; }

.sr-chips { display: flex; gap: 7px; flex-wrap: wrap; margin: 8px 0; }
.sr-chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface);
  font-size: 12.5px;
  font-family: inherit;
  color: var(--ink-2);
  cursor: pointer;
}
.sr-chip:hover { border-color: var(--line-strong); }
.sr-chip.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-ink); }
.sr-chip-n { font-family: var(--font-mono); font-size: 11px; opacity: .7; }

.sr-related-list { display: flex; flex-direction: column; gap: 7px; margin-top: 4px; }

.sr-commit {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin-top: 14px; padding-top: 11px;
  border-top: 1px solid var(--line);
  font-size: 12.5px; color: var(--ink-2);
}

/* 复用资讯源面板的候选样式（scoped 下要重新声明一遍） */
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

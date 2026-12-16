<script setup>
// 领域管理面板：卡片列表 + 新建向导 + 试采 + 诊断 + 高级设置。
//
// 设计契约 4.1：新建领域只要 3 步（叫什么 / 从哪找 / 大概想看什么），
// 其余（图标、颜色、配额、分类规则、minScore、priority）全塞进「高级设置」，
// 默认折叠。图标和颜色都是**点选**，不让用户手填 hex 或 unicode。
//
// 零 Key 全链路：试采、诊断、词根表展开、推荐资讯源全部走本地规则，不依赖 AI。
import { ref, computed, onMounted, inject, watch } from 'vue';
import { api } from '../api.js';
import {
  ICON_PRESETS, COLOR_PRESETS, statusOf, verdictOf, guessExcludeWords
} from '../domain-ui.js';
import FeedSelfRescue from './FeedSelfRescue.vue';
import TagInput from './TagInput.vue';

const toast = inject('toast');
const bump = inject('bump');
// 跳转到资讯源管理（由 SettingsView 提供）：领域卡片上的「N 个资讯源」点进去用它
const focusFeeds = inject('focusFeeds', null);

const domains = ref([]);
const loading = ref(false);
const busyId = ref('');

/** id → 诊断结果（懒加载，点开才请求，避免一次打 N 个请求） */
const diag = ref({});
const diagOpen = ref({});

/* ================= 列表 ================= */

async function loadDomains() {
  loading.value = true;
  try {
    const r = await api.domains();
    domains.value = r.domains || [];
  } catch (e) { toast('领域列表加载失败：' + e.message, 'err'); }
  finally { loading.value = false; }
}

/** 只对「有内容入选」或「明显异常」的领域自动拉诊断，避免首屏打一堆请求 */
async function loadDiagnoses() {
  const targets = domains.value.filter(function (d) { return d.enabled !== false; });
  await Promise.all(targets.map(async function (d) {
    try {
      const r = await api.diagnoseDomain(d.id);
      diag.value = Object.assign({}, diag.value, { [d.id]: r });
    } catch (e) { /* 单个领域诊断失败不影响列表 */ }
  }));
}

async function refreshDiag(id) {
  try {
    const r = await api.diagnoseDomain(id);
    diag.value = Object.assign({}, diag.value, { [id]: r });
    return r;
  } catch (e) { return null; }
}

function diagOf(d) { return diag.value[d.id] || null; }

/** 卡片状态：诊断没回来时按「有上次采集量」给个中性态 */
function cardStatus(d) {
  const g = diagOf(d);
  if (!g) return { label: d.enabled === false ? '已禁用' : '检查中…', cls: 'muted' };
  if (d.enabled === false) return { label: '已禁用', cls: 'muted' };
  return statusOf(g.status);
}

function lastCount(d) {
  const g = diagOf(d);
  if (!g) return null;
  return g.collected;
}

function toggleDiag(id) {
  diagOpen.value = Object.assign({}, diagOpen.value, { [id]: !diagOpen.value[id] });
}

/**
 * 点「N 个资讯源」→ 跳到资讯源面板，并按领域过滤。
 *
 * 为什么要跳转而不是在这里展开：资讯源的增删改、健康度、测试都在 FeedManager 里，
 * 在领域卡片里再做一套只读列表，会出现两份状态、两个真相。
 * 由 SettingsView 提供 focusFeeds 回调；拿不到（组件被单独挂载）时给一句说明，
 * 不让点击变成静默无反应。
 */
function openFeedPanel(d) {
  if (typeof focusFeeds === 'function') {
    focusFeeds({ domain: d.id, name: d.name });
    return;
  }
  toast(d.feedCount
    ? '「' + d.name + '」有 ' + d.feedCount + ' 个资讯源，可以在下方「资讯源」面板里管理'
    : '「' + d.name + '」还没有资讯源，可以在下方「资讯源」面板里添加', 'info');
}

/* ================= 启用 / 禁用 / 删除 ================= */

async function toggleEnabled(d) {
  busyId.value = d.id;
  try {
    await api.updateDomain(d.id, { enabled: d.enabled === false });
    await loadDomains();
    await refreshDiag(d.id);
    bump();
    toast(d.enabled === false ? '已启用「' + d.name + '」' : '已禁用「' + d.name + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busyId.value = ''; }
}

async function removeDomain(d) {
  if (d.builtin) { toast('内置领域不能删除，可以改为禁用', 'info'); return; }
  // C6：删除前就要说清楚会连带处理几个源，别让用户删完才发现采集停了
  const n = d.feedCount || 0;
  const extra = n > 0
    ? '\n\n这个领域名下有 ' + n + ' 个资讯源，删除后会一并停用（不再抓取）。'
    : '';
  if (!window.confirm('删除「' + d.name + '」？\n\n历史数据会保留在归档里，但不再采集新内容。' + extra)) return;
  busyId.value = d.id;
  try {
    const r = await api.removeDomain(d.id);
    await loadDomains();
    bump();
    // 用后端返回的联动明细做提示，而不是前端猜（C6）
    const disabled = (r && r.feedsDisabled) || 0;
    const unlinked = (r && r.feedsUnlinked) || 0;
    let msg = '已删除「' + d.name + '」';
    if (disabled) msg += '，' + disabled + ' 个资讯源已停用';
    if (unlinked) msg += '，' + unlinked + ' 个源仍被其它领域使用，已只摘掉本领域归属';
    toast(msg, 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busyId.value = ''; }
}

/* ================= 新建向导 ================= */

const showWizard = ref(false);
const step = ref(1);
// 「我想要 RSS / 论文源」按钮的状态：记过就换成确认文案，避免重复点
const wishRss = ref(false);
async function loadWishes() {
  try {
    const r = await api.wishes();
    wishRss.value = (r.wishes || []).some(function (w) { return w.kind === 'rss'; });
  } catch (e) { wishRss.value = false; }
}
async function wishFor(kind) {
  try {
    await api.addWish(kind);
    wishRss.value = true;
    toast('已记录，做出来会告诉你');
  } catch (e) { toast('记录失败：' + e.message); }
}
const wizard = ref(emptyWizard());
const trial = ref(null);
const trialLoading = ref(false);
const showAdvanced = ref(false);
const saving = ref(false);

/* ---------- 第 2 步：推荐资讯源（Round 4） ---------- */
//
// 背景：以前这一步只有 GitHub 一项，用户建「岩土工程」时看不到任何对口资讯源，
// 只能自己去搜 RSS 地址——这一步劝退了绝大多数人。
// 现在这里会按领域自动匹配预置的行业源，默认勾选，一键订阅。
//
// 三条硬要求：
//   1. 显示**真实条目数**（后端实测的 itemCount），让用户知道这个源活不活
//   2. 没有推荐源时明确说明，不显示空列表
//   3. 取消勾选就是不订阅，尊重用户；这个功能完全不依赖 AI（零 Key 可用）
const suggest = ref({ feeds: [], message: '', matched: '', verifiedAt: '', fallback: false });
const suggestLoading = ref(false);
/** 用户勾选状态：url → true/false。专属源默认全选，泛技术兜底源默认不选 */
const feedPicked = ref({});
/** 勾选 GitHub 开源项目（默认开） */
const wantGithub = ref(true);

const pickedFeeds = computed(function () {
  return (suggest.value.feeds || []).filter(function (f) {
    return feedPicked.value[f.url] && !f.alreadyAdded;
  });
});

/** 这批推荐是不是「泛技术兜底」（C3）：是的话默认不勾选，且要显式提示 */
const isFallback = computed(function () { return suggest.value.fallback === true; });

/**
 * 拉取推荐源：进第 2 步时调用一次；领域名改了重新拉（D2）。
 *
 * 默认勾选策略（C3）：
 *   专属源 → 默认勾选（用户建了「岩土工程」，地球科学源显然是他要的）
 *   泛技术兜底源 → **默认不勾选**。这类源是「没有专属源时的替代品」，
 *     用户勾了 Lobste.rs 之后三个月才发现日报里没有一条游戏引擎内容，
 *     比一开始就告诉他「这个领域暂时没有专属源」伤害大得多。
 *     留空是明确告知，兜底是含糊承诺。
 */
async function loadSuggest() {
  const name = wizard.value.name.trim();
  if (!name) { suggest.value = { feeds: [], message: '', matched: '', verifiedAt: '', fallback: false }; return; }
  suggestLoading.value = true;
  try {
    const r = await api.suggestedFeeds('_draft', { name: name, desc: wizard.value.desc.trim() });
    suggest.value = r;
    const fallback = r.fallback === true;
    const picked = {};
    for (const f of (r.feeds || [])) picked[f.url] = !f.alreadyAdded && !fallback;
    feedPicked.value = picked;
  } catch (e) {
    // 推荐失败不影响建领域：退化成「没有推荐源」的说明，用户仍可手动添加
    suggest.value = {
      feeds: [],
      message: '推荐源暂时读不出来，可以先建好领域，之后在资讯源面板里手动添加。',
      matched: '', verifiedAt: '', fallback: false
    };
    feedPicked.value = {};
  } finally { suggestLoading.value = false; }
}

/** 进入第 2 步：先把推荐源拉回来，避免用户看到一闪而过的空列表 */
async function goStep2() {
  if (!canGoStep2.value) return;
  step.value = 2;
  await loadSuggest();
}

// D2：第 2 步改领域名要重新拉推荐。
// 原来只在 goStep2() 时拉一次，用户把名字从「岩土工程」改成「跨境电商」，
// 推荐源还是地球科学那三个——他按新名字建了领域，却订了不相干的源。
let suggestTimer = null;
watch(function () {
  return step.value === 2 ? (wizard.value.name.trim() + '\u0000' + wizard.value.desc.trim()) : '';
}, function (val, old) {
  if (!val) return;
  // 进第 2 步那一次已经拉过了，跳过重复请求
  if (!old) return;
  if (suggestTimer) clearTimeout(suggestTimer);
  suggestTimer = setTimeout(function () { loadSuggest(); }, 400);
});

function togglePickAll(on) {
  const picked = {};
  for (const f of (suggest.value.feeds || [])) picked[f.url] = on && !f.alreadyAdded;
  feedPicked.value = picked;
}

/* ================= 空态自救：草稿领域的待订阅源（Round 5） ================= */
//
// 向导里领域还没有 id（id='' 是草稿），所以不能调 applySuggestedFeeds——
// 那个接口要真实领域 id 才能把源归属过去。
// 做法：用户在第 2 步空态里自己发现的源，先存在这里（draftFeeds），
// 点「确认启用」时和勾选的推荐源一起、在领域建好之后批量提交。
//
// 为什么不能「发现完立刻落盘」：用户在向导里点了取消，源却已经进了 feeds.json，
// 变成一个不属于任何领域的孤儿源——比没加更糟。
const draftFeeds = ref([]);   // [{ url, name, from }]

const draftFeedUrls = computed(function () {
  return draftFeeds.value.map(function (x) { return x.url; });
});

/** 已订阅的推荐源也算「已有」，避免重复勾选 */
const rescueExistingUrls = computed(function () {
  return (suggest.value.feeds || [])
    .filter(function (f) { return f.alreadyAdded; })
    .map(function (f) { return f.url; });
});

function pickDraftFeed(x) {
  if (!x || !x.url) return;
  if (draftFeeds.value.some(function (y) { return y.url === x.url; })) return;
  draftFeeds.value = draftFeeds.value.concat([{ url: x.url, name: x.name || x.url, from: x.from || '' }]);
}

function unpickDraftFeed(x) {
  const u = x && x.url;
  if (!u) return;
  draftFeeds.value = draftFeeds.value.filter(function (y) { return y.url !== u; });
}

/** 从空态里移除一个已记下的源（用户改主意） */
function dropDraftFeed(u) {
  draftFeeds.value = draftFeeds.value.filter(function (y) { return y.url !== u; });
}

function emptyWizard() {
  return {
    name: '',
    desc: '',
    icon: ICON_PRESETS[0],
    color: COLOR_PRESETS[0].hex,
    quotaArticle: 6,
    quotaRepo: 8,
    minScore: 1.5,
    priority: 100,
    freshness: 'relaxed',
    // 领域级采集门槛（Round 2 C3）。
    // 预填 30 星 / 十年窗口是**给自建领域的推荐值**，不是随便定的：
    // 新建领域的用户几乎都是垂直方向（岩土、水利、医学影像），这些赛道
    // 整个方向可能就没几个 120 星以上的仓库，用全局门槛会直接「0 条」。
    // 预填成可见的值（而不是留空跟随全局），用户才知道自己可以调、调的是什么。
    // 想要严格的项目，把它改大或清空即可。
    minStars: 30,
    windowDays: 3650,
    classifyStrong: '',
    classifyWeak: '',
    excludeText: ''
  };
}

function openWizard() {
  wizard.value = emptyWizard();
  step.value = 1;
  trial.value = null;
  showAdvanced.value = false;
  // 每次打开都重置推荐源状态，避免上一次的勾选串到新领域上
  suggest.value = { feeds: [], message: '', matched: '', verifiedAt: '' };
  feedPicked.value = {};
  draftFeeds.value = [];
  wantGithub.value = true;
  showWizard.value = true;
}

function closeWizard() {
  showWizard.value = false;
  trial.value = null;
}

const canGoStep2 = computed(function () { return wizard.value.name.trim().length > 0; });

/** 把向导里的表单整理成领域对象（试采用草稿，保存用 body） */
function draftDomain() {
  const w = wizard.value;
  const splitWords = function (s) {
    return String(s || '').split(/[\n,，、;；]+/).map(function (x) { return x.trim(); }).filter(Boolean);
  };
  return {
    id: '',
    name: w.name.trim(),
    desc: w.desc.trim(),
    icon: w.icon,
    color: w.color,
    enabled: true,
    builtin: false,
    keywords: [],
    classify: {
      strong: splitWords(w.classifyStrong),
      weak: splitWords(w.classifyWeak),
      languages: []
    },
    quota: { article: Number(w.quotaArticle) || 0, repo: Number(w.quotaRepo) || 0 },
    exclude: splitWords(w.excludeText),
    minScore: Number(w.minScore),
    priority: Number(w.priority),
    freshness: w.freshness,
    // 留空 = null = 跟随全局门槛（后端按 null 处理）
    minStars: w.minStars === '' || w.minStars == null ? null : Number(w.minStars),
    windowDays: w.windowDays === '' || w.windowDays == null ? null : Number(w.windowDays)
  };
}

/** 立即试采：不保存也能试，这是契约 4.1 的「产品信任基石」 */
async function runTrial() {
  if (!canGoStep2.value) { toast('先给领域起个名字', 'err'); return; }
  // 用户取消了「GitHub 开源项目」勾选：不跑 GitHub 试采，直接进确认页。
  // 不能假装试采成功——那是在骗用户。
  if (!wantGithub.value) {
    trial.value = null;
    step.value = 3;
    return;
  }
  trialLoading.value = true;
  trial.value = null;
  try {
    const r = await api.trialCollect(draftDomain(), { limit: 2 });
    // 默认全选「相关」：relevant 为 true 的默认勾上，weak 的也勾上但标黄提示
    r.items = (r.items || []).map(function (it) {
      return Object.assign({}, it, { checked: true });
    });
    trial.value = r;
    step.value = 3;
    if (!r.items.length) {
      toast(r.note || '这次没搜到内容，可以换个更常见的英文词试试', 'info');
    }
  } catch (e) { toast('试采失败：' + e.message, 'err'); }
  finally { trialLoading.value = false; }
}

const trialStats = computed(function () {
  if (!trial.value) return null;
  const items = trial.value.items || [];
  const checked = items.filter(function (x) { return x.checked; });
  return {
    found: items.length,
    checked: checked.length,
    relevant: trial.value.relevantCount || 0,
    // 用户勾掉的条目 → 用来生成 exclude 词建议
    unchecked: items.filter(function (x) { return !x.checked; })
  };
});

/** 用户勾掉的条目 → 猜几个 exclude 词，填进高级设置里让用户确认 */
function applyExcludeGuess() {
  const st = trialStats.value;
  if (!st || !st.unchecked.length) return;
  const words = guessExcludeWords(st.unchecked, draftDomain());
  if (!words.length) { toast('没能从勾掉的条目里提取出可用词，请手动填写排除词', 'info'); return; }
  const cur = String(wizard.value.excludeText || '').split(/[\n,，、;；]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  const merged = cur.concat(words.filter(function (w) { return cur.indexOf(w) === -1; }));
  wizard.value.excludeText = merged.join('\n');
  showAdvanced.value = true;
  toast('已把 ' + words.length + ' 个词填进「排除词」，可以在高级设置里调整', 'ok');
}

/** 确认启用：先建领域，再把试采里勾选的搜索词和勾选的推荐源一起写进去 */
async function confirmCreate() {
  if (!canGoStep2.value) { toast('领域名不能为空', 'err'); return; }
  saving.value = true;
  try {
    const body = draftDomain();
    delete body.id;
    const r = await api.addDomain(body);
    const dom = r.domain;

    // 把试采用过的英文关键词写进去（这是「下次采集有内容」的关键）
    // 用户在第 2 步取消勾选「GitHub 开源项目」就不写关键词——尊重用户的选择
    const kws = wantGithub.value ? ((trial.value && trial.value.keywords) || []) : [];
    let added = 0;
    if (kws.length) {
      try {
        const b = await api.addDomainKeywordsBatch(dom.id, kws.map(function (q) {
          return { q: q, sort: 'stars', perPage: 20, source: 'trial' };
        }));
        added = b.added || 0;
      } catch (e) { /* 批量失败不影响领域本身已建成 */ }
    }

    // 订阅用户勾选的推荐源。
    // 放在建领域之后：apply 需要真实领域 id 才能把源归属过去。
    // 失败不回滚领域——领域已经建好了，源可以之后在资讯源面板补。
    let feedMsg = '';
    const urls = pickedFeeds.value.map(function (f) { return f.url; });
    if (urls.length) {
      try {
        const fr = await api.applySuggestedFeeds(dom.id, urls);
        if (fr.added) feedMsg = '，订阅 ' + fr.added + ' 个资讯源';
      } catch (e) {
        toast('领域已建好，但资讯源订阅失败：' + e.message + '（可以在资讯源面板手动添加）', 'err');
      }
    }

    // 空态自救里用户自己发现的源（Round 5）。
    // 这些 URL 不在预置推荐列表里，applySuggestedFeeds 会全部判 failed，
    // 所以必须走 addFeed 逐个加——否则用户在第 2 步辛苦找到的源会静默丢掉。
    if (draftFeeds.value.length) {
      let selfAdded = 0;
      const failedNames = [];
      for (const x of draftFeeds.value) {
        try {
          await api.addFeed({ name: x.name, url: x.url, domain: dom.id });
          selfAdded++;
        } catch (e) {
          failedNames.push(x.name || x.url);
        }
      }
      if (selfAdded) feedMsg += '，订阅 ' + selfAdded + ' 个自己找到的资讯源';
      if (failedNames.length) {
        toast('有 ' + failedNames.length + ' 个源没能加上：' + failedNames.join('、')
          + '。可以在资讯源面板里重新添加。', 'info');
      }
    }

    await loadDomains();
    await refreshDiag(dom.id);
    bump();
    closeWizard();
    toast('已启用「' + dom.name + '」' + (added ? '，写入 ' + added + ' 个采集词' : '') + feedMsg, 'ok');
  } catch (e) { toast('创建失败：' + e.message, 'err'); }
  finally { saving.value = false; }
}

/* ================= 编辑已有领域 ================= */

const editing = ref(null);
const editForm = ref({});

/* ---------- Round 7：数值配置改下拉档位 ---------- */
// 用户不知道该填 120 还是 50，也不该记「90 天」。给出带说明的档位，
// 只有确实需要精确值时才展开手输（自定义）。
const minStarsCustom = ref(false);
const windowDaysCustom = ref(false);
const minScoreCustom = ref(false);
const priorityCustom = ref(false);

function pickMinStars(v) {
  if (v === '__custom__') { minStarsCustom.value = true; return; }
  editForm.value.minStars = v === '' ? '' : Number(v);
}
function pickWindowDays(v) {
  if (v === '__custom__') { windowDaysCustom.value = true; return; }
  editForm.value.windowDays = v === '' ? '' : Number(v);
}
function pickMinScore(v) {
  if (v === '__custom__') { minScoreCustom.value = true; return; }
  editForm.value.minScore = Number(v);
}
function pickPriority(v) {
  if (v === '__custom__') { priorityCustom.value = true; return; }
  editForm.value.priority = Number(v);
}

function openEdit(d) {
  editing.value = d;
  // 已存的值不在档位表里时，直接展开自定义，否则下拉会显示空白
  minStarsCustom.value = d.minStars != null && [30, 50, 120, 500].indexOf(Number(d.minStars)) === -1;
  windowDaysCustom.value = d.windowDays != null && [30, 90, 180, 730].indexOf(Number(d.windowDays)) === -1;
  minScoreCustom.value = d.minScore != null && [0, 1.5, 3, 6].indexOf(Number(d.minScore)) === -1;
  priorityCustom.value = d.priority != null && [10, 100, 500].indexOf(Number(d.priority)) === -1;
  editForm.value = {
    name: d.name,
    desc: d.desc || '',
    icon: d.icon || ICON_PRESETS[0],
    color: d.color || COLOR_PRESETS[0].hex,
    quotaArticle: (d.quota && d.quota.article) || 0,
    quotaRepo: (d.quota && d.quota.repo) || 0,
    minScore: d.minScore != null ? d.minScore : 1.5,
    priority: d.priority != null ? d.priority : 100,
    freshness: d.freshness || (d.builtin ? 'strict' : 'relaxed'),
    minStars: d.minStars == null ? '' : d.minStars,
    windowDays: d.windowDays == null ? '' : d.windowDays,
    excludeText: (d.exclude || []).join('\n')
  };
}

async function saveEdit() {
  const d = editing.value;
  if (!d) return;
  saving.value = true;
  try {
    const f = editForm.value;
    await api.updateDomain(d.id, {
      name: f.name.trim(),
      desc: f.desc.trim(),
      icon: f.icon,
      color: f.color,
      quota: { article: Number(f.quotaArticle) || 0, repo: Number(f.quotaRepo) || 0 },
      minScore: Number(f.minScore),
      priority: Number(f.priority),
      freshness: f.freshness,
      minStars: f.minStars === '' || f.minStars == null ? null : Number(f.minStars),
      windowDays: f.windowDays === '' || f.windowDays == null ? null : Number(f.windowDays),
      exclude: String(f.excludeText || '').split(/[\n,，、;；]+/).map(function (s) { return s.trim(); }).filter(Boolean)
    });
    await loadDomains();
    await refreshDiag(d.id);
    bump();
    editing.value = null;
    toast('已保存「' + f.name + '」', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { saving.value = false; }
}

onMounted(async function () {
  await loadDomains();
  loadDiagnoses();
  loadWishes();
});

defineExpose({ loadDomains });
</script>

<template>
  <div class="panel">
    <div class="dm-head">
      <h2>我的领域</h2>
      <button class="primary" @click="openWizard">+ 新建领域</button>
    </div>
    <div class="hint" style="margin-bottom:14px">
      领域决定「雷达帮你盯什么」。内置的 8 个可以禁用、改颜色、改配额，但不能删除；
      自己建的可以随时删。所有配置都在本机，不需要联网或 AI。
    </div>

    <div v-if="loading && !domains.length" class="hint">正在读取领域配置…</div>

    <div v-else class="dm-list">
      <div
        v-for="d in domains"
        :key="d.id"
        class="dm-card"
        :class="{ off: d.enabled === false, warn: cardStatus(d).cls === 'warn' || cardStatus(d).cls === 'err' }"
      >
        <div class="dm-main">
          <span class="dm-icon" :style="{ borderColor: d.color }" aria-hidden="true">{{ d.icon }}</span>
          <div class="dm-info">
            <div class="dm-name">
              {{ d.name }}
              <span v-if="d.builtin" class="badge muted">内置</span>
              <span class="badge" :class="cardStatus(d).cls">{{ cardStatus(d).label }}</span>
            </div>
            <div class="dm-meta">
              <span v-if="lastCount(d) !== null">上次采集 <b>{{ lastCount(d) }}</b> 条</span>
              <span v-else class="hint-inline">还没有采集记录</span>
              <span class="dm-sep">·</span>
              <span>{{ (d.keywords || []).length }} 个采集词</span>
              <span class="dm-sep">·</span>
              <!-- 资讯源数量（Round 4）：点进去跳到资讯源面板，能看是哪些 -->
              <button
                class="link-btn dm-feed-link"
                :class="{ 'dm-feed-none': !d.feedCount }"
                :aria-label="'查看「' + d.name + '」的资讯源'"
                @click="openFeedPanel(d)"
              >{{ d.feedCount ? d.feedCount + ' 个资讯源' : '没有资讯源' }}</button>
              <span v-if="(d.exclude || []).length" class="dm-sep">·</span>
              <span v-if="(d.exclude || []).length">{{ d.exclude.length }} 个排除词</span>
            </div>
            <!-- 异常时一句话说清原因（契约 4.3：用人话，不露内部标识符） -->
            <div
              v-if="diagOf(d) && diagOf(d).reasons.length"
              class="dm-reason"
            >
              <span class="dm-reason-dot" aria-hidden="true"></span>
              {{ diagOf(d).reasons[0].message }}
              <button class="link-btn" @click="toggleDiag(d.id)">
                {{ diagOpen[d.id] ? '收起' : '查看全部 ' + diagOf(d).reasons.length + ' 条' }}
              </button>
            </div>
            <div v-if="diagOpen[d.id] && diagOf(d)" class="dm-diag">
              <div v-for="(r, i) in diagOf(d).reasons" :key="i" class="dm-diag-row">
                <b>{{ r.title }}</b>
                <div>{{ r.message }}</div>
                <div v-if="r.suggest && r.suggest.length" class="dm-diag-suggest">
                  可以试试：
                  <code v-for="w in r.suggest" :key="w" class="dm-word">{{ w }}</code>
                </div>
              </div>
              <div v-if="diagOf(d).suggestions.length" class="dm-diag-actions">
                <div v-for="(s, i) in diagOf(d).suggestions" :key="i" class="dm-diag-tip">→ {{ s }}</div>
              </div>
              <div class="dm-diag-foot">
                诊断时间 {{ diagOf(d).checkedAt ? diagOf(d).checkedAt.slice(0, 19).replace('T', ' ') : '—' }}
              </div>
            </div>
          </div>
        </div>

        <div class="dm-actions">
          <button class="sm" :disabled="busyId === d.id" @click="openEdit(d)">编辑</button>
          <button class="sm" :disabled="busyId === d.id" @click="toggleEnabled(d)">
            {{ d.enabled === false ? '启用' : '禁用' }}
          </button>
          <button
            class="sm danger"
            :disabled="busyId === d.id || d.builtin"
            :title="d.builtin ? '内置领域只能禁用，不能删除' : '删除这个领域'"
            @click="removeDomain(d)"
          >删除</button>
        </div>
      </div>
    </div>
  </div>

  <!-- ================= 新建向导 ================= -->
  <div v-if="showWizard" class="modal-mask" @click.self="closeWizard">
    <div class="modal" style="max-width:660px" role="dialog" aria-modal="true" aria-labelledby="wiz-title">
      <h3 id="wiz-title">新建领域</h3>

      <div class="wiz-steps" aria-hidden="true">
        <span class="wiz-step" :class="{ on: step === 1, done: step > 1 }">1 叫什么</span>
        <span class="wiz-step" :class="{ on: step === 2, done: step > 2 }">2 从哪找</span>
        <span class="wiz-step" :class="{ on: step === 3 }">3 确认</span>
      </div>

      <!-- 第 1 步：领域叫什么 -->
      <div v-if="step === 1" class="wiz-body">
        <div class="field">
          <label>领域叫什么？</label>
          <input
            v-model="wizard.name"
            aria-label="领域名称"
            placeholder="例如：岩土工程"
            @keydown.enter="canGoStep2 && goStep2()"
          />
          <div class="hint">中文就行，不用想英文名。系统会用本地词根表自动找出能搜到东西的英文词。</div>
        </div>
        <div class="field">
          <label>大概想看什么？（可选）</label>
          <input v-model="wizard.desc" aria-label="领域说明" placeholder="例如：边坡监测、基坑支护" />
          <div class="hint">一句话说明关注点，会用来生成更准的英文检索词，也用来匹配对口的行业资讯源。</div>
        </div>
        <div class="actions">
          <button @click="closeWizard">取消</button>
          <button class="primary" :disabled="!canGoStep2" @click="goStep2">下一步</button>
        </div>
      </div>

      <!-- 第 2 步：想从哪找 -->
      <div v-else-if="step === 2" class="wiz-body">
        <div class="field">
          <label>想从哪找？</label>
          <div class="hint" style="margin:-1px 0 12px">
            勾选的内容会在建好领域后自动订阅。不勾就是不订阅，之后随时能改。
          </div>

          <!-- ① GitHub 开源项目：一直有，用户可取消 -->
          <label class="wiz-source-pick" :class="{ on: wantGithub }">
            <input type="checkbox" v-model="wantGithub" aria-label="是否从 GitHub 开源项目找内容" />
            <span class="wiz-source-body">
              <span class="wiz-source-title">
                <b>GitHub 开源项目</b>
                <span class="badge muted">开源项目</span>
              </span>
              <span class="hint-inline">
                按领域名自动展开英文检索词去搜，试采能看到真实结果。
              </span>
            </span>
          </label>

          <!-- ② 行业资讯源：本轮新增，默认勾选 -->
          <div class="wiz-feeds">
            <div class="wiz-feeds-head">
              <label class="wiz-source-pick wiz-source-pick-head" :class="{ on: pickedFeeds.length > 0 }">
                <input
                  type="checkbox"
                  :checked="pickedFeeds.length > 0 && pickedFeeds.length === (suggest.feeds || []).filter(f => !f.alreadyAdded).length"
                  :disabled="suggestLoading || !(suggest.feeds || []).filter(f => !f.alreadyAdded).length"
                  aria-label="是否订阅全部推荐资讯源"
                  @change="togglePickAll($event.target.checked)"
                />
                <span class="wiz-source-body">
                  <span class="wiz-source-title">
                    <b>行业资讯源</b>
                    <span v-if="suggestLoading" class="badge muted">正在匹配…</span>
                    <span v-else-if="pickedFeeds.length" class="badge accent">推荐 {{ pickedFeeds.length }} 个</span>
                    <span v-else-if="isFallback && (suggest.feeds || []).length" class="badge warn">泛技术源</span>
                    <span v-else-if="(suggest.feeds || []).length" class="badge muted">已取消订阅</span>
                  </span>
                  <span class="hint-inline">
                    对口行业的资讯站，采集时和 GitHub 项目一起进你的日报。
                  </span>
                </span>
              </label>

              <!-- 加载中 -->
              <div v-if="suggestLoading" class="hint" style="padding:4px 2px 0">正在为「{{ wizard.name }}」匹配资讯源…</div>

              <!-- 有推荐：逐个列出，显示真实条目数 -->
              <div v-else-if="(suggest.feeds || []).length" class="wiz-feed-list">
                <!-- C3：泛技术兜底必须显式说明，且默认不勾选。
                     留空是明确告知，兜底是含糊承诺。 -->
                <div v-if="isFallback" class="wiz-feed-fallback">
                  <div class="wiz-feed-fallback-title">这类领域暂无专属资讯源</div>
                  <div class="hint">
                    <!-- P1-2：用后端给的领域名，不要硬编码「泛技术」——
                         兜底到的可能是地球科学 / 健康医学 / 财会，说成「泛技术」是错的 -->
                    下面是{{ suggest.fallbackLabel || '泛技术' }}方向的通用源，内容不专门针对「{{ wizard.name }}」。
                    默认没有勾选，你可以自行决定是否订阅；不订也能正常用 GitHub 采集。
                  </div>
                </div>
                <label
                  v-for="f in suggest.feeds"
                  :key="f.url"
                  class="wiz-feed"
                  :class="{ on: feedPicked[f.url] && !f.alreadyAdded, added: f.alreadyAdded }"
                >
                  <input
                    type="checkbox"
                    :checked="!!feedPicked[f.url] && !f.alreadyAdded"
                    :disabled="f.alreadyAdded"
                    :aria-label="'是否订阅资讯源：' + f.name"
                    @change="feedPicked = Object.assign({}, feedPicked, { [f.url]: $event.target.checked })"
                  />
                  <span class="wiz-feed-body">
                    <span class="wiz-feed-title">
                      {{ f.name }}
                      <span v-if="f.alreadyAdded" class="badge muted">已订阅</span>
                      <span v-else-if="f.itemCount" class="wiz-feed-count">{{ f.itemCount }} 条</span>
                      <span v-else class="badge warn">还没抓到条目</span>
                    </span>
                    <span v-if="f.note" class="wiz-feed-note">{{ f.note }}</span>
                  </span>
                </label>
                <div class="wiz-feed-foot">
                  这些源已实测可用
                  <template v-if="suggest.verifiedAt"> · 最后验证 {{ suggest.verifiedAt }}</template>
                </div>
              </div>

              <!-- 没推荐：不再是一句干巴巴的提示，而是三步自救出口（Round 5 / 契约 4.5） -->
              <FeedSelfRescue
                v-else
                class="wiz-rescue"
                :domain="{ id: '', name: wizard.name, desc: wizard.desc }"
                draft
                :existing-urls="rescueExistingUrls"
                :picked-urls="draftFeedUrls"
                @pick="pickDraftFeed"
                @unpick="unpickDraftFeed"
              />
            </div>

            <!-- 空态自救里已经记下的源：列出来让用户能反悔 -->
            <div v-if="draftFeeds.length" class="wiz-draft-feeds">
              <div class="wiz-draft-head">确认启用后会订阅这 {{ draftFeeds.length }} 个源</div>
              <div v-for="x in draftFeeds" :key="x.url" class="wiz-draft-row">
                <span class="wiz-draft-name">{{ x.name }}</span>
                <span class="wiz-draft-url">{{ x.url }}</span>
                <button
                  class="link-btn"
                  :aria-label="'不再订阅 ' + x.name"
                  @click="dropDraftFeed(x.url)"
                >不要了</button>
              </div>
              <div class="hint">现在还没写入，点下面的「立即试采」或取消都不会留下痕迹。</div>
            </div>
          </div>
        </div>

        <div class="actions">
          <button @click="step = 1">上一步</button>
          <button class="primary" :disabled="trialLoading" @click="runTrial">
            {{ trialLoading ? '正在搜索…' : (wantGithub ? '立即试采' : '下一步') }}
          </button>
        </div>
        <div v-if="trialLoading" class="hint" style="margin-top:8px">
          正在用 GitHub 搜 1-2 个词，最多等 30 秒…
        </div>
      </div>

      <!-- 第 3 步：试采结果 + 确认 -->
      <div v-else class="wiz-body">
        <div v-if="trial" class="wiz-trial">
          <div class="wiz-trial-head">
            <b>
              找到 {{ trialStats.found }} 条，{{ trialStats.relevant }} 条看起来相关
            </b>
            <span class="hint-inline">用了 {{ trial.elapsedMs }} ms</span>
          </div>
          <div class="wiz-trial-words">
            实际用的搜索词：
            <code v-for="w in trial.keywords" :key="w" class="dm-word">{{ w }}</code>
            <span v-if="trial.fromRoots" class="hint-inline">（由本地词根表从「{{ wizard.name }}」展开）</span>
          </div>
          <div v-if="trial.note" class="hint">{{ trial.note }}</div>
          <div v-if="trial.timedOut" class="hint">
            搜索超过 30 秒，下面只是已经拿到的部分结果。
          </div>

          <div v-if="trialStats.found" class="wiz-trial-list">
            <div class="wiz-trial-hint">
              勾掉不相关的内容，确认时会把它们变成这个领域的「排除词」，以后不再出现。
            </div>
            <label
              v-for="(it, i) in trial.items"
              :key="i"
              class="wiz-item"
              :class="{ weak: it.whyLevel === 'weak' && it.checked }"
            >
              <input type="checkbox" v-model="it.checked" :aria-label="'是否相关：' + it.title" />
              <span class="wiz-item-body">
                <span class="wiz-item-title">
                  {{ it.title }}
                  <span v-if="it.stars" class="wiz-stars">★ {{ it.stars }}</span>
                  <span v-if="it.language" class="badge muted">{{ it.language }}</span>
                </span>
                <span v-if="it.description" class="wiz-item-desc">{{ it.description }}</span>
                <span class="wiz-item-why" :class="it.whyLevel">{{ it.why }}</span>
              </span>
            </label>
          </div>
          <div v-else class="empty" style="padding:28px 12px">
            <div class="empty-title">这次没搜到内容</div>
            <div class="empty-sub">
              {{ trial.note || '可以换一个更常见的英文词，或者先把领域建好，之后在关键词面板里调整。' }}
            </div>
          </div>

          <div v-if="trialStats.unchecked.length" class="wiz-exclude">
            <button class="sm" @click="applyExcludeGuess">
              把勾掉的 {{ trialStats.unchecked.length }} 条变成排除词
            </button>
            <span class="hint-inline">会自动填进高级设置的「排除词」，可再调整</span>
          </div>

          <div v-if="trial.errors && trial.errors.length" class="hint">
            {{ trial.errors[0] }}
          </div>
        </div>

        <!-- 高级设置：默认折叠 -->
        <div class="wiz-adv">
          <button class="link-btn" :aria-expanded="showAdvanced" @click="showAdvanced = !showAdvanced">
            {{ showAdvanced ? '▾' : '▸' }} 高级设置（图标、颜色、配额、阈值）
          </button>

          <div v-if="showAdvanced" class="wiz-adv-body">
            <div class="field">
              <label>图标</label>
              <div class="preset-row">
                <button
                  v-for="ic in ICON_PRESETS"
                  :key="ic"
                  class="preset-icon"
                  :class="{ on: wizard.icon === ic }"
                  :aria-label="'选择图标 ' + ic"
                  :aria-pressed="wizard.icon === ic"
                  @click="wizard.icon = ic"
                >{{ ic }}</button>
              </div>
            </div>

            <div class="field">
              <label>颜色</label>
              <div class="preset-row">
                <button
                  v-for="c in COLOR_PRESETS"
                  :key="c.hex"
                  class="preset-color"
                  :class="{ on: wizard.color === c.hex }"
                  :style="{ background: c.hex }"
                  :aria-label="'选择颜色 ' + c.name"
                  :aria-pressed="wizard.color === c.hex"
                  @click="wizard.color = c.hex"
                ></button>
              </div>
            </div>

            <div class="wiz-grid2">
              <div class="field">
                <label>每次采集文章上限</label>
                <input v-model.number="wizard.quotaArticle" type="number" min="0" max="60" aria-label="文章配额" />
              </div>
              <div class="field">
                <label>每次采集项目上限</label>
                <input v-model.number="wizard.quotaRepo" type="number" min="0" max="60" aria-label="项目配额" />
              </div>
            </div>

            <div class="field">
              <label>时效策略</label>
              <select v-model="wizard.freshness" aria-label="时效策略">
                <option value="relaxed">宽松（推荐，垂直领域用这个）</option>
                <option value="off">最宽（仍会排除明显废弃的项目）</option>
                <option value="strict">严格（只收最近爆发的新项目）</option>
              </select>
              <div class="hint">
                三档都能收老项目，区别只在「多少星才算有人用」。满足下面任意一条就收：
                涨得快、星数够、或者两年内有过更新。
                <br />
                宽松（推荐）：★≥50 或 两年内更新过。垂直领域用这个。
                <br />
                最宽：★≥30 或 两年内更新过，比宽松更不筛。
                <br />
                严格：只收「近期新建、星数涨得快」的项目，适合 AI、开发工具这类热门方向；岩土、医学影像这类垂直领域的老仓库会被全部过滤掉。
              </div>
            </div>

            <div class="field">
              <label>本领域的采集门槛</label>
              <div class="dm-row2">
                <input
                  v-model="wizard.minStars"
                  type="number"
                  min="0"
                  max="100000"
                  aria-label="本领域最低星数"
                  placeholder="最低星数，留空跟随全局"
                />
                <input
                  v-model="wizard.windowDays"
                  type="number"
                  min="1"
                  max="3650"
                  aria-label="本领域时间窗天数"
                  placeholder="时间窗天数，留空跟随全局"
                />
              </div>
              <div class="hint">
                留空就用全局设置（★≥120、最近 90 天）。<strong>垂直领域建议调低</strong>：
                岩土、水利、医学影像这类方向整个赛道可能就没几个 120 星以上的项目，
                用全局门槛会一条都采不到。
              </div>
            </div>

            <div class="field">
              <label>分类词（命中即归入本领域）</label>
              <TagInput
                v-model="wizard.classifyStrong"
                aria-label="分类强词"
                placeholder="岩土、边坡、基坑…输入后按回车"
                :max="20"
              />
              <div class="hint">留空会自动用词根表生成，一般不用填。</div>
            </div>

            <div class="field">
              <label>排除词（命中即丢弃）</label>
              <TagInput
                v-model="wizard.excludeText"
                aria-label="排除词"
                placeholder="评测、广告、招聘…输入后按回车"
                :max="30"
              />
              <div class="hint">试采时勾掉的内容，点上面的按钮会自动填到这里。</div>
            </div>

            <div class="wiz-grid2">
              <div class="field">
                <label>分类阈值</label>
                <input v-model.number="wizard.minScore" type="number" min="0" max="20" step="0.5" aria-label="分类阈值" />
                <div class="hint">命中一个分类词得 3 分。0 表示命中即算。</div>
              </div>
              <div class="field">
                <label>优先级</label>
                <input v-model.number="wizard.priority" type="number" min="0" max="999" aria-label="分类优先级" />
                <div class="hint">数值越小越优先。默认 100，比内置领域（200+）优先。</div>
              </div>
            </div>
          </div>
        </div>

        <div class="actions">
          <button @click="step = 2">重新试采</button>
          <button class="primary" :disabled="saving" @click="confirmCreate">
            {{ saving ? '保存中…' : '确认，启用' }}
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- ================= 编辑已有领域 ================= -->
  <div v-if="editing" class="modal-mask" @click.self="editing = null">
    <div class="modal" style="max-width:600px" role="dialog" aria-modal="true" aria-labelledby="edit-title">
      <h3 id="edit-title">编辑「{{ editing.name }}」</h3>

      <div class="field">
        <label>名称</label>
        <input v-model="editForm.name" aria-label="领域名称" />
      </div>
      <div class="field">
        <label>说明</label>
        <input v-model="editForm.desc" aria-label="领域说明" placeholder="一句话说明这个领域关注什么" />
      </div>
      <div class="field">
        <label>图标</label>
        <div class="preset-row">
          <button
            v-for="ic in ICON_PRESETS"
            :key="ic"
            class="preset-icon"
            :class="{ on: editForm.icon === ic }"
            :aria-label="'选择图标 ' + ic"
            :aria-pressed="editForm.icon === ic"
            @click="editForm.icon = ic"
          >{{ ic }}</button>
        </div>
      </div>
      <div class="field">
        <label>颜色</label>
        <div class="preset-row">
          <button
            v-for="c in COLOR_PRESETS"
            :key="c.hex"
            class="preset-color"
            :class="{ on: editForm.color === c.hex }"
            :style="{ background: c.hex }"
            :aria-label="'选择颜色 ' + c.name"
            :aria-pressed="editForm.color === c.hex"
            @click="editForm.color = c.hex"
          ></button>
        </div>
      </div>
      <div class="wiz-grid2">
        <div class="field">
          <label>文章上限</label>
          <input v-model.number="editForm.quotaArticle" type="number" min="0" max="60" aria-label="文章配额" />
        </div>
        <div class="field">
          <label>项目上限</label>
          <input v-model.number="editForm.quotaRepo" type="number" min="0" max="60" aria-label="项目配额" />
        </div>
      </div>
      <div class="field">
        <label>时效策略</label>
        <select v-model="editForm.freshness" aria-label="时效策略">
          <option value="strict">严格（只收最近爆发的新项目）</option>
          <option value="relaxed">宽松（垂直领域推荐，★≥50 或两年内更新）</option>
          <option value="off">最宽（★≥30 或两年内更新，比宽松更不筛）</option>
        </select>
      </div>
      <div class="wiz-grid2">
        <div class="field">
          <label>最低星数</label>
          <!-- Round 7：原来要用户手填 120 / 50 这种数字，不知道该填多少。
               改成档位下拉，每个档位都写明适用场景；需要精确值才选「自定义」。 -->
          <select v-if="!minStarsCustom" :value="String(editForm.minStars ?? '')"
            aria-label="本领域最低星数" @change="pickMinStars($event.target.value)">
            <option value="">跟随全局（★≥120）</option>
            <option value="30">★≥30　只看有人用过的</option>
            <option value="50">★≥50　垂直领域推荐</option>
            <option value="120">★≥120　和全局一致</option>
            <option value="500">★≥500　只要成熟项目</option>
            <option value="__custom__">自定义…</option>
          </select>
          <div v-else class="row" style="gap:8px">
            <input v-model.number="editForm.minStars" type="number" min="0" max="100000"
              aria-label="自定义最低星数" placeholder="填数字" />
            <button class="sm" @click="minStarsCustom = false; editForm.minStars = ''">用回档位</button>
          </div>
        </div>
        <div class="field">
          <label>时间窗</label>
          <select v-if="!windowDaysCustom" :value="String(editForm.windowDays ?? '')"
            aria-label="本领域时间窗天数" @change="pickWindowDays($event.target.value)">
            <option value="">跟随全局（90 天）</option>
            <option value="30">最近 30 天　追新</option>
            <option value="90">最近 90 天　和全局一致</option>
            <option value="180">最近半年　垂直领域推荐</option>
            <option value="730">最近两年　冷门领域</option>
            <option value="__custom__">自定义…</option>
          </select>
          <div v-else class="row" style="gap:8px">
            <input v-model.number="editForm.windowDays" type="number" min="1" max="3650"
              aria-label="自定义时间窗天数" placeholder="填天数" />
            <button class="sm" @click="windowDaysCustom = false; editForm.windowDays = ''">用回档位</button>
          </div>
        </div>
      </div>
      <div class="hint" style="margin-top:-4px">
        留空就用全局门槛（★≥120、最近 90 天）。垂直领域一般选「★≥50 + 最近半年」。
      </div>
      <div class="field">
        <label>排除词</label>
        <TagInput
          v-model="editForm.excludeText"
          aria-label="排除词"
          placeholder="评测、广告…输入后按回车"
          :max="30"
        />
        <div class="hint">命中这些词的内容会被直接丢弃，不进入本领域。</div>
      </div>
      <div class="wiz-grid2">
        <div class="field">
          <label>分类阈值</label>
          <!-- 命中一个分类词得 3 分，所以阈值其实就是「要命中几个词」 -->
          <select v-if="!minScoreCustom" :value="String(editForm.minScore)"
            aria-label="分类阈值" @change="pickMinScore($event.target.value)">
            <option value="0">0 分　命中任一分类词就算</option>
            <option value="1.5">1.5 分　宽松（推荐）</option>
            <option value="3">3 分　要命中 1 个词</option>
            <option value="6">6 分　要命中 2 个词</option>
            <option value="__custom__">自定义…</option>
          </select>
          <div v-else class="row" style="gap:8px">
            <input v-model.number="editForm.minScore" type="number" min="0" max="20" step="0.5"
              aria-label="自定义分类阈值" />
            <button class="sm" @click="minScoreCustom = false; editForm.minScore = 1.5">用回档位</button>
          </div>
        </div>
        <div class="field">
          <label>优先级</label>
          <select v-if="!priorityCustom" :value="String(editForm.priority)"
            aria-label="分类优先级" @change="pickPriority($event.target.value)">
            <option value="10">最高　比所有内置领域优先</option>
            <option value="100">较高　默认（推荐）</option>
            <option value="500">较低　内置领域先匹配</option>
            <option value="__custom__">自定义…</option>
          </select>
          <div v-else class="row" style="gap:8px">
            <input v-model.number="editForm.priority" type="number" min="0" max="999"
              aria-label="自定义分类优先级" />
            <button class="sm" @click="priorityCustom = false; editForm.priority = 100">用回档位</button>
          </div>
        </div>
      </div>
      <div class="hint" style="margin-top:-4px">
        数值越小越优先。内置领域是 200+，所以默认 100 会让你的领域先匹配到内容。
      </div>

      <div class="actions">
        <button @click="editing = null">取消</button>
        <button class="primary" :disabled="saving" @click="saveEdit">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dm-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
/* 两列并排的输入框（星数门槛 / 时间窗） */
.dm-row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.dm-head h2 { margin: 0; }
.dm-list { display: flex; flex-direction: column; gap: 9px; }

.dm-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  transition: border-color .16s;
}
.dm-card:hover { border-color: var(--line-strong); }
.dm-card.off { opacity: .58; }
.dm-card.warn { border-left: 3px solid var(--amber); }
.dm-main { display: flex; gap: 11px; flex: 1; min-width: 0; }

.dm-icon {
  flex: 0 0 auto;
  width: 34px; height: 34px;
  display: flex; align-items: center; justify-content: center;
  font-size: 17px;
  border: 1px solid var(--line);
  border-left-width: 3px;
  border-radius: 8px;
  background: var(--surface);
}
.dm-info { flex: 1; min-width: 0; }
.dm-name { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 13.5px; font-weight: 600; color: var(--ink); }
.dm-meta { display: flex; gap: 7px; align-items: center; font-size: 12px; color: var(--ink-4); margin-top: 2px; flex-wrap: wrap; }
.dm-meta b { color: var(--ink-2); font-family: var(--font-mono); }
.dm-sep { opacity: .45; }

.dm-reason {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 6px;
  padding: 6px 9px;
  background: var(--amber-soft);
  border-radius: 5px;
  font-size: 12px;
  color: var(--amber-ink);
  line-height: 1.55;
  flex-wrap: wrap;
}
.dm-reason-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); margin-top: 5px; flex: 0 0 6px; }
.link-btn {
  background: none; border: none; padding: 0;
  color: var(--accent); font-size: 12px;
  text-decoration: underline; cursor: pointer;
  margin-left: 4px;
}
.link-btn:hover { background: none; color: var(--accent-ink); }
/* 键盘用户也要看得到（原来只有 :hover，Tab 过去毫无提示） */
.link-btn:focus-visible { background: none; color: var(--accent-ink); outline-offset: 1px; }

.dm-diag {
  margin-top: 8px;
  padding: 10px 12px;
  background: var(--bg-sunk);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--ink-2);
  line-height: 1.65;
}
.dm-diag-row + .dm-diag-row { margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--line-soft); }
.dm-diag-row b { color: var(--ink); font-weight: 600; }
.dm-diag-suggest { margin-top: 3px; color: var(--ink-3); }
.dm-diag-actions { margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--line-soft); }
.dm-diag-tip { color: var(--accent-ink); }
.dm-diag-foot { margin-top: 8px; font-size: 11px; color: var(--ink-4); }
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

.dm-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
.hint-inline { font-size: 11.5px; color: var(--ink-4); }

/* 向导 */
.wiz-steps { display: flex; gap: 6px; margin-bottom: 16px; }
.wiz-step {
  flex: 1;
  text-align: center;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--bg-sunk);
  font-size: 11.5px;
  color: var(--ink-4);
}
.wiz-step.on { background: var(--accent); color: #fff; font-weight: 600; }
.wiz-step.done { background: var(--accent-soft); color: var(--accent-ink); }
.wiz-body { display: flex; flex-direction: column; }
.wiz-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

.wiz-source {
  display: flex; align-items: flex-start; gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  cursor: default;
}
.wiz-source span { display: flex; flex-direction: column; gap: 1px; }
.wiz-source b { font-size: 13px; color: var(--ink); }
.wiz-source-icon { font-size: 13px; line-height: 1.4; }
.wish-btn { margin-top: 8px; }
.wish-done { margin-top: 8px; font-size: 12px; color: var(--ink-3); }

/* ---- 第 2 步：数据源勾选（Round 4） ---- */
.wiz-source-pick {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--panel-2);
  cursor: pointer;
  transition: border-color .14s, background .14s;
}
.wiz-source-pick:hover { border-color: var(--line-strong); }
.wiz-source-pick.on { border-color: var(--accent); background: var(--accent-soft); }
.wiz-source-pick input {
  width: auto; flex: 0 0 auto; margin-top: 2px;
  accent-color: var(--accent);
}
.wiz-source-pick:has(input:disabled) { cursor: default; opacity: .75; }
.wiz-source-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.wiz-source-title {
  display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap;
}
.wiz-source-title b { font-size: 13px; color: var(--ink); }

.wiz-feeds { margin-top: 10px; }
.wiz-source-pick-head { background: var(--surface); }
.wiz-feed-list {
  margin-top: 8px;
  padding-left: 10px;
  border-left: 2px solid var(--line);
  display: flex; flex-direction: column; gap: 6px;
}
.wiz-feed {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  cursor: pointer;
  transition: border-color .14s, background .14s;
}
.wiz-feed:hover { border-color: var(--line-strong); }
.wiz-feed.on { border-color: var(--accent); background: var(--accent-soft); }
.wiz-feed.added { opacity: .62; cursor: default; }
.wiz-feed input { width: auto; flex: 0 0 auto; margin-top: 2px; accent-color: var(--accent); }
.wiz-feed-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.wiz-feed-title {
  display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap;
  font-size: 12.5px; font-weight: 550; color: var(--ink);
}
.wiz-feed-count {
  font-size: 11px; color: var(--ink-4);
  font-family: var(--font-mono);
  background: var(--bg-sunk);
  padding: 1px 6px;
  border-radius: 4px;
}
.wiz-feed-note { font-size: 11.5px; color: var(--ink-4); line-height: 1.55; }
.wiz-feed-foot { font-size: 11px; color: var(--ink-4); margin-top: 2px; }
/* C3：泛技术兜底的说明块。用警示色描边，让「这不是专属源」一眼可见，
   而不是混在正常推荐里被当成对口源勾走。 */
.wiz-feed-fallback {
  margin: 2px 0 6px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--warn, #c8862a) 38%, transparent);
  background: color-mix(in srgb, var(--warn, #c8862a) 8%, transparent);
}
.wiz-feed-fallback-title {
  font-size: 12px; font-weight: 600; margin-bottom: 2px;
  color: color-mix(in srgb, var(--warn, #c8862a) 78%, var(--ink-1));
}
.wiz-feed-empty {
  margin-top: 8px;
  padding: 11px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface);
}
.wiz-feed-empty-title { font-size: 12.5px; font-weight: 550; color: var(--ink-2); margin-bottom: 4px; }

/* 空态自救里已记下的草稿源（Round 5）：还没落盘，可反悔 */
.wiz-rescue { margin-top: 8px; }
.wiz-draft-feeds {
  margin-top: 10px;
  padding: 9px 11px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
}
.wiz-draft-head { font-size: 12.5px; font-weight: 600; color: var(--accent-ink); margin-bottom: 5px; }
.wiz-draft-row {
  display: flex; align-items: baseline; gap: 8px;
  padding: 3px 0;
  font-size: 12px;
}
.wiz-draft-name { color: var(--ink); font-weight: 550; }
.wiz-draft-url { font-family: var(--font-mono); font-size: 10.5px; color: var(--ink-4); word-break: break-all; flex: 1; min-width: 0; }
.wiz-draft-row .link-btn { flex: 0 0 auto; }

/* 领域卡片上的资讯源数量：可点，但视觉上是文字链接 */
.dm-feed-link { font-size: 12px; color: var(--accent-ink); }
.dm-feed-link.dm-feed-none { color: var(--ink-4); }

.wiz-trial { margin-bottom: 14px; }
.wiz-trial-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 5px; }
.wiz-trial-head b { font-size: 13.5px; color: var(--ink); }
.wiz-trial-words { font-size: 12px; color: var(--ink-3); margin-bottom: 8px; line-height: 1.9; }
.wiz-trial-list {
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  background: var(--surface);
}
.wiz-trial-hint { font-size: 11.5px; color: var(--ink-4); margin-bottom: 7px; }

.wiz-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 7px 6px;
  border-radius: 5px;
  cursor: pointer;
  border-bottom: 1px solid var(--line-soft);
}
.wiz-item:last-child { border-bottom: none; }
.wiz-item:hover { background: var(--panel-2); }
.wiz-item input { width: auto; margin-top: 3px; flex: 0 0 auto; accent-color: var(--accent); }
.wiz-item.weak { background: var(--amber-soft); }
.wiz-item-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.wiz-item-title { font-size: 12.5px; font-weight: 550; color: var(--ink); display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
.wiz-stars { font-family: var(--font-mono); font-size: 11px; color: var(--amber-ink); }
.wiz-item-desc {
  font-size: 11.5px; color: var(--ink-3); line-height: 1.5;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.wiz-item-why { font-size: 11px; color: var(--ink-4); }
.wiz-item-why.strong { color: var(--ok); }
.wiz-item-why.keyword { color: var(--accent-ink); }
.wiz-item-why.weak { color: var(--amber-ink); }

.wiz-exclude { margin-top: 10px; display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }

.wiz-adv { margin-top: 6px; padding-top: 10px; border-top: 1px solid var(--line-soft); }
.wiz-adv-body { margin-top: 12px; }

.preset-row { display: flex; flex-wrap: wrap; gap: 6px; }
.preset-icon {
  width: 34px; height: 34px;
  padding: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 16px;
  border-radius: 7px;
  background: var(--surface);
}
.preset-icon.on { border-color: var(--accent); background: var(--accent-soft); box-shadow: 0 0 0 2px var(--accent-glow); }
.preset-color {
  width: 26px; height: 26px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid var(--surface);
  box-shadow: 0 0 0 1px var(--line);
}
.preset-color.on { box-shadow: 0 0 0 2px var(--ink), 0 0 0 4px var(--surface); }
</style>

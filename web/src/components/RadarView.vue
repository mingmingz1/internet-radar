<script setup>
import { ref, computed, watch, onMounted, onUnmounted, inject, nextTick } from 'vue';
import { api, watchJob } from '../api.js';
import { useFavorites } from '../composables/useFavorites.js';
import { moduleColor, moduleGrad } from '../theme.js';
import { explainReason } from '../domain-ui.js';
import StatsBar from './StatsBar.vue';
import AiHotTimeline from './AiHotTimeline.vue';
import TrendAnalysis from './TrendAnalysis.vue';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');
const bump = inject('bump');
const fav = useFavorites();

const editions = ref([]);
const date = ref('');
const data = ref(null);
const loading = ref(false);
const loadError = ref('');
const keyword = ref('');
const searchHistory = ref([]);
const showHistory = ref(false);

// 关注词
const watches = ref([]);
const watchHits = ref([]);
const showWatchDialog = ref(false);
const newWatch = ref('');

async function loadWatches() {
  try {
    const r = await api.getWatches();
    watches.value = r.watches || [];
    const h = await api.getWatchHits();
    watchHits.value = h.hits || [];
  } catch (e) { /* 忽略 */ }
}

function openWatches() {
  showWatchDialog.value = true;
}

async function addWatchWord() {
  const w = newWatch.value.trim();
  if (!w) return;
  try {
    const r = await api.addWatch(w);
    watches.value = r.watches || [];
    newWatch.value = '';
    await loadWatches();
  } catch (e) { toast(e.message, 'err'); }
}

async function removeWatchWord(w) {
  try {
    const r = await api.removeWatch(w);
    watches.value = r.watches || [];
    await loadWatches();
  } catch (e) { /* 忽略 */ }
}

async function loadHistory() {
  try {
    const r = await api.getSearches();
    searchHistory.value = r.searches || [];
  } catch (e) { searchHistory.value = []; }
}

function pickHistory(q) {
  keyword.value = q;
  showHistory.value = false;
}

function onSearchBlur() {
  // 延迟关闭，等 click 先触发
  setTimeout(function () { showHistory.value = false; }, 150);
}

async function clearHistory() {
  try { await api.clearSearches(); } catch (e) { /* 忽略 */ }
  searchHistory.value = [];
}
const kindFilter = ref('all');
/**
 * 领域筛选。支持 `#radar?module=ai` 预选——
 * 日报页每节只展示 5 条，点「还有 N 条 →」跳过来时要直接筛好，
 * 否则用户还得自己再点一次领域胶囊。
 */
function initialModules() {
  try {
    const q = new URLSearchParams((location.hash.split('?')[1]) || '');
    const m = q.get('module');
    return m ? [m] : [];
  } catch (e) { return []; }
}
const activeModules = ref(initialModules());
const sortMode = ref('smart');
const onlyFav = ref(false);
const density = ref(localStorage.getItem('radar.density') || 'normal');

/**
 * 已读记录 + 仅未读筛选。
 *
 * 为什么加这个（评审指出的最要命一条）：这是每天早晚各开一次的工具，
 * 用户真正想知道的是「上次之后来了什么新的」。原来 103 条每次都从头看，
 * 唯一记住位置的办法是收藏——但收藏是「值得回看」，不是「看过了」。
 *
 * 数据存后端 data/user.json（跨浏览器、跨设备一致），
 * 不用 localStorage：换台机器打开就丢失已读状态，那这个功能等于没有。
 */
const reads = ref({});
const onlyUnread = ref(false);

async function loadReads() {
  try {
    const r = await api.getReads();
    reads.value = r.reads || {};
  } catch (e) { reads.value = {}; }
}

/** 某条是否已读。key 规则和后端 readKeyOf 保持一致（url > fullName > title）。 */
function isRead(it) {
  const key = String((it && (it.url || it.fullName || it.title)) || '').trim();
  return !!(key && reads.value[key]);
}

/** 未读条数（当前期全量，不受筛选影响） */
const unreadCount = computed(function () {
  const list = (data.value && data.value.items) || [];
  let n = 0;
  for (const it of list) if (!isRead(it)) n++;
  return n;
});

/**
 * 标记已读。前端先乐观更新（点开详情立刻变灰，不等网络），
 * 失败再回滚——这种高频小写入卡在等接口上体验很差。
 */
async function markItemsRead(items) {
  const list = Array.isArray(items) ? items : [items];
  const now = Date.now();
  const changed = [];
  for (const it of list) {
    const key = String((it && (it.url || it.fullName || it.title)) || '').trim();
    if (!key || reads.value[key]) continue;
    reads.value[key] = now;
    changed.push(it);
  }
  if (!changed.length) return;
  try { await api.markRead(changed); }
  catch (e) {
    // 回滚：写失败就不该让用户以为已读了
    for (const it of changed) {
      const key = String((it && (it.url || it.fullName || it.title)) || '').trim();
      delete reads.value[key];
    }
  }
}

/** 把当前期全部未读标为已读 */
async function markAllRead() {
  const list = ((data.value && data.value.items) || []).filter(function (it) { return !isRead(it); });
  if (!list.length) { toast('这一期已经全部读过了'); return; }
  await markItemsRead(list);
  toast('已把 ' + list.length + ' 条标为已读');
}

/** 清空已读记录（误操作或想重新过一遍时用） */
async function resetReads() {
  try {
    await api.clearReads();
    reads.value = {};
    toast('已清空已读记录');
  } catch (e) { toast('清空失败：' + e.message, 'err'); }
}

/**
 * 布局：cards（卡片网格，默认）/ compact（密集单行列表）。
 *
 * compact 是为「3-5 分钟扫读 103 条」做的：卡片一屏 6 张，列表一屏 25-30 条。
 * 两者功能完全等价（点开、收藏、安装、为什么在这里都在），只是密度不同。
 *
 * 优先读 URL 里的 ?layout=，其次 localStorage，最后默认 cards。
 * 支持 URL 是因为「布局」是一种用户会想分享的状态（"你看这个列表视图"），
 * 而且刷新后能保持——这比只存 localStorage 更符合 Web 习惯。
 */
function initialLayout() {
  try {
    const q = new URLSearchParams((location.hash.split('?')[1]) || '');
    const fromUrl = q.get('layout');
    if (fromUrl === 'cards' || fromUrl === 'compact') return fromUrl;
  } catch (e) { /* hash 里没有合法 query */ }
  const saved = localStorage.getItem('radar.layout');
  return saved === 'compact' ? 'compact' : 'cards';
}
const layout = ref(initialLayout());
watch(layout, function (v) {
  try { localStorage.setItem('radar.layout', v); } catch (e) { /* 隐私模式 */ }
  // 同步进 URL，刷新/分享都能保持
  try {
    const base = location.hash.split('?')[0] || '#radar';
    const next = v === 'compact' ? base + '?layout=compact' : base;
    if (location.hash !== next) history.replaceState(null, '', next);
  } catch (e) { /* 不支持 history 就只存 localStorage */ }
});

/**
 * 列表视图左侧那一列热度数字。
 * 仓库用星数，文章用 HN 分数——统一成一个可横向比较的量。
 * 没有热度就返回空字符串（不显示「—」）。
 *
 * 为什么去掉「—」：评审指出那一列破折号在演示时读作「数据加载失败」。
 * 实测 103 条里 54 条（52%）没有热度——一半的行挂着破折号，
 * 视觉上像半张表没加载出来。留空更干净，有值的行自然形成数字列。
 */
function rowHeat(it) {
  if (it.kind === 'repo' && it.stars) return fmtStars(it.stars);
  if (it.points) return String(it.points);
  return '';
}

/** 详情页有没有任何热度信号可显示（没有就整条不渲染，避免留白横线） */
function hasStats(it) {
  if (!it) return false;
  return !!(it.stars || it.forks || it.points || it.comments || it.source);
}

/**
 * 剥掉摘要开头的源站样板前缀。
 *
 * 实测问题（评审指出）：连续三张卡的摘要开头都是
 * 「IT之家 12 月 15 日消息，」——前 12 个字零信息量，
 * 而摘要只显示 2 行，等于花了大半空间说「这是 IT之家 发的」。
 *
 * 处理的模式：
 *   「IT之家 12 月 15 日消息，」
 *   「IT之家 12 月 15 日消息:」
 *   「据 XX 报道，」
 *   「（原标题：...）」
 *   「原标题：」
 */
function stripBoiler(it) {
  const raw = String(summaryOf(it) || '').trim();
  if (!raw) return '';
  let s = raw;
  // 源名 + 日期 + 「消息」/「报道」+ 标点
  s = s.replace(/^[\u4e00-\u9fa5A-Za-z0-9]{1,12}\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*(消息|报道|电)[，,：:]\s*/, '');
  // 「据 XX 报道，」
  s = s.replace(/^据[^，,]{1,12}(报道|消息)[，,]\s*/, '');
  // 「原标题：」「（原标题：）」
  s = s.replace(/^[（(]?原标题[：:]\s*/, '');
  // 剥完如果太短（说明原文本来就这么短），退回原文
  return s.length >= 12 ? s : raw;
}

/**
 * 列表右侧显示的标签。
 *
 * 去掉和领域名重复的标签——实测 AI 领域的条目会出现「AI MCP」「AI 开源」，
 * 左边 row-sub 已经写了「AI 前沿」，右边再挂一个「AI」是同一信息说两遍。
 * 同时去掉和语言重复的标签（Python 语言 + Python 标签）。
 */
function sideTags(it) {
  const mod = String(it.module || '');
  const lang = String(it.language || '');
  const seen = new Set();
  const out = [];
  for (const raw of (it.tags || [])) {
    const t = String(raw || '').trim();
    if (!t || seen.has(t)) continue;
    if (t === lang) continue;                 // 和语言列重复
    if (t === mod) continue;                  // 和领域 id 重复
    if (mod && t.toLowerCase() === mod.toLowerCase()) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * 时间格式化：ISO 原串（2026-12-15T07:37:45.000Z）直接显示给用户没有意义。
 * 转成本地时间「12-15 15:37」。解析失败就原样返回，不吞掉数据。
 */
function fmtTime(v) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  const p = function (n) { return String(n).padStart(2, '0'); };
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/**
 * 摘要浮层是否常显（不依赖 hover）。
 *
 * 用途有两个：
 *   · 无指针设备（触屏）本来就没有 hover，浮层永远出不来
 *   · 演示/录屏时想让摘要直接可见，不用一边讲一边悬停
 * 由 URL 的 ?preview=on 控制，默认关闭。
 */
const previewPinned = ref(false);
try {
  const q = new URLSearchParams((location.hash.split('?')[1]) || '');
  previewPinned.value = q.get('preview') === 'on';
} catch (e) { /* hash 里没有合法 query */ }

/**
 * ?open=1 时自动打开第一条的详情。
 *
 * 用途是演示和截图验证——详情抽屉只有点开才看得到，
 * 无头浏览器没法点，加个开关就能直接截到抽屉的样子。
 * 对真实用户无害：不带这个参数就完全没影响。
 *
 * 注意：watch 必须放在 items 定义**之后**。第一版放在前面，
 * 触发 TDZ（Cannot access 'items' before initialization），
 * 整个组件挂掉、页面全白——这种错误不会报在控制台显眼处，只会白屏。
 */
const autoOpen = (function () {
  try {
    const q = new URLSearchParams((location.hash.split('?')[1]) || '');
    return q.get('open') === '1';
  } catch (e) { return false; }
})();

const showExport = ref(false);
const viewMode = ref('list');
const collectingNow = ref(false);
let collectTimer = null;

async function checkCollecting() {
  try {
    const r = await api.collectStatus();
    collectingNow.value = !!r.running;
  } catch (e) { collectingNow.value = false; }
}

async function cancelCollect() {
  try {
    const r = await api.cancelCollect();
    collectingNow.value = false;
    toast(r.cancelled ? '采集已终止' : '没有正在运行的采集', r.cancelled ? 'ok' : 'info');
  } catch (e) { toast(e.message, 'err'); }
}
const searchInput = ref(null);

const detail = ref(null);
const modal = ref(null);
const installing = ref(false);
const progress = ref(0);
const progressMsg = ref('');
const installLog = ref([]);
const netInfo = ref({ bytes: 0, totalBytes: 0, speed: 0, etaSec: 0 });
const downloadLabel = ref('');
const currentJobId = ref('');
let closeJobStream = null;

// 已安装集合：用于在推荐卡片上标记，避免重复安装
const installedSet = ref(new Set());
const installedMeta = ref({});

async function loadInstalled() {
  try {
    const r = await api.installed();
    const s = new Set();
    const m = {};
    (r.installs || []).forEach(function (x) {
      s.add(x.fullName);
      m[x.fullName] = x;
    });
    installedSet.value = s;
    installedMeta.value = m;
  } catch (e) { /* 未登录或无记录时静默 */ }
}

function isInstalled(it) {
  const fn = it.fullName || it.repo;
  return fn ? installedSet.value.has(fn) : false;
}

function fmtSize(b) {
  if (!b) return '0 B';
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
  return b + ' B';
}
function fmtSpeed(bps) {
  if (!bps) return '—';
  if (bps >= 1048576) return (bps / 1048576).toFixed(1) + ' MB/s';
  if (bps >= 1024) return (bps / 1024).toFixed(0) + ' KB/s';
  return bps + ' B/s';
}
function fmtEta(sec) {
  if (!sec) return '';
  if (sec >= 60) return Math.floor(sec / 60) + ' 分 ' + Math.round(sec % 60) + ' 秒';
  return Math.round(sec) + ' 秒';
}
function fmtStars(n) {
  if (!n) return '0';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

const modules = computed(function () {
  const m = data.value && data.value.modules ? data.value.modules : null;
  if (!m || !m.order) return [];
  return m.order.map(function (k) {
    return {
      key: k,
      name: (m.modules[k] && m.modules[k].name) || k,
      icon: (m.modules[k] && m.modules[k].icon) || '',
      color: moduleColor(k),
      grad: moduleGrad(k),
      count: (data.value.items || []).filter(function (it) { return it.module === k; }).length
    };
  });
});

function itemKey(it) { return it.id || it.url || (it.fullName + '@' + it.title); }

const PAGE_SIZE = 36;
const renderLimit = ref(PAGE_SIZE);

const allItems = computed(function () {
  if (!data.value) return [];
  const kw = keyword.value.trim().toLowerCase();
  let rows = (data.value.items || []).filter(function (it) {
    if (onlyFav.value && !fav.has(itemKey(it))) return false;
    // 仅未读：这一条是「上次之后来了什么新的」的直接答案
    if (onlyUnread.value && isRead(it)) return false;
    if (kindFilter.value !== 'all' && it.kind !== kindFilter.value) return false;
    if (activeModules.value.length && activeModules.value.indexOf(it.module) === -1) return false;
    if (!kw) return true;
    const hay = [it.title, it.titleZh, it.description, it.summary, it.summaryZh, it.fullName, it.language, (it.tags || []).join(' ')]
      .filter(Boolean).join(' ').toLowerCase();
    return kw.split(/\s+/).filter(Boolean).every(function (t) { return hay.indexOf(t) !== -1; });
  });

  if (sortMode.value === 'stars') {
    rows = rows.slice().sort(function (a, b) { return (b.stars || 0) - (a.stars || 0); });
  } else if (sortMode.value === 'new') {
    rows = rows.slice().sort(function (a, b) {
      return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
    });
  } else if (sortMode.value === 'score') {
    rows = rows.slice().sort(function (a, b) { return (b.score || 0) - (a.score || 0); });
  }
  return rows;
});

// 只渲染前 N 条，滚动到底再追加，避免一次挂载上千个 DOM 节点
const items = computed(function () {
  return allItems.value.slice(0, renderLimit.value);
});

/**
 * 当前展示的条目里有没有任何热度数据。
 * 一期全是「无热度」内容时（比如纯 RSS、没有 HN/GitHub），
 * 整列都没有意义——连占位都不留，把空间还给标题。
 * 放在 items 之后（虽然 computed 惰性求值不会 TDZ，但顺序明确更安全）。
 */
const hasAnyHeat = computed(function () {
  return items.value.some(function (it) { return !!rowHeat(it); });
});

// ?open=1 时自动打开第一条详情（演示/截图用）。
// 必须放在 items 定义之后——放前面会触发 TDZ，整个组件白屏。
watch(items, function (v) {
  if (autoOpen && !detail.value && v && v.length) detail.value = v[0];
}, { once: true });

// 整期几乎全是新条目时，「新」标签就没有信息量了，隐藏掉
const allNewToday = computed(function () {
  const n = allItems.value.length;
  if (!n) return false;
  let fresh = 0;
  for (const it of allItems.value) if (it.isNewToday) fresh++;
  return fresh / n > 0.7;
});

const hasMore = computed(function () {
  return renderLimit.value < allItems.value.length;
});

function loadMore() {
  if (hasMore.value) renderLimit.value += PAGE_SIZE;
}

const sentinel = ref(null);
let io = null;

const moduleCounts = computed(function () {
  const m = {};
  (data.value && data.value.items || []).forEach(function (it) {
    m[it.module] = (m[it.module] || 0) + 1;
  });
  return m;
});

function moduleName(key) {
  const m = modules.value.find(function (x) { return x.key === key; });
  return m ? m.name : key;
}
function moduleIcon(key) {
  const m = modules.value.find(function (x) { return x.key === key; });
  return m ? m.icon : '';
}
function titleOf(it) { return it.titleZh || it.title || '(无标题)'; }

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function highlight(text) {
  const raw = escHtml(text);
  const kw = keyword.value.trim();
  if (!kw) return raw;
  const terms = kw.split(/\s+/).filter(Boolean).map(function (t) {
    return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  if (!terms.length) return raw;
  try {
    return raw.replace(new RegExp('(' + terms.join('|') + ')', 'gi'), '<mark class="hl">$1</mark>');
  } catch (e) { return raw; }
}
/**
 * 判断摘要是不是「假摘要」——只有模板话术，没有真实信息。
 *
 * 实测 103 条里有 6 条是「Hacker News 高热帖（1711 分），268 条讨论，原文未提供摘要。」
 * 这种句子被当成正文排在卡片里，评审说这是「系统日志被当成正文排版」——
 * 花 2 行空间说「没有摘要」，不如什么都不显示（热度信号已在 meta 行）。
 */
function cleanSummary(it) {
  const s = stripBoiler(it);
  if (!s) return '';
  // 纯模板句：剥掉「XX 分/讨论/未提供摘要」这些话术后就没内容了
  const stripped = s.replace(/[（(]?[^，,。]*分[^，,。]*[)）]?/g, '')
    .replace(/[（(]?\d+\s*条讨论[)）]?/g, '')
    .replace(/原文未提供摘要|未提供摘要/g, '')
    .replace(/Hacker News 高热帖|高热帖/g, '')
    .replace(/[，,。\s]/g, '');
  return stripped.length < 4 ? '' : s;
}

function summaryOf(it) { return it.summaryZh || it.summary || it.description || ''; }

/** 领域名的查表缓存：module id → 展示名（用于解释「为什么在这个领域」） */
const domains = ref([]);

async function loadDomainNames() {
  try {
    const r = await api.domains();
    domains.value = r.domains || [];
  } catch (e) { domains.value = []; }
}

const domainNameOf = computed(function () {
  const map = {};
  for (const d of domains.value) map[d.id] = d.name;
  return map;
});

/** 内置领域的 id 集合：从 domains 的 builtin 字段读，不再硬编码。
 *  硬编码的问题是：第 9 个内置领域一出现就会立刻开始泄漏内部 id。 */
const builtinIds = computed(function () {
  const set = {};
  for (const d of domains.value) if (d.builtin) set[d.id] = true;
  return set;
});

/**
 * 把 curate.js 写进历史数据的 classifyReason 翻成人话。
 * 只对用户自建领域显示（内置 8 个的归属用户早就习惯了，多一行字只是噪音）。
 */
function whyOf(it) {
  if (!it || !it.classifyReason) return '';
  // 内置领域的解释没必要常驻，太占地方；判断依据是 domains 的 builtin 字段
  if (builtinIds.value[it.module]) return '';
  const name = domainNameOf.value[it.module] || '';
  return explainReason(it.classifyReason, name);
}

function toggleModule(key) {
  const i = activeModules.value.indexOf(key);
  if (i === -1) activeModules.value.push(key);
  else activeModules.value.splice(i, 1);
}

function resetFilters() {
  keyword.value = '';
  kindFilter.value = 'all';
  activeModules.value = [];
  onlyFav.value = false;
  sortMode.value = 'smart';
}

async function cancelInstall() {
  if (!currentJobId.value) return;
  try {
    await api.cancelJob(currentJobId.value);
    progressMsg.value = '已取消';
    toast('下载已取消', 'info');
  } catch (e) { toast(e.message, 'err'); }
}

async function loadEditions() {
  try {
    const r = await api.editions();
    editions.value = r.editions || [];
    if (!date.value && editions.value.length) date.value = editions.value[0].date;
  } catch (e) { toast(e.message, 'err'); }
}

async function loadEdition() {
  loading.value = true;
  loadError.value = '';
  try {
    data.value = await api.edition(date.value || '');
  } catch (e) {
    loadError.value = (e && e.message) || '请求失败';
    toast(loadError.value, 'err');
    data.value = null;
  } finally {
    loading.value = false;
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制链接', 'ok');
  } catch (e) {
    toast('复制失败，请手动选择', 'err');
  }
}

function openLink(url) {
  if (url) window.open(url, '_blank', 'noopener');
}

function toggleFav(it) {
  const on = fav.toggle(itemKey(it), {
    fullName: it.fullName || '',
    title: it.titleZh || it.title || '',
    url: it.url || '',
    module: it.module || '',
    kind: it.kind || 'repo'
  });
  toast(on ? '已加入收藏' : '已取消收藏', on ? 'ok' : 'info');
}

/**
 * 打开详情。
 *
 * 顺手标记已读——「点开详情就算读过」是用户确认过的定义（不是另外加按钮）。
 * 不 await：标记失败不该挡住详情打开，前端已做乐观更新。
 */
function openDetail(it) {
  detail.value = it;
  markItemsRead(it);
}

async function askInstall(it) {
  const fullName = it.fullName || it.repo;
  if (!fullName) { toast('该条目没有仓库标识', 'err'); return; }
  // 已装过的再点，弹窗里给出提示
  modal.value = {
    fullName: fullName,
    title: titleOf(it),
    plan: null,
    error: '',
    alreadyInstalled: installedSet.value.has(fullName),
    installedInfo: installedMeta.value[fullName] || null
  };
  try {
    modal.value.plan = await api.plan(fullName);
  } catch (e) {
    modal.value.error = e.message;
  }
}

async function confirmInstall() {
  if (!modal.value || !modal.value.plan) return;
  installing.value = true;
  progress.value = 0;
  progressMsg.value = '准备中…';
  installLog.value = [];
  netInfo.value = { bytes: 0, totalBytes: 0, speed: 0, etaSec: 0 };
  downloadLabel.value = '';
  const fullName = modal.value.fullName;
  try {
    const r = await api.install(fullName);
    currentJobId.value = r.jobId;
    closeJobStream = watchJob(r.jobId, function (e) {
      if (typeof e.percent === 'number') progress.value = e.percent;

      // 下载阶段：只更新指标，不写日志（避免刷屏卡顿）
      if (e.phase === 'download') {
        netInfo.value = {
          bytes: e.bytes || 0,
          totalBytes: e.totalBytes || 0,
          speed: e.speed || 0,
          etaSec: e.etaSec || 0
        };
        downloadLabel.value = e.message || '';
        return;
      }

      // 其它阶段才进日志；连续相同的消息只保留一条
      if (e.message && e.phase !== 'log') {
        progressMsg.value = e.message;
        const last = installLog.value[installLog.value.length - 1];
        const dup = last && last.message === e.message && last.phase === e.phase;
        if (!dup) {
          installLog.value.push({ phase: e.phase, message: e.message });
          if (installLog.value.length > 40) installLog.value.shift();
        }
      }
    }, function (res) {
      installing.value = false;
      if (res && res.ok) {
        modal.value = null;
        installedSet.value = new Set([...installedSet.value, fullName]);
        bump();
        toast('安装完成：' + fullName, 'ok');
      } else {
        const msg = (res && res.error) ? res.error : '安装失败';
        progressMsg.value = '安装失败：' + msg;
        toast('安装失败：' + msg, 'err');
      }
    });
  } catch (e) {
    installing.value = false;
    toast(e.message, 'err');
  }
}

function onKeydown(e) {
  const tag = (e.target && e.target.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (e.key === '/' && !typing) {
    e.preventDefault();
    if (searchInput.value) searchInput.value.focus();
    return;
  }
  if (e.key === 'Escape') {
    if (detail.value) detail.value = null;
    else if (modal.value && !installing.value) modal.value = null;
    else if (typing && e.target) e.target.blur();
    return;
  }
  if (typing) return;

  // j / k：在条目间移动焦点。
  // 注意要同时匹配卡片和列表行——原来只查 '.card'，切到列表视图后
  // 键盘导航整个失效（但界面上的 kbd 提示还在，用户会以为坏了）。
  if (e.key === 'j' || e.key === 'k') {
    e.preventDefault();
    const rows = Array.from(document.querySelectorAll('.card, .row-item'));
    if (!rows.length) return;
    const cur = document.activeElement && document.activeElement.closest('.card, .row-item');
    let idx = rows.indexOf(cur);
    if (idx === -1) idx = e.key === 'j' ? -1 : rows.length;
    idx += (e.key === 'j' ? 1 : -1);
    idx = Math.max(0, Math.min(rows.length - 1, idx));
    rows[idx].focus();
    rows[idx].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  // Enter / d：打开当前焦点的详情
  const focusedCard = document.activeElement && document.activeElement.closest('.card, .row-item');
  if ((e.key === 'Enter' || e.key === 'd') && focusedCard) {
    e.preventDefault();
    // 索引必须用和 j/k 相同的选择器，否则列表视图下 focusedCard 找到了、
    // 但在 .card 列表里 indexOf 返回 -1，按 Enter 静默无效。
    const rows = Array.from(document.querySelectorAll('.card, .row-item'));
    const idx = rows.indexOf(focusedCard);
    if (idx !== -1 && items.value[idx]) openDetail(items.value[idx]);
    return;
  }
  if (e.key === 'f' && detail.value) {
    e.preventDefault();
    toggleFav(detail.value);
  }
}

// 筛选条件变化时重置分页
// 搜索历史：只在停止输入 1.2 秒后记录一次，避免每敲一个字就写盘
let searchTimer = null;
watch(keyword, function (v) {
  const kw = String(v || '').trim();
  if (searchTimer) clearTimeout(searchTimer);
  if (kw.length < 2) return;
  searchTimer = setTimeout(function () {
    try { api.addSearch(kw); } catch (e) { /* 忽略 */ }
  }, 1200);
});

watch([keyword, kindFilter, activeModules, sortMode, onlyFav, date], function () {
  renderLimit.value = PAGE_SIZE;
});

watch(date, loadEdition);
watch(density, function (v) { try { localStorage.setItem('radar.density', v); } catch (e) {} });

watch(function () { return props.refreshKey; }, function () { loadEditions(); loadInstalled(); loadEdition(); });

onMounted(async function () {
  window.addEventListener('keydown', onKeydown);
  await checkCollecting();
  loadHistory();
  loadWatches();
  collectTimer = setInterval(checkCollecting, 5000);
  // 滚动哨兵：进入视口自动加载更多
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) loadMore();
    }, { rootMargin: '300px' });
    if (sentinel.value) io.observe(sentinel.value);
  }
  // 已读记录要和期数并行加载：它决定「哪些变灰、未读几条」，
  // 放在 loadEdition 之后串行会有一段「全是未读」的闪烁。
  await Promise.all([loadEditions(), loadInstalled(), loadDomainNames(), loadReads()]);
  await loadEdition();
});
onUnmounted(function () {
  if (searchTimer) clearTimeout(searchTimer);
  window.removeEventListener('keydown', onKeydown);
  if (collectTimer) clearInterval(collectTimer);
  if (io) { io.disconnect(); io = null; }
});
</script>

<template>
  <section :class="{ dense: density === 'dense' }">
    <h1 class="sr-only">互联网雷达 · 今日收录</h1>
    <StatsBar />

    <div class="view-switch">
      <button class="chip" :class="{ on: viewMode === 'list' }" :aria-pressed="viewMode === 'list'" @click="viewMode = 'list'">本地收录</button>
      <button class="chip" :class="{ on: viewMode === 'aihot' }" @click="viewMode = 'aihot'">AI 热点时间线</button>
      <button class="chip" :class="{ on: viewMode === 'trend' }" @click="viewMode = 'trend'">趋势分析</button>
    </div>

    <AiHotTimeline v-if="viewMode === 'aihot'" />
    <TrendAnalysis v-if="viewMode === 'trend'" />

    <div v-if="watchHits.length" class="watch-bar">
      <span class="wb-icon">🔔</span>
      <span class="wb-text">关注命中 {{ watchHits.length }} 条</span>
      <div class="wb-list">
        <a
          v-for="(h, i) in watchHits.slice(0, 3)"
          :key="i"
          :href="h.url"
          target="_blank"
          rel="noopener"
          class="wb-item"
          :title="h.title"
        >{{ h.title }}</a>
      </div>
      <button class="sm ghost" @click="openWatches">管理关注</button>
    </div>

    <div v-if="collectingNow" class="collecting-bar">
      <span class="cb-dot"></span>
      <span>正在采集…</span>
      <button class="sm ghost" @click="cancelCollect">终止采集</button>
    </div>

    <div class="toolbar" v-show="viewMode === 'list'">
      <select v-model="date" class="date-select">
        <option v-for="e in editions" :key="e.date" :value="e.date">
          {{ e.date }} · {{ e.total }} 条
        </option>
      </select>

      <div class="chips">
        <button class="chip" :class="{ on: kindFilter === 'all' }" @click="kindFilter = 'all'">全部</button>
        <button class="chip" :class="{ on: kindFilter === 'repo' }" @click="kindFilter = 'repo'">开源项目</button>
        <button class="chip" :class="{ on: kindFilter === 'article' }" @click="kindFilter = 'article'">文章</button>
      </div>

      <div class="grow search-wrap">
        <input
          ref="searchInput"
          v-model="keyword"
          aria-label="搜索标题、摘要、标签、仓库名"
          placeholder="搜索标题、摘要、标签、仓库名"
          @focus="showHistory = true"
          @blur="onSearchBlur"
        />
        <div v-if="showHistory && !keyword && searchHistory.length" class="search-history">
          <div class="sh-head">
            <span>最近搜索</span>
            <button class="sh-clear" @mousedown.prevent="clearHistory">清空</button>
          </div>
          <div class="sh-list">
            <button
              v-for="s in searchHistory.slice(0, 8)"
              :key="s.q"
              class="sh-item"
              @mousedown.prevent="pickHistory(s.q)"
            >{{ s.q }}</button>
          </div>
        </div>
      </div>

      <select v-model="sortMode" class="sort-select">
        <option value="smart">默认排序</option>
        <option value="stars">按星数</option>
        <option value="new">按时间</option>
        <option value="score">按热度</option>
      </select>

      <button class="chip" :class="{ on: onlyFav }" @click="onlyFav = !onlyFav">
        ★ 收藏 {{ fav.count() }}
      </button>

      <!-- 仅未读：这个工具每天开两次，核心问题就是「上次之后来了什么新的」。
           按钮上直接显示未读条数，不用点开才知道有几条。 -->
      <button
        class="chip unread-chip"
        :class="{ on: onlyUnread }"
        :title="unreadCount ? '只看还没读过的 ' + unreadCount + ' 条' : '这一期都读过了'"
        @click="onlyUnread = !onlyUnread"
      >
        未读 <b>{{ unreadCount }}</b>
      </button>

      <button
        v-if="unreadCount"
        class="chip ghost-chip"
        title="把这一期全部标为已读"
        @click="markAllRead"
      >全部已读</button>

      <button class="chip" :class="{ on: watches.length }" @click="openWatches" :title="watches.length ? '关注词：' + watches.join('、') : '设置关注词'">
        关注 {{ watches.length || '' }}
      </button>

      <!-- 布局切换：卡片 ⇄ 列表。
           原来的 ▥/▤ 只切换卡片内边距（宽松/紧凑），一屏仍然只有 6 张卡，
           对「扫读 103 条」帮助很小。现在改成真正的布局切换：
           列表模式一屏能放 25-30 条，功能完全等价。 -->
      <div class="layout-switch" role="group" aria-label="切换布局">
        <button
          class="layout-btn"
          :class="{ on: layout === 'cards' }"
          :aria-pressed="layout === 'cards'"
          title="卡片视图：看摘要"
          @click="layout = 'cards'"
        >▦</button>
        <button
          class="layout-btn"
          :class="{ on: layout === 'compact' }"
          :aria-pressed="layout === 'compact'"
          title="列表视图：一屏看更多"
          @click="layout = 'compact'"
        >☰</button>
      </div>

      <span class="badge">{{ allItems.length }} / {{ data ? data.items.length : 0 }}</span>
      <span class="kbd-hint" title="键盘快捷键">
        <kbd>/</kbd>搜索 <kbd>j</kbd><kbd>k</kbd>移动 <kbd>d</kbd>详情
      </span>

      <div class="export-menu">
        <button class="chip icon-btn" title="导出本期数据" @click="showExport = !showExport">⇩ 导出</button>
        <div v-if="showExport" class="export-pop" @mouseleave="showExport = false">
          <a :href="'/api/export?format=md&date=' + date" download>Markdown</a>
          <a :href="'/api/export?format=csv&date=' + date" download>CSV 表格</a>
          <a :href="'/api/export?format=json&date=' + date" download>JSON 原始</a>
        </div>
      </div>
    </div>

    <div class="chips module-chips" v-show="viewMode === 'list'">
      <button
        v-for="m in modules"
        :key="m.key"
        class="chip mod-chip"
        :class="{ on: activeModules.includes(m.key) }"
        :style="{ '--mod-color': m.color }"
        @click="toggleModule(m.key)"
      >
        <span class="mod-dot" :style="{ background: m.grad }"></span>
        {{ m.icon }} {{ m.name }}
        <span class="mod-count">{{ moduleCounts[m.key] || 0 }}</span>
      </button>
    </div>

    <!-- 骨架屏 -->
    <div v-if="loading" class="grid">
      <div v-for="i in 8" :key="i" class="card skeleton">
        <div class="sk-line sk-meta"></div>
        <div class="sk-line sk-title"></div>
        <div class="sk-line sk-title short"></div>
        <div class="sk-line sk-text"></div>
        <div class="sk-line sk-text"></div>
        <div class="sk-line sk-btn"></div>
      </div>
    </div>

    <div v-else-if="loadError" class="empty">
      <div class="empty-icon">!</div>
      <div class="empty-title">这一期没取到数据</div>
      <div class="empty-sub">
        {{ loadError }}
        <button class="sm ghost" style="margin-left:8px" @click="loadEdition">重试</button>
      </div>
    </div>

    <div v-else-if="!editions.length" class="empty">
      <div class="empty-icon">◉</div>
      <div class="empty-title">还没有任何数据</div>
      <div class="empty-sub">点击右上角「立即采集」，大约需要 5 分钟</div>
    </div>

    <div v-else-if="!items.length" class="empty">
      <div class="empty-icon">∅</div>
      <div class="empty-title">{{ onlyFav ? '还没有收藏任何条目' : '没有匹配的条目' }}</div>
      <div class="empty-sub">
        <button class="sm ghost" @click="resetFilters">清空筛选条件</button>
      </div>
    </div>

    <!-- ===== 密集列表视图 =====
         为「3-5 分钟扫读 103 条」这个真实任务做的。
         卡片网格一屏只有 6 张，103 条要滚十几屏；单行列表一屏能放 25-30 条。

         每行保留全部功能（点开详情、收藏、安装、为什么在这里、热度信号），
         只是把它们压进一行。左起：领域色条 → 热度 → 标题 → 元信息 → 动作。

         为什么热度信号放在标题**左边**：扫读时眼睛沿左侧垂直扫描，
         分数在最左形成一条可比较的数字列，比放在标题后面更容易横向比对。 -->
    <div v-else-if="layout === 'compact'" class="rows" :class="{ 'rows-pinned': previewPinned, 'no-heat': !hasAnyHeat }" role="list">
      <div
        v-for="(it, idx) in items"
        :key="itemKey(it)"
        class="row-item"
        :class="{ 'is-read': isRead(it) }"
        role="listitem"
        tabindex="0"
        :aria-label="titleOf(it)"
        :style="{ '--mod-color': moduleColor(it.module), '--delay': Math.min(idx, 16) * 14 + 'ms' }"
        @click="openDetail(it)"
        @keydown.enter.prevent="openDetail(it)"
        @keydown.space.prevent="openDetail(it)"
      >
        <!-- 热度：等宽数字，右对齐，形成可比较的一列。
             无热度的单条留空，不显示「—」破折号（演示时那会被读作「加载失败」）。
             整期都没有热度时，给容器加 no-heat class 收起整列（见 .rows）。 -->
        <span class="row-heat" :class="{ empty: !rowHeat(it) }">{{ rowHeat(it) }}</span>

        <!-- 领域色条：和卡片视图同源，扫视时靠颜色分组 -->
        <span class="row-stripe" aria-hidden="true"></span>

        <!-- 标题 + 元信息 -->
        <span class="row-main">
          <span class="row-title" v-html="highlight(titleOf(it))"></span>
          <span class="row-sub">
            <span class="row-mod">{{ moduleName(it.module) }}</span>
            <span v-if="it.source" class="row-src">{{ it.source }}</span>
            <span v-if="it.kind === 'repo' && it.language">{{ it.language }}</span>
            <span v-if="it.isNewToday && !allNewToday" class="row-new">新</span>
            <span v-if="isInstalled(it)" class="row-installed">已装</span>
            <span v-if="whyOf(it)" class="row-why" :title="whyOf(it)">ⓘ</span>
          </span>
        </span>

        <!-- 右侧次要信息：语言 / 标签。
             宽屏时填满右侧空白，避免「一行字贴左、右边全空」的失衡感。
             窄屏自动隐藏，把宽度让给标题。 -->
        <span class="row-side">
          <span v-if="it.kind === 'repo' && it.language">{{ it.language }}</span>
          <span v-for="t in sideTags(it)" :key="t" class="tag">{{ t }}</span>
          <!-- 宽屏时把摘要铺在右侧，填掉 52% 的空白。
               这里用剥过样板前缀的摘要——源站开头的「IT之家 12 月 15 日消息，」
               前 12 个字零信息量，连续三行都一样的开头等于没有摘要。 -->
          <span v-if="stripBoiler(it)" class="row-side-summary">{{ stripBoiler(it) }}</span>
        </span>

        <!-- 摘要预览：普通模式下 hover 以浮层出现（不影响行高）；
             演示模式（?preview=on）下由 .rows-pinned 容器改成行内第二行。
             浮层绝对定位是为了保住固定行高——列表的可比较性靠它维持。 -->
        <span v-if="cleanSummary(it)" class="row-preview" aria-hidden="true">{{ cleanSummary(it).slice(0, 160) }}</span>

        <!-- 动作：hover 才显形，不占常驻视觉 -->
        <span class="row-actions" @click.stop>
          <button
            v-if="it.kind === 'repo'"
            class="sm"
            :disabled="isInstalled(it)"
            @click="askInstall(it)"
          >{{ isInstalled(it) ? '已装' : '安装' }}</button>
          <button class="sm ghost" title="打开原文" @click="openLink(it.url)">↗</button>
          <button class="sm ghost" title="复制链接" @click="copy(it.url)">⧉</button>
          <button
            class="fav-btn"
            :class="{ on: fav.has(itemKey(it)) }"
            :title="fav.has(itemKey(it)) ? '取消收藏' : '加入收藏'"
            @click="toggleFav(it)"
          >★</button>
        </span>
      </div>
    </div>

    <div v-else class="grid">
      <article
        v-for="(it, idx) in items"
        :key="itemKey(it)"
        class="card"
        :class="{ 'is-read': isRead(it) }"
        tabindex="0"
        role="button"
        :aria-label="titleOf(it)"
        :style="{ '--mod-color': moduleColor(it.module), '--delay': Math.min(idx, 12) * 22 + 'ms' }"
        @click="openDetail(it)"
        @keydown.enter.prevent="openDetail(it)"
        @keydown.space.prevent="openDetail(it)"
      >
        <div class="card-top">
          <span class="mod-badge" :style="{ borderLeftColor: moduleColor(it.module) }">
            {{ moduleIcon(it.module) }} {{ moduleName(it.module) }}
          </span>
          <span class="badge" :class="it.kind === 'repo' ? 'ok' : ''">{{ it.kind === 'repo' ? '开源' : '文章' }}</span>
          <span v-if="it.isNewToday && !allNewToday" class="badge warn">新</span>
          <span v-if="isInstalled(it)" class="badge installed-badge" title="已安装到本地">✓ 已装</span>
          <span class="spacer-sm"></span>
          <button class="fav-btn" :class="{ on: fav.has(itemKey(it)) }" :title="fav.has(itemKey(it)) ? '取消收藏' : '加入收藏'" @click.stop="toggleFav(it)">★</button>
        </div>

        <h3 v-html="highlight(titleOf(it))"></h3>
        <p v-if="cleanSummary(it)" v-html="highlight(cleanSummary(it))"></p>

        <div class="meta">
          <template v-if="it.kind === 'repo'">
            <span class="stat">★ {{ fmtStars(it.stars) }}</span>
            <span v-if="it.language" class="lang-dot" :style="{ background: moduleColor(it.module) }"></span>
            <span v-if="it.language">{{ it.language }}</span>
            <span v-if="it.fullName" class="repo-name">{{ it.fullName }}</span>
          </template>
          <template v-else>
            <!-- 热度信号：这是用户判断「值不值得点开」的主要依据。
                 日报页每条都有分数，主屏却没有——同一个信息在两页不一致，
                 等于在主界面上把产品的核心能力藏起来了（评审指出）。 -->
            <span v-if="it.points" class="stat">{{ it.points }} 分</span>
            <span v-if="it.comments" class="stat stat-quiet">{{ it.comments }} 讨论</span>
            <span v-if="it.source">{{ it.source }}</span>
          </template>
          <span v-for="t in (it.tags || []).slice(0, 2)" :key="t" class="tag">{{ t }}</span>
          <!-- 契约 4.1 第 7 步：每条内容要能解释「为什么在这个领域」。
               用户自建领域尤其需要——否则他不知道为什么这条会出现在这里。 -->
          <span
            v-if="whyOf(it)"
            class="why-badge"
            :title="whyOf(it)"
          >为什么在这里：{{ whyOf(it) }}</span>
        </div>

        <div class="actions" @click.stop>
          <button
            v-if="it.kind === 'repo'"
            :class="isInstalled(it) ? 'sm installed-btn' : 'primary sm'"
            @click="askInstall(it)"
          >{{ isInstalled(it) ? '已安装' : '一键安装' }}</button>
          <!-- 「阅读原文」从 primary 降级为描边按钮。
               评审指出：一屏 9 个深青实心块是全页对比度最高的元素，
               动作按钮比它作用的内容（标题）更响，层次是颠倒的。
               而且点标题本来就能打开原文，这个按钮是**冗余的主操作**。
               降级后标题成为卡片里最重的元素，符合「先读再点」的扫读顺序。
               「一键安装」保留 primary —— 那是仓库卡片的真实主操作，没有替代路径。 -->
          <button v-else class="sm" @click="openLink(it.url)">阅读原文</button>
          <button class="sm ghost" @click="openDetail(it)">详情</button>
          <button class="sm ghost" @click="copy(it.url)">复制</button>
        </div>
      </article>
    </div>

    <div ref="sentinel" class="sentinel"></div>
    <div v-if="hasMore" class="load-more-wrap">
      <button class="load-more" @click="loadMore">
        加载更多（还有 {{ allItems.length - items.length }} 条）
      </button>
    </div>
    <div v-else-if="allItems.length > PAGE_SIZE" class="list-end">— 已经到底了 —</div>

    <!-- 详情抽屉 -->
    <div v-if="showWatchDialog" class="modal-mask" @click.self="showWatchDialog = false">
      <div class="modal" style="max-width:480px">
        <h3>关注词</h3>
        <p class="hint" style="margin:0 0 14px">雷达每天采集时，命中这些词的条目会在顶部提示。</p>
        <div class="row" style="gap:8px;margin-bottom:14px">
          <input v-model="newWatch" aria-label="要关注的关键词" placeholder="例如 mpv、Rust、MCP" @keydown.enter="addWatchWord" />
          <button class="primary" @click="addWatchWord">添加</button>
        </div>
        <div v-if="watches.length" class="watch-list">
          <span v-for="w in watches" :key="w" class="watch-tag">
            {{ w }}
            <button class="wt-del" @click="removeWatchWord(w)">×</button>
          </span>
        </div>
        <div v-else class="hint">还没有关注词</div>
        <div class="actions">
          <button @click="showWatchDialog = false">关闭</button>
        </div>
      </div>
    </div>

    <div v-if="detail" class="drawer-mask" @click.self="detail = null">
      <!-- 抽屉左侧加领域色带：和卡片、列表行同源。
           打开详情时能立刻知道「这条属于哪个领域」，不用回看上面的徽章。 -->
      <aside class="drawer" :style="{ '--mod-color': moduleColor(detail.module) }">
        <header class="drawer-head">
          <span class="mod-badge">
            {{ moduleIcon(detail.module) }} {{ moduleName(detail.module) }}
          </span>
          <span class="badge" :class="detail.kind === 'repo' ? 'ok' : ''">{{ detail.kind === 'repo' ? '开源项目' : '文章' }}</span>
          <span v-if="detail.isNewToday" class="badge warn">今日新增</span>
          <span class="spacer-sm"></span>
          <button class="fav-btn" :class="{ on: fav.has(itemKey(detail)) }" @click="toggleFav(detail)">★</button>
          <button class="sm ghost" @click="detail = null">✕</button>
        </header>

        <!-- 标题可直接点击打开原文：详情里最常做的动作就是「去看原文」，
             不该要求用户先滚到底部找按钮。 -->
        <h2 class="drawer-title">
          <a :href="detail.url" target="_blank" rel="noopener noreferrer" v-html="highlight(titleOf(detail))"></a>
        </h2>
        <p v-if="detail.titleZh && detail.title !== detail.titleZh" class="drawer-subtitle">{{ detail.title }}</p>

        <!-- 热度条：只在有数据时渲染。这条内容若没有星数/分数/讨论数，
             整条不出现——否则会留一条空白横线，比没有还难看。 -->
        <div v-if="hasStats(detail)" class="drawer-stats">
          <span v-if="detail.kind === 'repo' && detail.stars" class="dstat">
            <b>{{ fmtStars(detail.stars) }}</b><i>星</i>
          </span>
          <span v-if="detail.kind === 'repo' && detail.forks" class="dstat">
            <b>{{ fmtStars(detail.forks) }}</b><i>fork</i>
          </span>
          <span v-if="detail.points" class="dstat">
            <b>{{ detail.points }}</b><i>分</i>
          </span>
          <span v-if="detail.comments" class="dstat">
            <b>{{ detail.comments }}</b><i>讨论</i>
          </span>
          <span v-if="detail.source" class="dsrc">{{ detail.source }}</span>
        </div>

        <dl class="kv">
          <template v-if="detail.kind === 'repo'">
            <dt>仓库</dt><dd>{{ detail.fullName }}</dd>
            <dt>语言</dt><dd>{{ detail.language || '—' }}</dd>
            <dt v-if="detail.license">许可</dt><dd v-if="detail.license">{{ detail.license }}</dd>
            <dt v-if="detail.homepage">主页</dt>
            <dd v-if="detail.homepage"><a :href="detail.homepage" target="_blank" rel="noopener">{{ detail.homepage }}</a></dd>
          </template>
          <template v-else>
            <dt v-if="detail.publishedAt">时间</dt>
            <dd v-if="detail.publishedAt">{{ fmtTime(detail.publishedAt) }}</dd>
          </template>
          <dt>链接</dt>
          <dd><a :href="detail.url" target="_blank" rel="noopener">{{ detail.url }}</a></dd>
        </dl>

        <div v-if="cleanSummary(detail)" class="drawer-body">
          <h4>摘要</h4>
          <p>{{ cleanSummary(detail) }}</p>
        </div>

        <div v-if="(detail.tags || []).length" class="drawer-body">
          <h4>标签</h4>
          <div class="chips">
            <span v-for="t in detail.tags" :key="t" class="tag">{{ t }}</span>
          </div>
        </div>

        <div class="drawer-actions">
          <button v-if="detail.kind === 'repo'" class="primary" @click="askInstall(detail); detail = null">一键安装</button>
          <button v-else class="primary" @click="openLink(detail.url)">阅读原文</button>
          <button @click="copy(detail.url)">复制链接</button>
          <button class="ghost" @click="openLink(detail.url)">浏览器打开</button>
        </div>
        <div class="drawer-hint">按 Esc 关闭 · 按 f 收藏</div>
      </aside>
    </div>

    <!-- 安装弹窗 -->
    <div v-if="modal" class="modal-mask" @click.self="!installing && (modal = null)">
      <div class="modal">
        <h3>安装 {{ modal.title }}</h3>
        <div v-if="modal.alreadyInstalled" class="already-box">
          <div class="already-title">✓ 这个工具已经安装过了</div>
          <div class="already-path">{{ modal.installedInfo ? modal.installedInfo.dir : '' }}</div>
          <div class="already-hint">
            继续安装会覆盖同名目录。
            <a href="#installed" @click="modal = null">去「已安装」页面运行它</a>
          </div>
        </div>
        <div v-if="modal.error" class="badge err" style="display:block;padding:10px">{{ modal.error }}</div>
        <template v-else-if="modal.plan">
          <dl class="kv">
            <dt>仓库</dt><dd>{{ modal.fullName }}</dd>
            <dt>方式</dt><dd>{{ modal.plan.strategy === 'release' ? '下载 Release 二进制' : 'git clone 源码' }}</dd>
            <dt v-if="modal.plan.assetName">文件</dt>
            <dd v-if="modal.plan.assetName">{{ modal.plan.assetName }}</dd>
            <dt v-if="modal.plan.tag">版本</dt><dd v-if="modal.plan.tag">{{ modal.plan.tag }}</dd>
            <dt v-if="modal.plan.size">大小</dt><dd v-if="modal.plan.size">{{ fmtSize(modal.plan.size) }}</dd>
            <dt>说明</dt><dd>{{ modal.plan.note }}</dd>
            <template v-if="modal.plan.audit">
              <dt>安全</dt>
              <dd>
                <span class="audit-badge" :class="'a-' + modal.plan.audit.level">
                  {{ modal.plan.audit.level === 'low' ? '低风险' : (modal.plan.audit.level === 'medium' ? '需注意' : '高风险') }}
                  · {{ modal.plan.audit.score }} 分
                </span>
                <span class="audit-summary">{{ modal.plan.audit.summary }}</span>
              </dd>
            </template>
          </dl>

          <div v-if="modal.plan.audit && modal.plan.audit.checks.length" class="audit-box">
            <div v-for="(c, i) in modal.plan.audit.checks" :key="i" class="audit-row" :class="'s-' + c.status">
              <span class="audit-dot"></span>
              <span class="audit-name">{{ c.name }}</span>
              <span class="audit-detail">{{ c.detail }}</span>
            </div>
          </div>
        </template>
        <div v-else class="empty" style="padding:24px">正在解析安装方式…</div>

        <div v-if="installing" class="dl-box">
          <div class="dl-top">
            <div class="dl-pct">{{ progress }}<small>%</small></div>
            <div class="dl-nums">
              <div class="dl-line">
                <span>{{ fmtSize(netInfo.bytes) }}<template v-if="netInfo.totalBytes"> / {{ fmtSize(netInfo.totalBytes) }}</template></span>
              </div>
              <div class="dl-sub">
                <span v-if="netInfo.speed" class="dl-speed">{{ fmtSpeed(netInfo.speed) }}</span>
                <span v-if="netInfo.etaSec" class="dl-eta">剩余 {{ fmtEta(netInfo.etaSec) }}</span>
              </div>
            </div>
          </div>

          <div class="progress dl-bar"><i :style="{ transform: 'scaleX(' + (progress / 100) + ')' }"></i></div>

          <div class="dl-phase">{{ progressMsg }}</div>

          <div v-if="installLog.length" class="dl-log">
            <div v-for="(e, i) in installLog.slice(-6)" :key="i" :class="{ err: e.phase === 'error', ok: e.phase === 'done' }">{{ e.message }}</div>
          </div>

          <button class="sm ghost dl-cancel" @click="cancelInstall">取消下载</button>
        </div>

        <div class="actions">
          <button :disabled="installing" @click="modal = null">取消</button>
          <button class="primary" :disabled="installing || !modal.plan" @click="confirmInstall">
            {{ installing ? '安装中…' : (modal.alreadyInstalled ? '重新安装' : '确认安装') }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

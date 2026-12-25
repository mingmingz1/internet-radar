<script setup>
/**
 * 我的工作台：把「工作里那些琐碎但每天都要碰一下的事」收进同一个页面。
 *
 * 设计取向（延续 DESIGN-CONTRACT）：
 *   · 零 Key 可跑：所有能力纯本地，AI 不是必经路径；
 *   · 可独立开关：搭子、彩纸、倒计时、提示音都在「装饰与插件」里；
 *   · 数据全在 data/workbench.json，和收藏/已读一样可备份、可恢复；
 *   · 不打扰扫读：所有动效只在真实完成事件发生时短暂出现。
 */
import { ref, computed, watch, onMounted, onUnmounted, inject } from 'vue';
import { api } from '../api.js';
import AppIcon from './AppIcon.vue';
import { copyText } from '../utils/briefFormat.js';

const emit = defineEmits(['settings', 'todos', 'celebrate', 'go']);
const toast = inject('toast');

const SECTIONS = [
  { id: 'daily', label: '待办与日程' },
  { id: 'notes', label: '便签与工具' },
  { id: 'files', label: '我的文件' },
  { id: 'links', label: '常用网址' },
  { id: 'ai', label: 'AI 与自动化' },
  { id: 'decor', label: '偏好设置' }
];
const activeSection = ref('daily');
const SECTION_IDS = SECTIONS.map(function (s) { return s.id; });
function restoreSection() {
  try {
    const saved = localStorage.getItem('radar.wb.section');
    if (saved && SECTION_IDS.indexOf(saved) !== -1) activeSection.value = saved;
  } catch (e) { /* 隐私模式忽略 */ }
}
const fileStarOnly = ref(false);
const wb = ref(null);
const quotes = ref([]);
const serverToday = ref('');
const loading = ref(true);
const now = ref(new Date());
let clockTimer = null;
let saveTimer = null;

function uid(prefix) {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }

/** 改动后延迟落盘：连续输入不会把磁盘写爆；切后台/关页前立即补写一次 */
let saveDirty = false;
function doSaveNow() {
  if (!wb.value || !saveDirty) return;
  saveDirty = false;
  api.saveWorkbench(wb.value).then(function (r) {
    if (r && r.workbench && !saveDirty) wb.value = r.workbench;
  }).catch(function (e) { toast('保存失败：' + e.message, 'err'); });
}
function scheduleSave() {
  saveDirty = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(doSaveNow, 260);
}
function onVisibilitySave() {
  if (document.visibilityState === 'hidden') doSaveNow();
}

watch(activeSection, function (v) {
  try { localStorage.setItem('radar.wb.section', v); } catch (e) { /* 忽略 */ }
  if (v === 'files' && !fileView.value) loadFiles('');
  if (v === 'ai' && !mcpStatus.value) loadMcpStatus();
});

async function load() {
  loading.value = true;
  try {
    const r = await api.workbench();
    wb.value = r.workbench;
    quotes.value = r.quotes || [];
    serverToday.value = r.today || '';
    emit('settings', clone(wb.value.settings));
  } catch (e) {
    toast('工作台加载失败：' + e.message, 'err');
  } finally {
    loading.value = false;
  }
}

watch(function () { return wb.value ? wb.value.settings : null; }, function (s) {
  if (s) emit('settings', clone(s));
}, { deep: true });

watch(function () { return wb.value ? wb.value.todos : null; }, function (list) {
  if (!list) return;
  emit('todos', {
    left: list.filter(function (t) { return !t.done; }).length,
    total: list.length
  });
}, { deep: true });

/* ---------- 上下班倒计时 ---------- */

function toMinutes(hhmm) {
  const p = String(hhmm || '').split(':').map(Number);
  return p.length === 2 ? p[0] * 60 + p[1] : 0;
}
const todayStr = computed(function () {
  if (serverToday.value) return serverToday.value;
  const d = now.value;
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
});
const workday = computed(function () {
  const s = wb.value && wb.value.settings;
  return !!s && (s.workdays || []).indexOf(now.value.getDay()) !== -1;
});
const isOffWork = computed(function () {
  const s = wb.value && wb.value.settings;
  if (!s || !workday.value) return true;
  return nowMin.value >= toMinutes(s.workEnd);
});
const nowMin = computed(function () { return now.value.getHours() * 60 + now.value.getMinutes(); });
const minutesToLeave = computed(function () {
  const s = wb.value && wb.value.settings;
  if (!s || !workday.value) return -1;
  const start = toMinutes(s.workStart);
  const end = toMinutes(s.workEnd);
  if (nowMin.value < start) return -1;
  return Math.max(0, end - nowMin.value);
});
const isBeforeWork = computed(function () {
  const s = wb.value && wb.value.settings;
  return !!s && workday.value && nowMin.value < toMinutes(s.workStart);
});
const countdownText = computed(function () {
  const s = wb.value && wb.value.settings;
  if (!s) return '';
  if (!workday.value) return '今天休息，好好过';
  if (isBeforeWork.value) return '距离上班还有 ' + (toMinutes(s.workStart) - nowMin.value) + ' 分钟';
  if (isOffWork.value) return '已下班 · 把工作留在工位上';
  const m = minutesToLeave.value;
  return '距离下班还有 ' + Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
});
const workProgress = computed(function () {
  const s = wb.value && wb.value.settings;
  if (!s || !workday.value) return 0;
  const start = toMinutes(s.workStart);
  const end = toMinutes(s.workEnd);
  if (end <= start) return 0;
  return Math.max(0, Math.min(100, Math.round((nowMin.value - start) / (end - start) * 100)));
});
const greeting = computed(function () {
  const h = now.value.getHours();
  const name = (wb.value && wb.value.settings && wb.value.settings.greetingName) || '';
  const who = name ? '，' + name : '';
  if (h < 11) return '早上好' + who;
  if (h < 14) return '中午好' + who;
  if (h < 18) return '下午好' + who;
  return '晚上好' + who;
});

/* ---------- 待办（支持截止日期、逾期/临期提醒） ---------- */

const todoInput = ref('');
const todoPriority = ref('normal');
const todoDue = ref('');
const todoShowDone = ref(false);
const todoDueOnly = ref(false);
const openTodos = computed(function () {
  return (wb.value && wb.value.todos || []).filter(function (t) { return !t.done; });
});
const doneTodos = computed(function () {
  return (wb.value && wb.value.todos || []).filter(function (t) { return t.done; });
});
const dueTodos = computed(function () {
  const today = todayStr.value;
  return openTodos.value.filter(function (t) { return t.due && t.due <= today; });
});
const overdueCount = computed(function () {
  const today = todayStr.value;
  return openTodos.value.filter(function (t) { return t.due && t.due < today; }).length;
});
function fmtDueShort(ymd) {
  const p = String(ymd || '').split('-');
  return p.length === 3 ? Number(p[1]) + '/' + Number(p[2]) : ymd;
}
function dueInfo(t) {
  if (!t.due) return null;
  if (t.done) return { label: fmtDueShort(t.due), cls: 'muted' };
  if (t.due < todayStr.value) return { label: '逾期 · ' + fmtDueShort(t.due), cls: 'overdue' };
  if (t.due === todayStr.value) return { label: '今天到期', cls: 'today' };
  return { label: fmtDueShort(t.due) + ' 到期', cls: '' };
}
const visibleTodos = computed(function () {
  let list = todoShowDone.value ? (wb.value && wb.value.todos || []) : openTodos.value;
  if (todoDueOnly.value) list = list.filter(function (t) { return t.due && t.due <= todayStr.value; });
  const rank = { high: 0, normal: 1, low: 2 };
  return list.slice().sort(function (a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const ad = a.due || '9999-12-31';
    const bd = b.due || '9999-12-31';
    if (ad !== bd) return ad < bd ? -1 : 1;
    return (rank[a.priority] || 1) - (rank[b.priority] || 1);
  });
});
const QUICK_TODOS = ['整理本周会议纪要', '提交报销单', '回复客户邮件'];
function addTodo() {
  const text = todoInput.value.trim();
  if (!text || !wb.value) return;
  wb.value.todos.unshift({
    id: uid('todo'), text: text, done: false,
    priority: todoPriority.value, due: todoDue.value || '', createdAt: Date.now(), doneAt: 0
  });
  todoInput.value = '';
  todoDue.value = '';
  scheduleSave();
}
function quickAddTodo(text) {
  if (!wb.value) return;
  wb.value.todos.unshift({
    id: uid('todo'), text: text, done: false,
    priority: 'normal', due: '', createdAt: Date.now(), doneAt: 0
  });
  scheduleSave();
}
function setTodoDue(t, val) {
  t.due = val || '';
  scheduleSave();
}
function toggleTodo(t) {
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : 0;
  if (t.done) {
    wb.value.stats.todosDone = (wb.value.stats.todosDone || 0) + 1;
    if (openTodos.value.length === 0) toast('今天的待办都收尾了', 'ok');
  }
  scheduleSave();
}
function removeTodo(id) {
  wb.value.todos = wb.value.todos.filter(function (t) { return t.id !== id; });
  scheduleSave();
}
function clearDoneTodos() {
  wb.value.todos = wb.value.todos.filter(function (t) { return !t.done; });
  scheduleSave();
}
const todoDonePercent = computed(function () {
  const all = (wb.value && wb.value.todos) || [];
  return all.length ? Math.round(doneTodos.value.length / all.length * 100) : 0;
});
const editingTodoId = ref('');
const editingTodoText = ref('');
function startTodoEdit(t) {
  editingTodoId.value = t.id;
  editingTodoText.value = t.text;
}
function cancelTodoEdit() {
  editingTodoId.value = '';
  editingTodoText.value = '';
}
function saveTodoEdit() {
  const id = editingTodoId.value;
  const text = editingTodoText.value.trim();
  editingTodoId.value = '';
  editingTodoText.value = '';
  if (!id || !text || !wb.value) return;
  const t = wb.value.todos.find(function (x) { return x.id === id; });
  if (t && t.text !== text) { t.text = text; scheduleSave(); }
}

/* ---------- 速记便签 ---------- */

const noteInput = ref('');
const noteColor = ref('plain');
const noteQuery = ref('');
const sortedNotes = computed(function () {
  const q = noteQuery.value.trim().toLowerCase();
  return (wb.value && wb.value.notes || []).filter(function (n) {
    return !q || String(n.text || '').toLowerCase().indexOf(q) !== -1;
  }).sort(function (a, b) {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
});
function addNote() {
  const text = noteInput.value.trim();
  if (!text || !wb.value) return;
  wb.value.notes.unshift({
    id: uid('note'), text: text, color: noteColor.value,
    pinned: false, createdAt: Date.now(), updatedAt: Date.now()
  });
  noteInput.value = '';
  toast('记下了', 'ok');
  scheduleSave();
}
function togglePin(n) { n.pinned = !n.pinned; scheduleSave(); }
function removeNote(id) {
  wb.value.notes = wb.value.notes.filter(function (n) { return n.id !== id; });
  scheduleSave();
}
async function copyNote(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制到剪贴板', 'ok');
  } catch (e) { toast('复制失败，请手动选中复制', 'err'); }
}

/* ---------- 番茄钟 ---------- */

const pomoMode = ref('focus');
const pomoLeft = ref(25 * 60);
const pomoRunning = ref(false);
let pomoTimer = null;

function pomoDuration() {
  const s = wb.value && wb.value.settings;
  return (pomoMode.value === 'focus' ? (s ? s.pomodoro : 25) : (s ? s.breakMinutes : 5)) * 60;
}
function resetPomo() {
  pomoRunning.value = false;
  if (pomoTimer) clearInterval(pomoTimer);
  pomoTimer = null;
  pomoLeft.value = pomoDuration();
}
function switchPomo(mode) {
  pomoMode.value = mode;
  resetPomo();
}
function setPomoMinutes(m) {
  if (!wb.value) return;
  wb.value.settings.pomodoro = m;
  pomoMode.value = 'focus';
  resetPomo();
  scheduleSave();
}
function beep() {
  if (!wb.value || !wb.value.settings.sound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.15);
    osc.stop(ctx.currentTime + 0.42);
    setTimeout(function () { ctx.close().catch(function () {}); }, 700);
  } catch (e) { /* 静音环境不影响功能 */ }
}
function togglePomo() {
  if (pomoRunning.value) {
    pomoRunning.value = false;
    if (pomoTimer) clearInterval(pomoTimer);
    pomoTimer = null;
    return;
  }
  if (pomoLeft.value <= 0) pomoLeft.value = pomoDuration();
  pomoRunning.value = true;
  pomoTimer = setInterval(function () {
    pomoLeft.value--;
    if (pomoLeft.value > 0) return;
    clearInterval(pomoTimer);
    pomoTimer = null;
    pomoRunning.value = false;
    beep();
    if (pomoMode.value === 'focus') {
      const mins = wb.value.settings.pomodoro;
      wb.value.stats.pomodoros = (wb.value.stats.pomodoros || 0) + 1;
      wb.value.stats.focusMinutes = (wb.value.stats.focusMinutes || 0) + mins;
      wb.value.habits.focus[todayStr.value] = (wb.value.habits.focus[todayStr.value] || 0) + mins;
      toast('一段专注时间结束，休息 ' + wb.value.settings.breakMinutes + ' 分钟吧', 'ok');
      scheduleSave();
      switchPomo('break');
    } else {
      toast('休息结束，可以开始下一件事了', 'ok');
      switchPomo('focus');
    }
  }, 1000);
}
watch(function () { return wb.value && wb.value.settings && wb.value.settings.pomodoro; }, function () {
  if (!pomoRunning.value) resetPomo();
});
const pomoLabel = computed(function () {
  const m = String(Math.floor(pomoLeft.value / 60)).padStart(2, '0');
  const s = String(pomoLeft.value % 60).padStart(2, '0');
  return m + ':' + s;
});
const pomoPercent = computed(function () {
  const total = pomoDuration();
  return total ? Math.round((1 - pomoLeft.value / total) * 100) : 0;
});
const focusToday = computed(function () {
  return (wb.value && wb.value.habits.focus && wb.value.habits.focus[todayStr.value]) || 0;
});

const fileQuery = ref('');
const fileDrag = ref(false);
const visibleFileItems = computed(function () {
  const items = (fileView.value && fileView.value.items) || [];
  const q = fileQuery.value.trim().toLowerCase();
  return items.filter(function (it) {
    if (fileStarOnly.value && !it.starred) return false;
    return !q || String(it.name || '').toLowerCase().indexOf(q) !== -1;
  });
});
/* ---------- 常用网址 ---------- */

const scName = ref('');
const scUrl = ref('');
const scIcon = ref('🔗');
function addShortcut() {
  const name = scName.value.trim();
  let url = scUrl.value.trim();
  if (!name || !url || !wb.value) return;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  wb.value.shortcuts.push({ id: uid('sc'), name: name, url: url, icon: '' });
  scName.value = ''; scUrl.value = ''; scIcon.value = '';
  toast('已加入快捷入口', 'ok');
  scheduleSave();
}
function removeShortcut(id) {
  wb.value.shortcuts = wb.value.shortcuts.filter(function (s) { return s.id !== id; });
  scheduleSave();
}
function openShortcut(url) { window.open(url, '_blank', 'noopener,noreferrer'); }

/* ---------- 办公实用小工具箱（纯本地实时计算，不上传） ---------- */

const TOOL_KINDS = [
  { id: 'clean', label: '排版清洗' },
  { id: 'count', label: '字数统计' },
  { id: 'money', label: '金额大写' },
  { id: 'date', label: '日期推算' },
  { id: 'dedup', label: '名单整理' }
];
const toolKind = ref('clean');
const toolInput = ref('');

/* 1. 排版清洗：专治从 PDF / 网页 / 微信复制出来的一行一句硬换行 */
const cleanJoin = ref(true);
const cleanFullWidth = ref(false);
const cleanDedup = ref(false);
const cleanResult = computed(function () {
  let s = String(toolInput.value || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  if (cleanFullWidth.value) {
    s = s.replace(/[！-～]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
  }
  const lines = s.split('\n').map(function (l) { return l.replace(/^[\s　]+|[\s　]+$/g, ''); }).filter(Boolean);
  let out;
  if (cleanJoin.value) {
    // 合并断行：中文之间直接拼，英文单词/数字之间补空格
    let acc = '';
    for (const line of lines) {
      if (!acc) { acc = line; continue; }
      const needSpace = /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(line);
      acc += (needSpace ? ' ' : '') + line;
    }
    out = acc;
  } else {
    out = cleanDedup.value ? Array.from(new Set(lines)).join('\n') : lines.join('\n');
  }
  return out;
});

/* 2. 字数统计 */
const countStats = computed(function () {
  const s = String(toolInput.value || '');
  const noSpace = s.replace(/\s/g, '');
  const han = (s.match(/[一-龥]/g) || []).length;
  const words = (s.match(/[A-Za-z0-9]+/g) || []).length;
  const paras = s.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).length;
  const mins = s.trim() ? Math.max(1, Math.ceil((han + words) / 350)) : 0;
  return [
    { label: '字数（不含空格）', value: noSpace.length, unit: '' },
    { label: '其中汉字', value: han, unit: '' },
    { label: '英文单词 / 数字', value: words, unit: '' },
    { label: '段落数', value: paras, unit: '' },
    { label: '总字符（含空格）', value: s.length, unit: '' },
    { label: '预计阅读', value: mins, unit: '分钟' }
  ];
});

/* 3. 人民币金额大写 */
const moneyInput = ref('');
const moneyResult = computed(function () {
  const raw = moneyInput.value.trim();
  if (!raw) return { upper: '', normal: '', error: '' };
  const s = raw.replace(/[￥¥,，\s]/g, '').replace(/(元|圆)(整)?$|整$/, '');
  const nRaw = Number(s);
  if (!Number.isFinite(nRaw) || s === '' || s === '-' || !/^-?\d+(\.\d+)?$/.test(s)) {
    return { upper: '', normal: '', error: '请输入有效的数字金额，最多两位小数（分）' };
  }
  const negative = nRaw < 0;
  const rounded = Math.abs(nRaw).toFixed(2);
  if (Number(rounded) > 999999999999.99) return { upper: '', normal: '', error: '金额超出可转换范围（最大 9999 亿元）' };
  const parts = rounded.split('.');
  const intPart = parts[0];
  const jiao = Number(parts[1][0]);
  const fen = Number(parts[1][1]);
  const digits = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const units = ['', '拾', '佰', '仟'];
  const bigUnits = ['', '万', '亿'];
  function groupToCn(g) {
    let res = '';
    let zero = false;
    for (let i = 0; i < g.length; i++) {
      const d = Number(g[i]);
      const pos = g.length - 1 - i;
      if (d === 0) { if (res) zero = true; }
      else {
        if (zero) { res += '零'; zero = false; }
        res += digits[d] + units[pos];
      }
    }
    return res;
  }
  let rest = intPart.replace(/^0+/, '') || '0';
  const origInt = rest;
  let upper = '';
  if (rest !== '0') {
    const groups = [];
    while (rest.length > 0) { groups.unshift(rest.slice(-4)); rest = rest.slice(0, -4); }
    for (let gi = 0; gi < groups.length; gi++) {
      const numG = Number(groups[gi]);
      const g = groupToCn(groups[gi].replace(/^0+/, '') || '0');
      const bigIdx = groups.length - 1 - gi;
      if (!g) continue;
      if (upper && numG > 0 && numG < 1000 && !upper.endsWith('零')) upper += '零';
      upper += g + bigUnits[bigIdx];
    }
    upper += '元';
  }
  if (jiao === 0 && fen === 0) {
    upper = (upper || '零元') + '整';
  } else {
    if (jiao > 0) upper += digits[jiao] + '角';
    else if (fen > 0 && origInt !== '0') upper += '零';
    if (fen > 0) upper += digits[fen] + '分';
    if (fen === 0 && jiao > 0 && origInt === '0') upper += '整';
  }
  if (negative) upper = '负' + upper;
  const normal = (negative ? '-' : '') + '¥' + Number(intPart).toLocaleString('en-US') + '.' + parts[1];
  return { upper: upper, normal: normal, error: '' };
});

/* 4. 日期 / 工作日推算 */
const dateMode = ref('diff');   // diff | add
const dateStart = ref('');
const dateEnd = ref('');
const dateOffset = ref(7);
const dateWorkdaysOnly = ref(true);
const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function parseYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const p = s.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  return isNaN(d.getTime()) ? null : d;
}
function toYmd(d) {
  const p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
const effectiveDateStart = computed(function () { return dateStart.value || todayStr.value; });
const dateResult = computed(function () {
  const start = parseYmd(effectiveDateStart.value);
  if (!start) return { text: '请选择有效的开始日期', sub: '' };
  const nowDay = new Date(now.value.getFullYear(), now.value.getMonth(), now.value.getDate());
  if (dateMode.value === 'diff') {
    const end = parseYmd(dateEnd.value) || nowDay;
    const diffDays = Math.round((end - start) / 86400000);
    let wd = 0;
    const step = end >= start ? 1 : -1;
    for (let t = start.getTime(); step > 0 ? t < end.getTime() : t > end.getTime(); t += step * 86400000) {
      const day = new Date(t).getDay();
      if (day !== 0 && day !== 6) wd += step;
    }
    return {
      text: (diffDays < 0 ? '相差 ' : '相隔 ') + Math.abs(diffDays) + ' 天（含首尾共 ' + (Math.abs(diffDays) + 1) + ' 天）',
      sub: '其中工作日约 ' + Math.abs(wd) + ' 天 · 结束日期是' + weekdayNames[end.getDay()] + (dateEnd.value ? '' : '（未选结束日期时默认按今天算）')
    };
  }
  const n = Number(dateOffset.value) || 0;
  const d = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  if (dateWorkdaysOnly.value) {
    let added = 0;
    const sign = n >= 0 ? 1 : -1;
    while (added < Math.abs(n)) {
      d.setDate(d.getDate() + sign);
      if (d.getDay() !== 0 && d.getDay() !== 6) added++;
    }
  } else {
    d.setDate(d.getDate() + n);
  }
  const left = Math.round((d - nowDay) / 86400000);
  return {
    text: toYmd(d) + ' · ' + weekdayNames[d.getDay()],
    sub: left === 0 ? '就是今天' : (left > 0 ? '距离今天还有 ' + left + ' 天' : '已过去 ' + Math.abs(left) + ' 天')
  };
});

/* 5. 名单去重 / 排序 / 加序号 */
const dedupMode = ref('none');   // none | asc | len
const dedupNumber = ref(true);
const dedupResult = computed(function () {
  const raw = String(toolInput.value || '');
  const parts = raw.split(/[\r\n,，、;；\t]+/).map(function (x) { return x.trim(); }).filter(Boolean);
  const uniq = Array.from(new Set(parts));
  if (dedupMode.value === 'asc') uniq.sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
  if (dedupMode.value === 'len') uniq.sort(function (a, b) { return a.length - b.length || a.localeCompare(b, 'zh-CN'); });
  return {
    text: uniq.map(function (x, i) { return (dedupNumber.value ? (i + 1) + '. ' : '') + x; }).join('\n'),
    total: parts.length,
    count: uniq.length
  };
});

async function copyToolText(text, label) {
  if (!text) { toast('还没有可复制的内容', 'info'); return; }
  const ok = await copyText(text);
  toast(ok ? (label || '结果') + '已复制' : '复制失败，请手动选中复制', ok ? 'ok' : 'err');
}
function fillCleanSample() {
  toolInput.value = '  根据三季度经营分析会议要求，　\n各业务部门需在本周五前完成渠道费用\n核对工作，并将结果汇总至财务部。  \n\n\n  逾期未提交的部门将顺延至下一批处理。 ';
}
function fillDedupSample() {
  toolInput.value = '张伟，李娜、王芳\n张伟, 刘强；陈静\n李娜\n赵磊';
}

/* ---------- 偏好设置 ---------- */

const THEMES = [
  { id: 'forest', label: '青绿（默认）', color: '#176B75' },
  { id: 'vermilion', label: '信号朱红', color: '#D9482B' },
  { id: 'ink', label: '纯墨黑', color: '#232320' },
  { id: 'cobalt', label: '钴蓝', color: '#2B4FD8' },
  { id: 'forest', label: '深林绿', color: '#1E6B4F' }
];

/* ---------- 备份与恢复 ---------- */

const fileInput = ref(null);
async function doExport() {
  try {
    const data = await api.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'radar-hub-backup-' + todayStr.value + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('备份已下载（不含 API Key）', 'ok');
  } catch (e) { toast('导出失败：' + e.message, 'err'); }
}
function pickRestore() { if (fileInput.value) fileInput.value.click(); }
async function onRestoreFile(e) {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const text = await f.text();
    const payload = JSON.parse(text);
    const r = await api.restoreBackup(payload);
    toast('已恢复 ' + r.restored.length + ' 项数据（原文件已留 .bak 备份）', 'ok');
    await load();
  } catch (err) { toast('恢复失败：' + err.message, 'err'); }
  e.target.value = '';
}
async function doReset() {
  if (!window.confirm('确定清空待办、便签、快捷入口和番茄记录吗？偏好设置会保留。建议先点右上角备份。')) return;
  try {
    const r = await api.resetWorkbench();
    wb.value = r.workbench;
    toast('工作台已重置', 'ok');
  } catch (e) { toast('清空失败：' + e.message, 'err'); }
}

/* ---------- 我的文件（本地资料管理） ---------- */

const fileView = ref(null);
const fileDir = ref('');
const fileBusy = ref(false);
const fileModal = ref(null);
const uploadInput = ref(null);
const TEXT_EXTS = ['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.ts', '.vue', '.css', '.html', '.csv', '.yml', '.yaml', '.xml', '.log', '.py', '.go', '.rs', '.java', '.sh', '.ps1', '.sql'];

async function loadFiles(dir) {
  fileDir.value = dir || '';
  try { fileView.value = await api.workfiles(fileDir.value); }
  catch (e) { toast('读取文件失败：' + e.message, 'err'); }
}
async function fileOp(body, okMsg) {
  fileBusy.value = true;
  try {
    const r = await api.workfileAction(body);
    if (okMsg) toast(okMsg, 'ok');
    await loadFiles(fileDir.value);
    return r;
  } catch (e) { toast('操作失败：' + e.message, 'err'); return null; }
  finally { fileBusy.value = false; }
}
function enterItem(it) {
  if (it.isDir) { loadFiles(it.path); return; }
  if (TEXT_EXTS.indexOf(it.ext) !== -1) {
    api.workfileContent(it.path).then(function (r) {
      fileModal.value = { mode: 'edit', path: r.path, name: r.name, content: r.content, note: it.note, starred: it.starred };
    }).catch(function (e) { toast(e.message, 'err'); });
  } else {
    api.workfileOpen(it.path).then(function () { toast('已用系统默认程序打开', 'ok'); })
      .catch(function (e) { toast(e.message, 'err'); });
  }
}
function openFileNote(it) {
  fileModal.value = { mode: 'note', path: it.path, name: it.name, note: it.note || '', starred: !!it.starred, content: '' };
}
async function createFolder() {
  const name = window.prompt('新文件夹名称：', '新建文件夹');
  if (!name) return;
  await fileOp({ action: 'mkdir', dir: fileDir.value, name: name }, '已新建文件夹');
}
async function createTextFile() {
  const name = window.prompt('新文本文件名称（如 会议记录.md）：', '随手记.md');
  if (!name) return;
  const r = await fileOp({ action: 'write', dir: fileDir.value, name: name, content: '' });
  if (r) fileModal.value = { mode: 'edit', path: r.path, name: r.name, content: '', note: '', starred: false };
}
function pickUpload() { if (uploadInput.value) uploadInput.value.click(); }
function readAsBase64(file) {
  return new Promise(function (resolve, reject) {
    const fr = new FileReader();
    fr.onload = function () { resolve(String(fr.result || '').split(',')[1] || ''); };
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}
async function uploadFiles(list) {
  const files = Array.from(list || []).slice(0, 6);
  if (!files.length) return;
  let done = 0;
  for (const f of files) {
    if (f.size > 5 * 1024 * 1024) { toast(f.name + ' 超过 5MB，已跳过', 'err'); continue; }
    const b64 = await readAsBase64(f).catch(function () { return ''; });
    if (!b64) continue;
    const r = await fileOp({ action: 'upload', dir: fileDir.value, name: f.name, base64: b64 });
    if (r) done++;
  }
  if (done) toast('已上传 ' + done + ' 个文件', 'ok');
}
async function onUpload(e) {
  await uploadFiles(e.target.files);
  e.target.value = '';
}
async function onFileDrop(e) {
  fileDrag.value = false;
  await uploadFiles(e.dataTransfer && e.dataTransfer.files);
}
async function renameFile(it) {
  const name = window.prompt('重命名为：', it.name);
  if (!name || name === it.name) return;
  await fileOp({ action: 'rename', path: it.path, name: name }, '已重命名');
}
async function deleteFile(it) {
  if (!window.confirm('把「' + it.name + '」移入资料目录的回收站？可手动找回。')) return;
  await fileOp({ action: 'delete', path: it.path }, '已移入 .radar-trash');
}
async function toggleStar(it) {
  await fileOp({ action: 'star', path: it.path, starred: !it.starred });
}
async function saveFileModal() {
  const m = fileModal.value;
  if (!m) return;
  if (m.mode === 'edit') {
    await fileOp({ action: 'write', path: m.path, content: m.content }, '文件已保存');
  } else {
    await fileOp({ action: 'note', path: m.path, note: m.note });
  }
  fileModal.value = null;
}
async function pickFilesRoot() {
  try {
    const r = await api.pickDir((fileView.value && fileView.value.root) || '');
    if (r && r.available === false) { toast(r.reason || '当前系统不支持原生选目录', 'err'); return; }
    if (!r || !r.path) return;
    wb.value.settings.filesRoot = r.path;
    await api.saveWorkbench(wb.value);
    toast('资料根目录已切换', 'ok');
    await loadFiles('');
  } catch (e) { toast('切换目录失败：' + e.message, 'err'); }
}

/* ---------- AI 双轨 · 一句话全自动（口令与工具数均由后端实时生成） ---------- */

const mcpStatus = ref(null);
const routineView = ref(null);
const setupBusy = ref(false);
const routineBusy = ref(false);
const PROMPT_LABELS = {
  setupMcp: '一句话配好 MCP',
  enableDaily: '一句话开启每日自动巡检',
  runNow: '一句话立刻跑今天',
  oneShot: '一句话全自动（配置 + 定时）'
};
const NOTE_COLORS = [
  { id: 'plain', label: '纸白', bg: '#FFFFFF' },
  { id: 'amber', label: '暖黄', bg: '#F5E6B8' },
  { id: 'mint', label: '薄荷', bg: '#D4EADF' },
  { id: 'sky', label: '浅蓝', bg: '#D8E6F5' },
  { id: 'rose', label: '淡粉', bg: '#F3DCE1' }
];
const PROMPT_SHORT_LABELS = {
  setupMcp: '配好 MCP',
  enableDaily: '开启每日巡检',
  runNow: '立刻跑今天',
  oneShot: '全自动一步到位'
};
const activePromptKey = ref('setupMcp');

async function loadMcpStatus() {
  try { mcpStatus.value = await api.mcpStatus(); } catch (e) { /* 忽略 */ }
}
async function copyPrompt(key) {
  const text = mcpStatus.value && mcpStatus.value.prompts ? mcpStatus.value.prompts[key] : '';
  if (!text) { toast('状态还在加载，稍等一下', 'err'); return; }
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制「' + (PROMPT_LABELS[key] || key) + '」，粘贴给 Agent 即可', 'ok');
  } catch (e) { toast('复制失败，请手动选中文本', 'err'); }
}
async function doSetupMcp() {
  setupBusy.value = true;
  try {
    const r = await api.setupMcp();
    await loadMcpStatus();
    const n = (r.clients || []).filter(function (c) { return c.status === 'already' || c.status === 'written'; }).length;
    toast(r.ok ? ('MCP 已就位：' + n + ' 个客户端，实时 ' + r.probe.tools + ' 个工具') : '自检未通过，请检查日志', r.ok ? 'ok' : 'err');
  } catch (e) { toast('配置失败：' + e.message, 'err'); }
  finally { setupBusy.value = false; }
}
async function doOneShot() {
  setupBusy.value = true;
  try {
    const r = await api.oneShotSetup();
    await loadMcpStatus();
    toast('MCP 已配好，今日巡检已在后台启动；再复制「一句话开启每日自动巡检」给 Agent 建定时任务', 'ok');
  } catch (e) { toast('一键配置失败：' + e.message, 'err'); }
  finally { setupBusy.value = false; }
}
async function doRunRoutine() {
  routineBusy.value = true;
  try {
    const r = await api.runRoutine(true);
    toast(r.started ? '今日晨间巡检已在后台启动，稍后可查看简报' : '启动失败', r.started ? 'ok' : 'err');
  } catch (e) { toast('触发失败：' + e.message, 'err'); }
  finally { routineBusy.value = false; }
}
async function showBrief() {
  try {
    routineView.value = await api.routineStatus();
    if (!routineView.value || !routineView.value.brief) toast('简报还在生成中，稍等十几秒再点', 'err');
  } catch (e) { toast('读取简报失败：' + e.message, 'err'); }
}

onMounted(function () {
  restoreSection();
  load();
  if (activeSection.value === 'files') loadFiles('');
  if (activeSection.value === 'ai') loadMcpStatus();
  clockTimer = setInterval(function () { now.value = new Date(); }, 15000);
  document.addEventListener('visibilitychange', onVisibilitySave);
  window.addEventListener('beforeunload', doSaveNow);
});
onUnmounted(function () {
  if (clockTimer) clearInterval(clockTimer);
  if (saveTimer) clearTimeout(saveTimer);
  if (pomoTimer) clearInterval(pomoTimer);
  doSaveNow();
  document.removeEventListener('visibilitychange', onVisibilitySave);
  window.removeEventListener('beforeunload', doSaveNow);
});
</script>

<template>
  <!-- 单根容器：App.vue 用 v-show 切页，多根 Fragment 会导致切走页面后工作台仍留在 DOM 可见 -->
  <div>
  <section v-if="wb" class="wb-shell">
    <div class="page-head wb-page-head">
      <div class="page-head-main">
        <h2>我的工作台</h2>
        <p class="page-head-sub">{{ greeting }}。待办日程、汇报素材、便签和日常办公工具都收在这里。</p>
      </div>
      <div class="wb-head-actions">
        <button class="sm" @click="emit('go', 'radar')">去扫今日雷达 →</button>
        <button class="sm" @click="doExport" title="导出全部本地数据（不含 API Key）">备份</button>
        <button class="sm" @click="pickRestore" title="从备份文件恢复">恢复</button>
        <input ref="fileInput" type="file" accept="application/json,.json" style="display:none" @change="onRestoreFile" />
      </div>
    </div>

    <!-- 工作台分区导航：横向细线标签切换，避免与左侧主导航形成双左栏 -->
    <div class="wb-layout">
      <nav class="wb-section-nav" aria-label="工作台分区">
        <button v-for="s in SECTIONS" :key="s.id"
          :class="{ on: activeSection === s.id }" @click="activeSection = s.id">
          {{ s.label }}
        </button>
      </nav>
      <div class="wb-section-body">
    <div v-if="activeSection === 'daily'" class="wb-overview">
      <div class="wb-ov-cell wb-ov-main">
        <div class="wb-ov-label">
          <i class="wb-ov-dot" :class="{ off: isOffWork }"></i>
          {{ workday ? (isBeforeWork ? '上班前' : (isOffWork ? '已下班' : '今天还在岗')) : '休息日' }}
        </div>
        <div class="wb-ov-state">{{ countdownText }}</div>
        <div class="wb-ov-sub">工作时段 {{ wb.settings.workStart }} – {{ wb.settings.workEnd }}</div>
      </div>
      <div class="wb-ov-cell">
        <div class="wb-ov-label">待办未完成</div>
        <div class="wb-ov-num">{{ openTodos.length }}<small>件</small></div>
        <div class="wb-ov-sub">已收尾 {{ doneTodos.length }} 件</div>
      </div>
      <div class="wb-ov-cell wb-ov-click" role="button" tabindex="0" @click="todoDueOnly = !todoDueOnly" @keydown.enter="todoDueOnly = !todoDueOnly">
        <div class="wb-ov-label">今日到期与逾期</div>
        <div class="wb-ov-num" :class="{ 'num-err': overdueCount > 0 }">{{ dueTodos.length }}<small>件</small></div>
        <div class="wb-ov-sub">{{ overdueCount ? ('其中逾期 ' + overdueCount + ' 件 · ') : '' }}{{ todoDueOnly ? '点击显示全部' : '点击只看临期' }}</div>
      </div>
      <div class="wb-ov-cell">
        <div class="wb-ov-label">今日速览</div>
        <div class="wb-ov-sub">未读与关注命中可到「今日雷达」查看</div>
      </div>
    </div>
    <div class="wb-grid">
      <!-- 待办清单 -->
      <div v-if="activeSection === 'daily'" class="panel wb-card wb-todo">
        <div class="wb-card-head">
          <h3>待办清单</h3>
          <div class="wb-file-actions">
            <button class="wb-link" :class="{ on: todoDueOnly }" @click="todoDueOnly = !todoDueOnly">{{ todoDueOnly ? '显示全部' : ('只看临期' + (dueTodos.length ? ' (' + dueTodos.length + ')' : '')) }}</button>
          </div>
        </div>
        <div class="wb-input-row wb-todo-add-row">
          <input v-model="todoInput" placeholder="写一件要做的事，回车添加…" aria-label="新待办" @keydown.enter="addTodo" />
          <select v-model="todoPriority" aria-label="优先级" class="wb-prio">
            <option value="high">重要</option>
            <option value="normal">普通</option>
            <option value="low">随手</option>
          </select>
          <input v-model="todoDue" type="date" class="wb-add-due" title="截止日期（可不选）" aria-label="截止日期" />
          <button class="primary sm" @click="addTodo">添加</button>
        </div>
        <div v-if="visibleTodos.length" class="wb-todo-list">
          <div v-for="t in visibleTodos" :key="t.id" class="wb-todo-item"
            :class="{ done: t.done }">
            <button class="wb-check" :class="{ on: t.done }" :aria-label="t.done ? '标为未完成' : '标为完成'" @click="toggleTodo(t)">
              <span v-if="t.done">✓</span>
            </button>
            <input v-if="editingTodoId === t.id" v-model="editingTodoText" class="wb-todo-edit"
              aria-label="编辑待办" @keydown.enter="saveTodoEdit" @keydown.esc="cancelTodoEdit" @blur="saveTodoEdit" />
            <span v-else class="wb-todo-text" title="双击修改内容" @dblclick="startTodoEdit(t)">{{ t.text }}</span>
            <span v-if="t.priority === 'high'" class="wb-prio-tag">重要</span>
            <input type="date" class="wb-todo-due"
              :class="t.due && !t.done ? (t.due < todayStr ? 'overdue' : (t.due === todayStr ? 'today' : 'set')) : ''"
              :value="t.due" title="点击设置或修改截止日期（红框为已逾期，黄框为今天到期）"
              :aria-label="'截止日期：' + t.text" @change="setTodoDue(t, $event.target.value)" />
            <button class="wb-mini wb-todo-del" title="删除" aria-label="删除待办" @click="removeTodo(t.id)">×</button>
          </div>
        </div>
        <div v-else class="wb-empty">{{ todoDueOnly ? '没有今天到期或逾期的待办，很从容。' : '清单是空的，先记一件今天要收尾的事吧。' }}</div>
        <div v-if="!wb.todos.length" class="wb-todo-quick">
          <span>常用</span>
          <button v-for="s in QUICK_TODOS" :key="s" @click="quickAddTodo(s)">{{ s }}</button>
        </div>
        <div class="wb-card-foot">
          <label class="wb-inline-check"><input v-model="todoShowDone" type="checkbox" /> 显示已完成（{{ doneTodos.length }}）</label>
          <button v-if="doneTodos.length" class="wb-link" @click="clearDoneTodos">清除已完成</button>
        </div>
      </div>

      <!-- 番茄钟 + 近期截止提醒 -->
      <div v-if="activeSection === 'daily'" class="panel wb-card">
        <div class="wb-card-head">
          <h3>专注计时</h3>
          <div class="wb-seg">
            <button :class="{ on: pomoMode === 'focus' }" @click="switchPomo('focus')">专注</button>
            <button :class="{ on: pomoMode === 'break' }" @click="switchPomo('break')">休息</button>
          </div>
        </div>
        <div class="wb-pomo" :class="{ running: pomoRunning }">{{ pomoLabel }}</div>
        <div class="wb-pomo-presets">
          <button v-for="m in [15, 25, 45]" :key="m"
            :class="{ on: pomoMode === 'focus' && wb.settings.pomodoro === m }"
            @click="setPomoMinutes(m)">{{ m }} 分钟</button>
        </div>
        <div class="wb-progress"><span :style="{ width: pomoPercent + '%' }"></span></div>
        <div class="wb-pomo-actions">
          <button class="primary sm" @click="togglePomo">{{ pomoRunning ? '暂停' : (pomoLeft < pomoDuration() ? '继续' : '开始') }}</button>
          <button class="sm" @click="resetPomo">重置</button>
          <span class="wb-card-hint">今日专注 {{ focusToday }} 分钟</span>
        </div>
        <div class="wb-divider"></div>
        <div class="wb-card-head">
          <h3>截止日期提醒</h3>
          <span class="wb-card-hint">{{ openTodos.filter(t => t.due).length }} 件已排期</span>
        </div>
        <ul v-if="openTodos.filter(t => t.due).length" class="wb-due-list">
          <li v-for="t in openTodos.filter(t => t.due).slice().sort((a, b) => a.due < b.due ? -1 : 1).slice(0, 4)" :key="t.id">
            <span class="wb-due-text" :title="t.text">{{ t.text }}</span>
            <span class="wb-due-tag" :class="dueInfo(t) && dueInfo(t).cls">{{ dueInfo(t) ? dueInfo(t).label : '' }}</span>
          </li>
        </ul>
        <p v-else class="wb-due-empty">给左侧待办选一个截止日期后，这里会按到期先后自动排好；逾期和今天到期的会单独标出来。</p>
      </div>

      <!-- 速记便签 -->
      <div v-if="activeSection === 'notes'" class="panel wb-card">
        <div class="wb-card-head">
          <h3>速记便签</h3>
          <span class="wb-card-hint">{{ noteQuery ? sortedNotes.length + ' / ' : '' }}{{ wb.notes.length }} 条</span>
        </div>
        <div v-if="wb.notes.length > 2" class="wb-filter-row">
          <input v-model="noteQuery" type="search" placeholder="搜便签关键词…" aria-label="搜索便签" />
          <button v-if="noteQuery" class="wb-link" @click="noteQuery = ''">清空</button>
        </div>
        <textarea v-model="noteInput" rows="3" class="wb-note-input" placeholder="临时想到的、待会要发的、会议纪要…" aria-label="新便签"></textarea>
        <div class="wb-input-row wb-note-add-row">
          <div class="wb-swatches" role="radiogroup" aria-label="便签颜色">
            <button v-for="c in NOTE_COLORS" :key="c.id" type="button" class="wb-swatch"
              :class="{ on: noteColor === c.id }" :style="{ background: c.bg }"
              :title="c.label" :aria-label="c.label" @click="noteColor = c.id"></button>
          </div>
          <span class="wb-note-color-name">{{ (NOTE_COLORS.find(c => c.id === noteColor) || NOTE_COLORS[0]).label }}</span>
          <button class="primary sm wb-note-submit" @click="addNote">记下来</button>
        </div>
        <div class="wb-notes">
          <div v-for="n in sortedNotes" :key="n.id" class="wb-note" :class="'c-' + n.color">
            <div class="wb-note-text">{{ n.text }}</div>
            <div class="wb-note-foot">
              <button class="wb-mini wb-text-mini" :class="{ on: n.pinned }" :title="n.pinned ? '取消置顶' : '置顶'" @click="togglePin(n)">{{ n.pinned ? '已置顶' : '置顶' }}</button>
              <button class="wb-mini wb-text-mini" title="复制" @click="copyNote(n.text)">复制</button>
              <button class="wb-mini wb-text-mini" title="删除" @click="removeNote(n.id)">删除</button>
            </div>
          </div>
          <div v-if="!sortedNotes.length" class="wb-empty">{{ noteQuery ? '没有匹配的便签' : '随手记点什么，免得开完会就忘了。' }}</div>
        </div>
      </div>

      <!-- 办公实用工具箱（替代程序员向的 JSON / Base64 工具） -->
      <div v-if="activeSection === 'notes'" class="panel wb-card wb-otools">
        <div class="wb-card-head">
          <h3>办公小工具</h3>
          <span class="wb-card-hint">本地实时计算 · 不上传</span>
        </div>
        <div class="wb-tools-tabs">
          <button v-for="k in TOOL_KINDS" :key="k.id" :class="{ on: toolKind === k.id }" @click="toolKind = k.id">{{ k.label }}</button>
        </div>

        <!-- 排版清洗 -->
        <div v-if="toolKind === 'clean'" class="wb-tool-pane">
          <div class="wb-tool-opts">
            <label><input v-model="cleanJoin" type="checkbox" /> 合并硬换行</label>
            <label><input v-model="cleanFullWidth" type="checkbox" /> 全角转半角</label>
            <label v-if="!cleanJoin"><input v-model="cleanDedup" type="checkbox" /> 去重复行</label>
            <button class="wb-link" @click="fillCleanSample">填入示例</button>
            <button class="wb-link" @click="toolInput = ''">清空</button>
          </div>
          <div class="wb-tool-cols">
            <textarea v-model="toolInput" rows="7" class="wb-note-input" placeholder="粘贴从 PDF / 网页 / 微信复制来的文字（常常一句一行、段首带空格）…" aria-label="待清洗原文"></textarea>
            <textarea :value="cleanResult" rows="7" class="wb-note-input wb-output" readonly placeholder="清洗后的段落会实时显示在这里" aria-label="清洗结果"></textarea>
          </div>
          <div class="wb-card-foot">
            <span class="wb-card-hint">适合整理 PDF 复制稿、通知红头文件草稿</span>
            <button class="primary sm" @click="copyToolText(cleanResult, '清洗结果')">复制结果</button>
          </div>
        </div>

        <!-- 字数统计 -->
        <div v-else-if="toolKind === 'count'" class="wb-tool-pane">
          <div class="wb-count-grid">
            <div v-for="c in countStats" :key="c.label" class="wb-count-cell">
              <div class="wb-count-num">{{ c.value }}<small v-if="c.unit">{{ c.unit }}</small></div>
              <div class="wb-count-label">{{ c.label }}</div>
            </div>
          </div>
          <textarea v-model="toolInput" rows="6" class="wb-note-input" placeholder="把汇报、通知或材料粘贴进来，上面实时显示字数…" aria-label="统计文本"></textarea>
          <div class="wb-card-foot">
            <button class="wb-link" @click="toolInput = ''">清空</button>
            <button class="sm" @click="copyToolText(toolInput, '原文')">复制原文</button>
          </div>
        </div>

        <!-- 人民币金额大写 -->
        <div v-else-if="toolKind === 'money'" class="wb-tool-pane">
          <input v-model="moneyInput" class="wb-money-input" placeholder="输入或粘贴金额，例如 1280.5 或 ¥12,800.00" aria-label="输入金额" />
          <div class="wb-money-quick">
            <span>试试</span>
            <button v-for="m in ['1280.56', '10000', '100200.30']" :key="m" @click="moneyInput = m">{{ m }}</button>
          </div>
          <div class="wb-rmb-box">
            <template v-if="moneyResult.upper">
              <div class="wb-rmb-label">大写金额</div>
              <div class="wb-rmb-upper">{{ moneyResult.upper }}</div>
              <div class="wb-rmb-normal">小写：{{ moneyResult.normal }}</div>
            </template>
            <div v-else class="wb-rmb-placeholder">{{ moneyResult.error || '输入金额后自动换算为财务标准大写，可直接填进报销单 / 合同' }}</div>
          </div>
          <div class="wb-card-foot">
            <span class="wb-card-hint" v-if="moneyResult.error && moneyResult.upper" style="color:var(--err)">{{ moneyResult.error }}</span>
            <span class="wb-card-hint" v-else>支持角、分、「整」自动处理</span>
            <button class="primary sm" :disabled="!moneyResult.upper" @click="copyToolText(moneyResult.upper, '大写金额')">复制大写</button>
          </div>
        </div>

        <!-- 日期推算 -->
        <div v-else-if="toolKind === 'date'" class="wb-tool-pane">
          <div class="wb-seg wb-date-seg">
            <button :class="{ on: dateMode === 'diff' }" @click="dateMode = 'diff'">算相隔几天</button>
            <button :class="{ on: dateMode === 'add' }" @click="dateMode = 'add'">推算截止日期</button>
          </div>
          <div class="wb-date-grid">
            <label>开始日期 <input type="date" :value="effectiveDateStart" @input="dateStart = $event.target.value" /></label>
            <template v-if="dateMode === 'diff'">
              <label>结束日期 <input type="date" v-model="dateEnd" /></label>
            </template>
            <template v-else>
              <label>偏移天数 <input type="number" v-model.number="dateOffset" step="1" /></label>
            </template>
          </div>
          <div v-if="dateMode === 'add'" class="wb-tool-opts">
            <label><input v-model="dateWorkdaysOnly" type="checkbox" /> 只算工作日（跳过周六周日）</label>
            <button class="wb-link" @click="dateOffset = 3; dateWorkdaysOnly = true">+3 工作日</button>
            <button class="wb-link" @click="dateOffset = 7; dateWorkdaysOnly = true">+7 工作日</button>
            <button class="wb-link" @click="dateOffset = 30; dateWorkdaysOnly = false">+30 天</button>
          </div>
          <div class="wb-date-result">
            <div class="wb-date-text">{{ dateResult.text }}</div>
            <div class="wb-date-sub">{{ dateResult.sub }}</div>
          </div>
        </div>

        <!-- 名单整理 -->
        <div v-else-if="toolKind === 'dedup'" class="wb-tool-pane">
          <div class="wb-tool-opts">
            <select v-model="dedupMode" aria-label="排序方式">
              <option value="none">保持原顺序</option>
              <option value="asc">按名称排序</option>
              <option value="len">按字数排序</option>
            </select>
            <label><input v-model="dedupNumber" type="checkbox" /> 加序号</label>
            <button class="wb-link" @click="fillDedupSample">填入示例</button>
            <button class="wb-link" @click="toolInput = ''">清空</button>
          </div>
          <div class="wb-tool-cols">
            <textarea v-model="toolInput" rows="7" class="wb-note-input" placeholder="粘贴名单或编号，换行、逗号、顿号分隔都能识别…" aria-label="原始名单"></textarea>
            <textarea :value="dedupResult.text" rows="7" class="wb-note-input wb-output" readonly placeholder="自动去重、排序并编好号的结果" aria-label="整理后名单"></textarea>
          </div>
          <div class="wb-card-foot">
            <span class="wb-card-hint">原始 {{ dedupResult.total }} 项 → 整理后 {{ dedupResult.count }} 项</span>
            <button class="primary sm" @click="copyToolText(dedupResult.text, '名单')">复制名单</button>
          </div>
        </div>
      </div>

      <!-- 常用入口 -->
      <div v-if="activeSection === 'links'" class="panel wb-card wb-shortcuts-card wb-wide">
        <div class="wb-card-head">
          <h3>常用办公网址</h3>
          <span class="wb-card-hint">{{ wb.shortcuts.length }} 个入口 · 点击在新标签页打开</span>
        </div>
        <div class="wb-shortcuts">
          <button v-for="s in wb.shortcuts" :key="s.id" class="wb-shortcut" :title="s.url" @click="openShortcut(s.url)">
            <span class="wb-shortcut-mono">{{ s.name.trim().slice(0, 1) || '网' }}</span>
            <span class="wb-shortcut-name">{{ s.name }}</span>
            <span class="wb-sc-del" role="button" tabindex="0" title="移除" @click.stop="removeShortcut(s.id)" @keydown.enter.stop="removeShortcut(s.id)">×</span>
          </button>
        </div>
        <div class="wb-input-row wb-sc-add">
          <input v-model="scName" placeholder="网站名称，如 企业邮箱" aria-label="入口名称" />
          <input v-model="scUrl" placeholder="网址，如 mail.qq.com" aria-label="网址" @keydown.enter="addShortcut" />
          <button class="primary sm" @click="addShortcut">添加网址</button>
        </div>
      </div>

      <!-- 偏好设置（去掉搭子宠物、彩纸、喝水目标等装饰项） -->
      <div v-if="activeSection === 'decor'" class="panel wb-card wb-decor wb-wide">
        <div class="wb-card-head">
          <h3>工作台偏好</h3>
          <span class="wb-card-hint">自动保存到本机</span>
        </div>
        <div class="wb-setting-row">
          <span>主题色</span>
          <div class="wb-themes">
            <button v-for="t in THEMES" :key="t.id" class="wb-theme-dot" :class="{ on: wb.settings.theme === t.id }"
              :style="{ background: t.color }" :title="t.label" :aria-label="t.label" @click="wb.settings.theme = t.id"></button>
          </div>
          <span class="wb-card-hint">{{ (THEMES.find(t => t.id === wb.settings.theme) || THEMES[0]).label }}</span>
        </div>
        <div class="wb-setting-switches">
          <label class="wb-inline-check"><input v-model="wb.settings.showCountdown" type="checkbox" /> 顶栏显示下班倒计时</label>
          <label class="wb-inline-check"><input v-model="wb.settings.sound" type="checkbox" /> 专注计时结束播放提示音</label>
        </div>
        <div class="wb-divider"></div>
        <div class="wb-setting-grid">
          <label>称呼 <input v-model="wb.settings.greetingName" placeholder="怎么称呼你" /></label>
          <label>上班 <input v-model="wb.settings.workStart" type="time" /></label>
          <label>下班 <input v-model="wb.settings.workEnd" type="time" /></label>
          <label>专注时长(分) <input v-model.number="wb.settings.pomodoro" type="number" min="5" max="90" /></label>
        </div>
        <div class="wb-card-foot">
          <button class="wb-link danger" @click="doReset">重置待办与便签数据…</button>
        </div>
      </div>

      <!-- 我的文件：把「自己的东西」也收进工作台 -->
      <div v-if="activeSection === 'files'" class="panel wb-card wb-files wb-wide">
        <div class="wb-card-head">
          <h3>我的文件</h3>
          <div class="wb-file-actions">
            <button class="sm" @click="createFolder" :disabled="fileBusy">+ 文件夹</button>
            <button class="sm" @click="createTextFile" :disabled="fileBusy">+ 文本</button>
            <button class="sm primary" @click="pickUpload" :disabled="fileBusy">上传文件</button>
            <button class="sm" @click="pickFilesRoot" title="选一个你自己的文件夹作为资料根目录">换目录</button>
            <button class="sm" :class="{ on: fileStarOnly }" @click="fileStarOnly = !fileStarOnly">{{ fileStarOnly ? '★ 只看星标' : '☆ 只看星标' }}</button>
            <input ref="uploadInput" type="file" multiple style="display:none" @change="onUpload" />
          </div>
        </div>
        <div class="wb-crumb">
          <span class="wb-crumb-count" v-if="fileView">{{ visibleFileItems.length }} 项</span>
          <button v-for="(c, i) in (fileView ? fileView.breadcrumb : [])" :key="c.path"
            :class="{ on: i === (fileView ? fileView.breadcrumb.length - 1 : 0) }" @click="loadFiles(c.path)">
            {{ c.name }}<span v-if="i < (fileView ? fileView.breadcrumb.length - 1 : 0)"> /</span>
          </button>
          <div class="wb-crumb-search">
            <input v-model="fileQuery" type="search" placeholder="筛当前目录文件名…" aria-label="搜索文件" />
            <button v-if="fileQuery" class="wb-link" @click="fileQuery = ''">清空</button>
          </div>
        </div>
        <div class="wb-file-list" :class="{ dragging: fileDrag }"
          @dragover.prevent="fileDrag = true" @dragleave.prevent="fileDrag = false" @drop.prevent="onFileDrop">
          <div v-for="it in visibleFileItems" :key="it.path" class="wb-file-row">
            <button class="wb-file-main" @click="enterItem(it)">
              <span class="wb-file-icon" :class="{ dir: it.isDir }"><AppIcon :name="it.isDir ? 'folder' : 'file'" :size="16" /></span>
              <span class="wb-file-name">{{ it.name }}<em v-if="it.note" class="wb-file-note">{{ it.note }}</em></span>
              <span class="wb-file-size">{{ it.isDir ? '文件夹' : (it.size < 1024 ? it.size + ' B' : (it.size / 1024).toFixed(1) + ' KB') }}</span>
            </button>
            <button class="wb-mini wb-star-btn" :class="{ on: it.starred }" title="收藏" @click="toggleStar(it)"><AppIcon name="star" :size="14" /></button>
            <button class="wb-mini wb-act-link" title="备注" @click="openFileNote(it)">备注</button>
            <button class="wb-mini wb-act-link" title="重命名" @click="renameFile(it)">重命名</button>
            <a v-if="!it.isDir" class="wb-mini wb-act-link wb-dl" :href="api.workfileDownloadUrl(it.path)" title="下载" download>下载</a>
            <button class="wb-mini wb-act-link danger" title="移入回收站" @click="deleteFile(it)">删除</button>
          </div>
          <div v-if="fileDrag" class="wb-empty wb-drop-hint">松开即可上传到这个文件夹</div>
          <div v-else-if="fileView && !fileView.items.length" class="wb-empty">
            这个文件夹还是空的。把文件直接拖进来，或点右上角「上传文件 / + 文本」「换目录」。
          </div>
          <div v-else-if="!visibleFileItems.length" class="wb-empty">
            没有符合条件的文件，试试清空搜索或取消「只看星标」。
          </div>
        </div>
        <div class="wb-card-foot wb-file-foot">
          <code class="wb-root-path" :title="fileView ? fileView.root : ''">{{ fileView ? fileView.root : '' }}</code>
          <span class="wb-card-hint">拖入即传 · 删除进回收站</span>
        </div>
      </div>

      <!-- AI 双轨 · 一句话全自动：口令与工具数全部由后端实时生成 -->
      <div v-if="activeSection === 'ai'" class="panel wb-card wb-agent wb-wide">
        <div class="wb-card-head">
          <h3>AI 双轨 · 一句话全自动</h3>
          <span class="wb-card-hint" :class="mcpStatus && mcpStatus.configured ? 'wb-agent-ready' : ''">
            {{ mcpStatus ? (mcpStatus.probeOk ? 'MCP 实时 ' + mcpStatus.toolCount + ' 个工具' : 'MCP 待自检') : '检查中…' }}
          </span>
        </div>
        <div class="wb-track-grid" v-if="mcpStatus && mcpStatus.dualTrack">
          <div class="wb-track">
            <div class="wb-track-title">手动模式 · 网页里直接用</div>
            <p>{{ mcpStatus.dualTrack.manual.model }}</p>
            <ul class="wb-track-list">
              <li v-for="s in mcpStatus.dualTrack.manual.strengths" :key="s">{{ s }}</li>
            </ul>
          </div>
          <div class="wb-track wb-track-mcp">
            <div class="wb-track-title">MCP / Agent 模式 · 推荐</div>
            <p>{{ mcpStatus.dualTrack.mcp.model }}</p>
            <ul class="wb-track-list">
              <li v-for="s in mcpStatus.dualTrack.mcp.strengths" :key="s">{{ s }}</li>
            </ul>
          </div>
        </div>
        <p class="wb-agent-desc">
          不用记命令、不用配 JSON：口令<strong>已带好本机绝对路径</strong>，选一个场景复制给 Agent 就行。
        </p>
        <div class="wb-agent-actions">
          <button class="primary sm" :disabled="setupBusy" @click="doSetupMcp">{{ setupBusy ? '配置中…' : '一键配好 MCP' }}</button>
          <button class="sm" :disabled="setupBusy" @click="doOneShot">一键配好 + 跑今天</button>
          <button class="sm" :disabled="routineBusy" @click="doRunRoutine">{{ routineBusy ? '已启动…' : '立即巡检' }}</button>
          <button class="sm" @click="showBrief">看晨间简报</button>
          <button class="sm" @click="loadMcpStatus">重新检测</button>
        </div>
        <div class="wb-client-list" v-if="mcpStatus && mcpStatus.clients">
          <div class="wb-client-col-label">已检测到的客户端</div>
          <div class="wb-client-items">
            <span v-for="c in mcpStatus.clients" :key="c.id"
                  :class="['wb-client-item', c.status === 'already' || c.status === 'written' ? 'on' : '']"
                  :title="c.note || c.file || ''">
              <i class="wb-client-dot"></i>{{ c.label }}<em>{{ { already: '已接入', written: '已写入', outdated: '待更新', absent: '未安装', manual: '需界面', error: '异常', skip: '跳过' }[c.status] || c.status }}</em>
            </span>
          </div>
        </div>
        <div class="wb-prompt-single" v-if="mcpStatus && mcpStatus.prompts">
          <div class="wb-prompt-tabs" role="tablist" aria-label="一句话口令场景">
            <button v-for="(label, key) in PROMPT_SHORT_LABELS" :key="key" type="button" role="tab"
              :aria-selected="activePromptKey === key" :class="{ on: activePromptKey === key }"
              @click="activePromptKey = key">{{ label }}</button>
            <button class="wb-prompt-copy" type="button" @click="copyPrompt(activePromptKey)">复制当前口令</button>
          </div>
          <div class="wb-agent-prompt" @dblclick="copyPrompt(activePromptKey)" title="双击也可复制">{{ mcpStatus.prompts[activePromptKey] }}</div>
        </div>
        <div class="wb-agent-steps" v-if="mcpStatus && mcpStatus.routine">
          <span>最近巡检 {{ String(mcpStatus.routine.lastRunAt || '').slice(0, 16).replace('T', ' ') || '尚未运行' }}</span>
          <span>{{ mcpStatus.routine.status === 'ok' ? '已完成' : '异常' }}</span>
          <span>日报 {{ mcpStatus.routine.digestDate || '暂无' }}</span>
          <span>重点 {{ mcpStatus.routine.highlights || 0 }} 条</span>
          <span>关注命中 {{ mcpStatus.routine.watchHits || 0 }}</span>
          <span>最新收录 {{ mcpStatus.latestDate || '暂无' }}<template v-if="mcpStatus.staleDays > 0">（落后 {{ mcpStatus.staleDays }} 天）</template></span>
        </div>
      </div>
    </div>
      </div>
    </div>
  </section>
  <section v-else class="panel" style="padding:32px">{{ loading ? '正在打开工作台…' : '工作台暂时不可用' }}</section>

  <!-- 文件查看 / 编辑 / 备注弹窗 -->
  <Teleport to="body">
  <div v-if="fileModal" class="modal-mask" role="dialog" aria-modal="true" @click.self="fileModal = null">
    <div class="modal" style="max-width:620px">
      <h3>{{ fileModal.name }}</h3>
      <template v-if="fileModal.mode === 'edit'">
        <textarea v-model="fileModal.content" rows="12" class="wb-note-input" aria-label="文件内容"></textarea>
        <div class="actions">
          <button @click="fileModal = null">取消</button>
          <button class="primary" @click="saveFileModal">保存</button>
        </div>
      </template>
      <template v-else>
        <div class="field">
          <label>给这个文件留一句备注</label>
          <input v-model="fileModal.note" placeholder="例如：下周要交的报表 / 报销凭证…" />
        </div>
        <div class="actions">
          <button @click="fileModal = null">取消</button>
          <button class="primary" @click="saveFileModal">保存备注</button>
        </div>
      </template>
    </div>
  </div>

  <!-- 晨间简报弹窗 -->
  <div v-if="routineView" class="modal-mask" role="dialog" aria-modal="true" @click.self="routineView = null">
    <div class="modal" style="max-width:720px">
      <h3>晨间简报 · {{ routineView.status && routineView.status.date ? routineView.status.date : '最新' }}</h3>
      <pre v-if="routineView.brief" class="wb-brief">{{ routineView.brief }}</pre>
      <p v-else class="wb-agent-desc">简报尚未生成，点「立即巡检」跑一次即可。</p>
      <div class="actions">
        <button class="primary" @click="routineView = null">关闭</button>
      </div>
    </div>
  </div>
  </Teleport>
  </div>
</template>

<style scoped>
.wb-shell { padding-bottom: 70px; }
.wb-head-actions { display: flex; gap: 8px; }
.wb-shell .sm { font-size: 13.5px; padding: 5px 12px; }

/* 下班倒计时横幅 */
.wb-hero {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px 16px;
  border-radius: var(--radius-lg);
  background: linear-gradient(135deg, rgba(var(--accent-rgb), .12), rgba(var(--accent-rgb), .04));
  border: 1px solid rgba(var(--accent-rgb), .18);
}
.wb-hero.off {
  background: linear-gradient(135deg, rgba(47, 125, 92, .10), rgba(47, 125, 92, .03));
  border-color: rgba(47, 125, 92, .18);
}
.wb-hero-kicker { font-size: 12px; font-weight: 600; color: var(--accent-ink); letter-spacing: .04em; }
.wb-hero-time { font-size: 22px; font-weight: 600; letter-spacing: -.02em; color: var(--ink); margin: 2px 0 2px; font-variant-numeric: tabular-nums; }
.wb-hero-sub { font-size: 13px; color: var(--ink-4); }
.wb-hero-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgba(var(--accent-rgb), .1); }
.wb-hero-bar span { display: block; height: 100%; background: var(--accent); transition: width .4s var(--ease); }
.wb-hero-link {
  border: 1px solid rgba(var(--accent-rgb), .24);
  background: var(--surface);
  color: var(--accent-ink);
  font-size: 13px;
  font-weight: 600;
  padding: 7px 14px;
  border-radius: var(--radius-pill);
  white-space: nowrap;
}

.wb-metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 10px 0 14px; }
.wb-metric {
  display: flex; align-items: center; gap: 11px; min-width: 0;
  padding: 11px 14px; border-radius: var(--radius);
  background: var(--surface); border: 1px solid var(--line);
}
.wb-metric-ico {
  width: 32px; height: 32px; flex: 0 0 32px; border-radius: 9px;
  display: flex; align-items: center; justify-content: center;
  background: var(--accent-soft); color: var(--accent-ink); font-size: 14px;
}
.wb-metric > span:last-child { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.wb-metric-num { font-size: 20px; font-weight: 600; line-height: 1.2; color: var(--ink); font-variant-numeric: tabular-nums; }
.wb-metric-label { font-size: 12.5px; color: var(--ink-3); white-space: nowrap; }

/* 工作台二级分区：左侧切换、单区呈现，不再一路长滚 */
.wb-layout { display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 18px; align-items: start; }
.wb-section-nav {
  position: sticky; top: 16px;
  display: flex; flex-direction: column; gap: 3px;
  padding: 7px; border-radius: var(--radius-lg);
  background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow-sm);
}
.wb-section-nav button {
  display: flex; align-items: center; gap: 9px;
  border: 0; background: transparent; box-shadow: none;
  text-align: left; padding: 9px 11px; border-radius: 8px;
  font-size: 14px; color: var(--ink-3);
}
.wb-section-nav button:hover { background: var(--bg-muted); color: var(--ink); }
.wb-section-nav button.on { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }
.wb-sec-icon { width: 16px; text-align: center; font-size: 13px; opacity: .85; }
.wb-section-body { min-width: 0; }
.wb-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
.wb-wide { grid-column: 1 / -1; }
.wb-card { padding: 14px 18px; }
.wb-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
.wb-card-head h3 { margin: 0; font-size: 16px; font-weight: 600; color: var(--ink); }
.wb-card-hint { font-size: 12.5px; color: var(--ink-3); white-space: nowrap; }
.wb-divider { height: 1px; background: var(--line-soft); margin: 12px 0; }
.wb-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 9px; }
.wb-link { border: 0; background: transparent; box-shadow: none; color: var(--accent-ink); font-size: 13px; padding: 2px 4px; }
.wb-link:hover, .wb-link.on { background: var(--accent-soft); }
.wb-link.on { color: var(--accent-ink); font-weight: 600; }
.wb-empty { padding: 10px 4px; font-size: 13.5px; color: var(--ink-4); text-align: center; }
.wb-mini { border: 0; background: transparent; box-shadow: none; color: var(--ink-4); font-size: 14.5px; padding: 2px 5px; border-radius: 6px; }
.wb-mini:hover { background: var(--bg-muted); color: var(--ink); }
.wb-inline-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--ink-3); cursor: pointer; white-space: nowrap; }
.wb-inline-check input { accent-color: var(--accent); width: auto; flex: 0 0 auto; }
.wb-input-row { display: flex; gap: 7px; align-items: center; min-width: 0; }
.wb-input-row input, .wb-input-row select, .wb-note-input, .wb-setting-grid input {
  font: inherit; font-size: 14px; color: var(--ink);
  background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-sm);
  padding: 8px 11px; outline: none; min-width: 0;
}
.wb-input-row input { flex: 1 1 0; width: 0; min-width: 0; }
.wb-input-row input:focus, .wb-note-input:focus, .wb-setting-grid input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.wb-prio { width: auto; flex: 0 0 auto; }
.wb-input-row button { flex: 0 0 auto; }
.wb-note-input { width: 100%; resize: vertical; margin-bottom: 8px; line-height: 1.5; }
.wb-output { background: var(--bg-sunk); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }

/* 待办 */
.wb-todo-list { margin-top: 8px; display: flex; flex-direction: column; gap: 1px; max-height: 300px; overflow: auto; }
.wb-todo-item {
  display: flex; align-items: center; gap: 10px; padding: 7px 6px 7px 9px;
  border-bottom: 1px solid var(--line-soft); border-left: 3px solid transparent;
}
.wb-todo-item.p-high { border-left-color: var(--hot); }
.wb-todo-item.p-low { border-left-color: var(--line-strong); }
.wb-todo-item.done { border-left-color: transparent; }
.wb-todo-item.done .wb-todo-text { text-decoration: line-through; color: var(--ink-4); }
.wb-check {
  width: 20px; height: 20px; flex: 0 0 20px; padding: 0; border-radius: 6px;
  border: 1.5px solid var(--line-strong); background: var(--surface); color: #fff;
  font-size: 12px; line-height: 1; display: flex; align-items: center; justify-content: center;
}
.wb-check.on { border-color: var(--accent); background: var(--accent); }
.wb-todo-text { flex: 1; font-size: 14.5px; line-height: 1.5; color: var(--ink-2); word-break: break-word; cursor: text; }
.wb-todo-edit {
  flex: 1 1 0; width: 0; min-width: 0; font: inherit; font-size: 14.5px; color: var(--ink);
  background: var(--surface); border: 1px solid var(--accent); border-radius: 6px;
  padding: 4px 8px; outline: none; box-shadow: 0 0 0 3px var(--accent-soft);
}
.wb-prio-tag { font-size: 12px; color: var(--hot); background: var(--hot-soft); padding: 2px 7px; border-radius: 6px; flex: 0 0 auto; }
.wb-prio-tag.low { color: var(--ink-4); background: var(--bg-muted); }
.wb-todo-del { opacity: .55; }
.wb-todo-item:hover .wb-todo-del { opacity: 1; }
.wb-todo-quick { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 7px; margin-top: 2px; }
.wb-todo-quick > span { font-size: 12.5px; color: var(--ink-4); }
.wb-todo-quick button {
  border: 1px dashed var(--line-strong); background: transparent; box-shadow: none;
  font-size: 12.5px; color: var(--ink-3); padding: 4px 11px; border-radius: var(--radius-pill);
}
.wb-todo-quick button:hover { border-style: solid; border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
.wb-todo-progress { height: 3px; border-radius: 99px; background: var(--bg-muted); overflow: hidden; margin-top: 8px; }
.wb-todo-progress span { display: block; height: 100%; background: var(--ok); border-radius: inherit; transition: width .3s var(--ease); }

/* 番茄钟 */
.wb-seg { display: inline-flex; background: var(--bg-sunk); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 2px; }
.wb-seg button { border: 0; background: transparent; box-shadow: none; font-size: 13px; padding: 4px 11px; border-radius: 6px; color: var(--ink-4); }
.wb-seg button.on { background: var(--surface); color: var(--accent-ink); font-weight: 600; box-shadow: var(--shadow-xs); }
.wb-pomo { font-size: 44px; font-weight: 600; letter-spacing: -.03em; text-align: center; color: var(--ink); font-variant-numeric: tabular-nums; margin: 2px 0 8px; }
.wb-pomo.running { color: var(--accent-ink); }
.wb-pomo-presets { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; }
.wb-pomo-presets button {
  border: 1px solid var(--line); background: var(--surface-2); box-shadow: none;
  font-size: 12.5px; color: var(--ink-3); padding: 4px 11px; border-radius: 7px;
}
.wb-pomo-presets button.on { color: var(--accent-ink); border-color: var(--accent-ink); background: var(--accent-soft); font-weight: 600; }
.wb-pomo-presets .wb-card-hint { margin-left: 4px; font-size: 12.5px; }
.wb-progress { height: 5px; border-radius: 99px; background: var(--bg-muted); overflow: hidden; }
.wb-progress span { display: block; height: 100%; background: var(--accent); border-radius: inherit; transition: width .8s linear; }
.wb-pomo-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.wb-water-row { display: flex; flex-wrap: wrap; gap: 6px; }
.wb-cup {
  width: 34px; height: 34px; border-radius: 9px; border: 1px solid var(--line);
  background: var(--surface-2); font-size: 16px; filter: grayscale(1); opacity: .45; padding: 0;
}
.wb-cup.full { filter: none; opacity: 1; border-color: rgba(var(--accent-rgb), .3); background: var(--accent-soft); }
.wb-cup:hover { transform: translateY(-1px); }

/* 能量站 + 徽章 */
.wb-quote {
  margin: 0 0 10px; padding: 11px 14px; border-left: 3px solid var(--accent);
  background: var(--accent-soft); border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  font-size: 14.5px; line-height: 1.65; color: var(--ink-2);
}
.wb-badges { display: grid; grid-template-columns: repeat(auto-fill, minmax(122px, 1fr)); gap: 7px; }
.wb-badge {
  display: flex; align-items: center; gap: 6px; padding: 7px 8px; border-radius: 9px;
  border: 1px solid var(--line-soft); background: var(--surface-2); opacity: .5;
}
.wb-badge.hit { opacity: 1; border-color: rgba(var(--accent-rgb), .25); background: var(--accent-soft); }
.wb-badge-icon { font-size: 20px; }
.wb-badge strong, .wb-badge small { display: block; font-size: 12.5px; font-weight: 600; color: var(--ink-3); white-space: nowrap; }
.wb-badge small { color: var(--ink-4); font-size: 12px; font-weight: 400; }

/* 便签 */
.wb-notes { display: flex; flex-direction: column; gap: 8px; max-height: 340px; overflow: auto; margin-top: 6px; }
.wb-note { padding: 10px 12px; border-radius: 9px; border: 1px solid var(--line-soft); background: var(--surface-2); }
.wb-note.c-amber { background: rgba(184, 135, 58, .10); border-color: rgba(184, 135, 58, .2); }
.wb-note.c-mint { background: rgba(47, 125, 92, .09); border-color: rgba(47, 125, 92, .2); }
.wb-note.c-sky { background: rgba(79, 92, 168, .08); border-color: rgba(79, 92, 168, .2); }
.wb-note.c-rose { background: rgba(168, 73, 106, .08); border-color: rgba(168, 73, 106, .2); }
.wb-note-text { font-size: 14px; line-height: 1.6; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; }
.wb-note-foot { display: flex; justify-content: flex-end; gap: 2px; margin-top: 4px; }

/* 快捷入口 */
.wb-shortcuts { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; }
.wb-shortcut {
  position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 11px 8px 10px; border-radius: 11px; border: 1px solid var(--line-soft);
  background: var(--surface-2); color: var(--ink-3); font-size: 13px;
}
.wb-shortcut:hover { border-color: rgba(var(--accent-rgb), .28); color: var(--accent-ink); }
.wb-shortcut-icon { font-size: 23px; line-height: 1; }
.wb-sc-del { position: absolute; top: 2px; right: 5px; font-size: 13px; color: var(--ink-4); opacity: 0; }
.wb-shortcut:hover .wb-sc-del { opacity: 1; }
.wb-sc-del:hover { color: var(--err); }
.wb-icon-in { flex: 0 0 42px !important; text-align: center; padding-left: 4px !important; padding-right: 4px !important; }
.wb-sc-add input:nth-child(3) { flex: 1.4; }

/* 工具箱 */
.wb-tools-tabs { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 9px; }
.wb-tools-tabs button { border: 1px solid var(--line); background: var(--surface-2); box-shadow: none; font-size: 13px; padding: 5px 12px; border-radius: var(--radius-pill); color: var(--ink-3); }
.wb-tools-tabs button.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }

/* 装饰设置 */
.wb-setting-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; font-size: 14px; color: var(--ink-2); }
.wb-setting-row > span:first-child { width: 64px; flex: 0 0 64px; }
.wb-themes { display: flex; gap: 7px; }
.wb-theme-dot { width: 22px; height: 22px; border-radius: 50%; border: 2px solid transparent; box-shadow: inset 0 0 0 1px rgba(255,255,255,.5); padding: 0; }
.wb-theme-dot.on { border-color: var(--ink); }
.wb-setting-switches { display: flex; flex-wrap: wrap; gap: 10px 16px; margin-top: 4px; }
.wb-setting-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.wb-setting-grid label { display: flex; align-items: center; gap: 6px; font-size: 13.5px; color: var(--ink-3); }
.wb-setting-grid input { width: 100%; padding: 5px 8px; }

/* 我的文件 */
.wb-file-actions { display: flex; gap: 4px; flex-wrap: wrap; }
.wb-filter-row { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; }
.wb-filter-row input, .wb-crumb-search input {
  font: inherit; font-size: 13.5px; color: var(--ink);
  background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-sm);
  padding: 6px 10px; outline: none; min-width: 0;
}
.wb-filter-row input { flex: 1 1 0; width: 0; }
.wb-filter-row input:focus, .wb-crumb-search input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.wb-crumb { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin-bottom: 8px; font-size: 13px; color: var(--ink-4); }
.wb-crumb button { border: 0; background: transparent; box-shadow: none; color: var(--ink-4); font-size: 13px; padding: 2px 4px; }
.wb-crumb button.on { color: var(--accent-ink); font-weight: 600; }
.wb-crumb-search { margin-left: auto; display: flex; align-items: center; gap: 4px; }
.wb-crumb-search input { width: 180px; flex: 0 0 auto; font-size: 13px; padding: 5px 9px; }
.wb-file-list { border: 1px solid var(--line-soft); border-radius: var(--radius-sm); max-height: 300px; overflow: auto; }
.wb-file-list.dragging { border-color: var(--accent); background: var(--accent-soft); }
.wb-drop-hint { color: var(--accent-ink); font-weight: 600; }
.wb-file-row { display: flex; align-items: center; gap: 2px; padding: 4px 8px; border-bottom: 1px solid var(--line-soft); }
.wb-file-row:last-child { border-bottom: 0; }
.wb-file-row:hover { background: var(--surface-2); }
.wb-file-main { flex: 1; display: flex; align-items: center; gap: 9px; border: 0; background: transparent; box-shadow: none; text-align: left; padding: 5px 4px; min-width: 0; }
.wb-file-icon { font-size: 17px; flex: 0 0 auto; }
.wb-file-name { flex: 1; font-size: 14px; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-file-size { font-size: 12px; color: var(--ink-4); flex: 0 0 auto; }
.wb-dl { text-decoration: none; font-size: 13px; }

/* AI 双轨 · 一句话全自动 */
.wb-agent-ready { color: var(--ok) !important; font-weight: 600; }
.wb-agent-desc { margin: 8px 0 10px; font-size: 14px; line-height: 1.65; color: var(--ink-3); }
.wb-agent-desc strong { color: var(--ink-2); }
.wb-track-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.wb-track {
  padding: 10px 12px; border-radius: var(--radius-sm);
  border: 1px solid var(--line-soft); background: var(--bg-sunk);
}
.wb-track-mcp { border-color: var(--accent-ink); background: var(--accent-soft); }
.wb-track-title { font-size: 14px; font-weight: 600; color: var(--ink); margin-bottom: 4px; }
.wb-track p { margin: 0 0 6px; font-size: 13px; line-height: 1.6; color: var(--ink-3); }
.wb-track-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.wb-track-tags span {
  font-size: 12px; color: var(--ink-3); background: var(--surface-2);
  border: 1px solid var(--line-soft); padding: 3px 8px; border-radius: 6px;
}
.wb-agent-prompt {
  padding: 10px 12px; border-radius: var(--radius-sm);
  background: var(--bg-sunk); border: 1px solid var(--line);
  font-size: 13px; line-height: 1.65; color: var(--ink-2);
  word-break: break-word;
}
.wb-agent-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.wb-client-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 10px; }
.wb-client-chip {
  font-size: 12.5px; color: var(--ink-4); background: var(--surface-2);
  border: 1px solid var(--line-soft); padding: 4px 9px; border-radius: 7px;
}
.wb-client-chip.on { color: var(--ok); border-color: var(--ok); font-weight: 600; }
.wb-prompt-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.wb-prompt-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.wb-prompt-head strong { font-size: 13.5px; color: var(--ink-2); }
.wb-agent-steps { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.wb-agent-steps span {
  font-family: var(--font-mono); font-size: 12px; color: var(--accent-ink);
  background: var(--accent-soft); padding: 4px 9px; border-radius: 6px;
}
.wb-brief {
  max-height: 60vh; overflow: auto; white-space: pre-wrap; word-break: break-word;
  font-family: var(--font-mono); font-size: 13px; line-height: 1.7;
  color: var(--ink-2); background: var(--bg-sunk);
  border: 1px solid var(--line-soft); border-radius: var(--radius-sm); padding: 12px;
}
@media (max-width: 860px) {
  .wb-track-grid { grid-template-columns: 1fr; }
}

@media (max-width: 860px) {
  .wb-layout { grid-template-columns: 1fr; }
  .wb-section-nav { position: static; flex-direction: row; overflow-x: auto; }
  .wb-section-nav button { white-space: nowrap; flex: 0 0 auto; }
  .wb-grid { grid-template-columns: 1fr; }
  .wb-metrics { grid-template-columns: repeat(2, 1fr); }
  .wb-hero { flex-wrap: wrap; }
}

/* 可读性精调：组件内文字与框体成对放大（放在末尾覆盖旧值） */
.wb-hero-kicker { font-size: 12.5px; }
.wb-hero-sub { font-size: 13.5px; color: var(--ink-3); }
.wb-hero-link { font-size: 13.5px; padding: 8px 15px; }
.wb-metric-label { font-size: 13px; }
.wb-card-hint { font-size: 13px; }
.wb-link { font-size: 13.5px; padding: 4px 6px; }
.wb-inline-check { font-size: 13.5px; }
.wb-input-row .wb-prio { min-width: 88px; padding-right: 30px !important; font-size: 14px !important; }
.wb-note-submit { margin-left: 0; padding: 8px 18px !important; font-size: 14px !important; }
.wb-prio-tag { font-size: 12.5px; }
.wb-todo-quick > span, .wb-todo-quick button { font-size: 13px; }
.wb-todo-quick button { padding: 5px 12px; }
.wb-seg button { font-size: 13.5px; padding: 5px 13px; }
.wb-pomo-presets button { font-size: 13.5px; padding: 5px 12px; }
.wb-pomo-presets .wb-card-hint { font-size: 13px; }
.wb-badges { grid-template-columns: repeat(auto-fill, minmax(138px, 1fr)); gap: 8px; }
.wb-badge strong { font-size: 13.5px; }
.wb-badge small { font-size: 12.5px; }
.wb-shortcut { font-size: 13.5px; }
.wb-tools-tabs button { font-size: 13.5px; padding: 5px 13px; }
.wb-setting-row { font-size: 14.5px; }
.wb-setting-row > span:first-child { width: 72px; flex-basis: 72px; }
.wb-theme-dot { width: 28px; height: 28px; }
.wb-setting-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
.wb-setting-grid label { font-size: 14px; white-space: nowrap; }
.wb-setting-grid input { flex: 1 1 0; width: 0; min-width: 0; padding: 7px 10px; font-size: 14px !important; }
.wb-notes { min-height: 118px; }
.wb-file-actions { gap: 6px; align-items: center; }
.wb-file-actions .sm.on { border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
.wb-filter-row input, .wb-crumb-search input { font-size: 14px; }
.wb-crumb, .wb-crumb button { font-size: 13.5px; }
.wb-crumb-search input { width: 210px; font-size: 13.5px; }
.wb-file-list { min-height: 256px; }
.wb-file-row { padding: 6px 10px; }
.wb-file-name { font-size: 14.5px; }
.wb-file-size { font-size: 13px; }
.wb-file-list > .wb-empty:only-child { padding: 98px 20px; font-size: 14px; }
.wb-file-foot { margin-top: 10px; }
.wb-root-path {
  font-family: var(--font-mono); font-size: 12.5px; color: var(--ink-3);
  background: var(--surface-2); border: 1px solid var(--line-soft);
  border-radius: 6px; padding: 4px 9px; word-break: break-all;
}
.wb-agent-desc { font-size: 14px; margin: 8px 0; }
.wb-track p { font-size: 13.5px; }
.wb-track-tags span { font-size: 12.5px; }
.wb-client-chip { font-size: 13px; }
.wb-prompt-single { margin-top: 12px; }
.wb-prompt-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
.wb-prompt-tabs > button {
  border: 1px solid var(--line); background: var(--surface-2); box-shadow: none;
  font-size: 13.5px; padding: 5px 13px; border-radius: var(--radius-pill); color: var(--ink-3);
}
.wb-prompt-tabs > button.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }
.wb-prompt-tabs .wb-prompt-copy { margin-left: auto; background: var(--accent-soft); border-color: transparent; color: var(--accent-ink); font-weight: 600; }
.wb-agent-prompt { font-size: 13.5px; line-height: 1.68; padding: 11px 13px; color: var(--ink-2); cursor: text; }
.wb-agent-steps span { font-size: 12.5px; }

/* =====================================================================
 * Signal 编辑部视觉重做：细线分隔、零渐变、零卡中卡、去 emoji
 * ===================================================================== */
.wb-shell { padding-bottom: 32px; }
.wb-page-head { margin-bottom: 14px; }
.wb-head-actions { display: flex; gap: 8px; align-items: center; }

/* 横向细线下划线分区标签：不再有第二层左侧栏 */
.wb-layout { display: block; }
.wb-section-nav {
  position: static;
  display: flex;
  flex-direction: row;
  align-items: stretch;
  gap: 22px;
  padding: 0;
  margin-bottom: 20px;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
  box-shadow: none;
  overflow-x: auto;
}
.wb-section-nav button,
.wb-section-nav button:hover {
  flex: 0 0 auto;
  justify-content: center;
  padding: 0 2px 11px;
  margin-bottom: -1px;
  font-size: 14px;
  font-weight: 500;
  color: var(--ink-4);
  background: transparent !important;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  box-shadow: none;
  white-space: nowrap;
  transition: color .15s ease, border-color .15s ease;
}
.wb-section-nav button:hover { color: var(--ink); }
.wb-section-nav button.on {
  color: var(--ink);
  font-weight: 600;
  border-bottom-color: var(--accent);
}

/* 今日概览：一张白卡、四格竖发丝线分隔，纯数字与中文字 */
.wb-overview {
  display: grid;
  grid-template-columns: 1.65fr 1fr 1fr 1fr;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  margin-bottom: 14px;
  overflow: hidden;
}
.wb-ov-cell {
  padding: 16px 20px 15px;
  border-left: 1px solid var(--line-soft);
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
}
.wb-ov-cell:first-child { border-left: 0; }
.wb-ov-label { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; color: var(--ink-4); }
.wb-ov-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); display: inline-block; }
.wb-ov-dot.off { background: #A5A39B; }
.wb-ov-state { font-size: 19px; font-weight: 600; letter-spacing: -.02em; color: var(--ink); line-height: 1.35; }
.wb-ov-num { font-size: 28px; font-weight: 600; letter-spacing: -.03em; color: var(--ink); font-variant-numeric: tabular-nums; line-height: 1.2; }
.wb-ov-num small { font-size: 13px; font-weight: 400; color: var(--ink-4); margin-left: 5px; letter-spacing: 0; }
.wb-ov-frac { font-size: 18px; color: var(--ink-4); font-weight: 500; }
.wb-ov-sub { font-size: 12.5px; color: var(--ink-4); }
.wb-ov-bar { height: 3px; background: var(--bg-muted); border-radius: 2px; overflow: hidden; margin-top: 4px; }
.wb-ov-bar span { display: block; height: 100%; background: var(--ink); }

/* 通用工作台卡片：发丝线白卡，内边距收紧、无阴影 */
.wb-shell .wb-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: none;
  padding: 18px 20px;
}
.wb-card-head { margin-bottom: 12px; }
.wb-card-head h3 { font-size: 16px; font-weight: 600; letter-spacing: -.015em; color: var(--ink); }
.wb-card-hint { font-size: 12.5px; color: var(--ink-4); font-variant-numeric: tabular-nums; }
.wb-divider { background: var(--line-soft); margin: 14px 0; }

/* 输入与按钮行 */
.wb-input-row input, .wb-input-row select, .wb-note-input, .wb-setting-grid input, .wb-filter-row input, .wb-crumb-search input {
  background: #FFFFFF !important;
  border: 1px solid #DDDCD4 !important;
  border-radius: 7px !important;
  box-shadow: none !important;
  font-size: 13.5px !important;
  padding: 7px 11px !important;
  height: 36px;
}
.wb-note-input { height: auto; padding: 10px 12px !important; line-height: 1.65; font-family: var(--font-sans); }
.wb-input-row input:focus, .wb-note-input:focus, .wb-filter-row input:focus, .wb-crumb-search input:focus {
  border-color: var(--ink) !important;
  box-shadow: 0 0 0 2px rgba(28, 28, 26, .08) !important;
}
.wb-input-row .wb-prio { min-width: 86px !important; height: 36px; }
.wb-input-row button.sm { height: 36px; padding: 0 15px !important; font-size: 13.5px !important; border-radius: 7px !important; }

/* 待办 */
.wb-todo-item { border-left: 0 !important; padding: 8px 4px; border-bottom-color: var(--line-soft); }
.wb-todo-item:last-child { border-bottom: 0; }
.wb-todo-text { font-size: 14px; color: var(--ink-2); }
.wb-check { border-radius: 50% !important; width: 19px !important; height: 19px !important; flex-basis: 19px !important; border: 1.5px solid #CFCBC2 !important; background: #fff !important; box-shadow: none !important; }
.wb-check:hover { border-color: var(--ink) !important; background: #fff !important; }
.wb-check.on, .wb-check.on:hover { background: var(--ink) !important; border-color: var(--ink) !important; color: #fff; }
.wb-prio-tag, .wb-prio-tag.low { background: transparent !important; border: 0 !important; padding: 0 4px !important; font-size: 12px; font-weight: 500; }
.wb-prio-tag { color: var(--accent-ink); }
.wb-prio-tag.low { color: var(--ink-4); }
.wb-todo-quick { justify-content: flex-start; margin-top: 10px; }
.wb-todo-quick button { border-radius: 6px !important; border: 1px solid var(--line) !important; background: var(--surface-2) !important; padding: 4px 10px !important; font-size: 12.5px !important; color: var(--ink-3); }
.wb-todo-quick button:hover { border-color: var(--ink-3) !important; background: var(--bg-sunk) !important; color: var(--ink) !important; }
.wb-todo-progress { height: 2px; background: var(--bg-muted); margin-top: 12px; }
.wb-todo-progress span { background: var(--ink); }
.wb-link, .wb-link:hover { color: var(--ink-3); background: transparent !important; font-weight: 400; text-decoration: none; }
.wb-link:hover, .wb-link.on { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }

/* 番茄钟 */
.wb-seg { background: var(--bg-sunk); border: 1px solid var(--line); border-radius: 7px; padding: 2px; gap: 2px; }
.wb-seg button { font-size: 13px; padding: 3px 12px; border-radius: 5px; color: var(--ink-4); background: transparent; }
.wb-seg button.on { background: #FFFFFF; color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.06); }
.wb-pomo { font-family: var(--font-mono); font-size: 50px; font-weight: 600; letter-spacing: -.045em; margin: 8px 0 10px; color: var(--ink); }
.wb-pomo.running { color: var(--ink); }
.wb-pomo-presets { background: var(--bg-sunk); border-radius: 8px; padding: 3px; display: inline-flex; width: 100%; gap: 2px; margin-bottom: 10px; }
.wb-pomo-presets button { flex: 1; border: 0; background: transparent; box-shadow: none; font-size: 13px; padding: 6px 8px; border-radius: 6px; color: var(--ink-3); }
.wb-pomo-presets button.on { background: #FFFFFF; color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.06); }
.wb-pomo-presets .wb-card-hint { padding: 5px 10px 5px 4px; font-size: 12.5px; color: var(--ink-4); }
.wb-progress { height: 3px; border-radius: 2px; background: var(--bg-muted); }
.wb-progress span { background: var(--ink); }
.wb-pomo-actions .primary.sm { min-width: 68px; }

/* 喝水：纯数字方块刻度 */
.wb-water-row { display: grid; grid-template-columns: repeat(8, 1fr); gap: 6px; margin-top: 4px; }
.wb-cup {
  width: auto; height: 34px; border-radius: 7px;
  border: 1px solid var(--line); background: var(--surface-2);
  font-family: var(--font-mono); font-size: 13px; font-weight: 500;
  color: var(--ink-4); opacity: 1; filter: none; padding: 0;
  transition: background-color .15s ease, border-color .15s ease, color .15s ease;
}
.wb-cup:hover { background: var(--bg-muted); transform: none; color: var(--ink); border-color: var(--line-strong); }
.wb-cup.full { background: var(--ink); border-color: var(--ink); color: #fff; }

/* 语录 / 徽章：去掉彩色底块 */
.wb-quote { background: transparent; border-left: 2px solid var(--ink); border-radius: 0; padding: 4px 0 4px 14px; font-size: 14.5px; line-height: 1.75; color: var(--ink); font-weight: 500; }
.wb-badges { gap: 6px; }
.wb-badge { background: transparent; border-color: var(--line-soft); border-radius: 8px; padding: 8px 10px; opacity: .62; }
.wb-badge.hit { background: transparent; border-color: var(--line); opacity: 1; }
.wb-badge-icon { display: none; }

/* 便签与文本工具 */
.wb-note { border-color: var(--line-soft); border-radius: 8px; background: var(--surface-2); padding: 10px 12px 6px; }
.wb-note.c-amber, .wb-note.c-mint, .wb-note.c-sky, .wb-note.c-rose { background: var(--surface-2); border-color: var(--line-soft); }
.wb-note-foot { justify-content: flex-start; gap: 12px; border-top: 1px solid var(--line-soft); margin-top: 8px; padding-top: 5px; }
.wb-text-mini { font-size: 12px !important; color: var(--ink-4); padding: 0 !important; background: transparent !important; }
.wb-text-mini:hover, .wb-text-mini.on { color: var(--ink); background: transparent !important; }
.wb-tools-tabs { display: flex; flex-wrap: wrap; gap: 4px; background: var(--bg-sunk); padding: 3px; border-radius: 8px; margin-bottom: 10px; }
.wb-tools-tabs button { flex: 1; border: 0; background: transparent; border-radius: 6px; font-size: 12.5px; padding: 5px 8px; color: var(--ink-3); box-shadow: none; white-space: nowrap; }
.wb-tools-tabs button.on { background: #FFFFFF; color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.06); }

/* 常用入口：首字方块 + 名称，像真实启动器 */
.wb-shortcuts { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.wb-shortcut {
  flex-direction: row; align-items: center; justify-content: flex-start; gap: 10px;
  padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line-soft);
  background: var(--surface); font-size: 13.5px; color: var(--ink-2);
}
.wb-shortcut:hover { border-color: var(--line-strong); background: var(--surface-2); color: var(--ink); }
.wb-shortcut-mono {
  width: 30px; height: 30px; flex: 0 0 30px; border-radius: 7px;
  background: var(--bg-sunk); border: 1px solid var(--line-soft);
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 14px; font-weight: 600; color: var(--ink-2);
}
.wb-shortcut-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-sc-add input:nth-child(1) { flex: 1 1 0; width: 0; }
.wb-sc-add input:nth-child(2) { flex: 1.8 1 0; width: 0; }

/* 设置项 */
.wb-theme-dot { width: 26px; height: 26px; box-shadow: inset 0 0 0 1px rgba(0,0,0,.08); border: 2px solid #fff; outline: 1px solid transparent; }
.wb-theme-dot.on { outline-color: var(--ink); border-color: #fff; }
.wb-theme-dot:hover { transform: none; }

/* 我的文件 */
.wb-file-actions .sm.on { border-color: var(--ink); color: var(--ink); background: var(--bg-sunk); }
.wb-crumb { border-bottom: 1px solid var(--line-soft); padding-bottom: 10px; margin-bottom: 0; }
.wb-crumb button.on { color: var(--ink); }
.wb-file-list { border: 0; border-radius: 0; min-height: 220px; }
.wb-file-row { padding: 3px 2px; min-height: 38px; border-bottom-color: var(--line-soft); }
.wb-file-row:hover { background: var(--surface-2); }
.wb-file-icon { color: var(--ink-4); display: inline-flex; align-items: center; }
.wb-file-icon.dir { color: var(--ink-2); }
.wb-file-name { font-size: 14px; color: var(--ink); }
.wb-file-note { font-style: normal; font-size: 12.5px; color: var(--ink-4); margin-left: 10px; }
.wb-file-size { font-size: 12px; font-family: var(--font-mono); color: var(--ink-4); margin-right: 8px; }
.wb-star-btn svg { color: #BDBAB0; }
.wb-star-btn.on svg { color: var(--accent); fill: var(--accent); }
.wb-act-link { font-size: 12.5px !important; color: var(--ink-4); opacity: .78; padding: 4px 6px !important; text-decoration: none; }
.wb-act-link:hover { color: var(--ink); background: var(--bg-muted) !important; opacity: 1; }
.wb-act-link.danger:hover { color: var(--err); background: var(--hot-soft) !important; }
.wb-root-path { background: transparent; border: 0; padding: 0; font-size: 12px; color: var(--ink-4); }

/* AI 与自动化 */
.wb-track-grid { gap: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.wb-track { border: 0; border-radius: 0; background: #FFFFFF; padding: 14px 18px; }
.wb-track-mcp { border: 0; border-left: 1px solid var(--line); background: #FCFCFA; }
.wb-track-title { font-size: 14.5px; font-weight: 600; color: var(--ink); margin-bottom: 6px; }
.wb-track p { font-size: 13.5px; color: var(--ink-3); line-height: 1.65; margin: 0 0 8px; }
.wb-track-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.wb-track-list li { font-size: 12.5px; color: var(--ink-3); line-height: 1.55; padding-left: 12px; position: relative; }
.wb-track-list li::before { content: ''; position: absolute; left: 0; top: 8px; width: 4px; height: 4px; border-radius: 50%; background: #BDBAB0; }
.wb-agent-desc { font-size: 13.5px; color: var(--ink-3); margin: 12px 0 10px; }
.wb-agent-desc strong { font-weight: 600; color: var(--ink-2); }
.wb-agent-actions { gap: 8px; margin-top: 4px; }
.wb-client-list { margin-top: 14px; border-top: 1px solid var(--line-soft); padding-top: 12px; display: block; }
.wb-client-col-label { font-size: 12px; color: var(--ink-4); margin-bottom: 8px; }
.wb-client-items { display: flex; flex-wrap: wrap; gap: 8px 20px; }
.wb-client-item { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--ink-4); background: transparent; border: 0; padding: 0; }
.wb-client-item em { font-style: normal; font-size: 12.5px; color: var(--ink-4); }
.wb-client-dot { width: 6px; height: 6px; border-radius: 50%; border: 1.5px solid #C8C6BE; background: transparent; display: inline-block; }
.wb-client-item.on { color: var(--ink); font-weight: 500; }
.wb-client-item.on em { color: var(--ok); font-weight: 500; }
.wb-client-item.on .wb-client-dot { background: var(--ok); border-color: var(--ok); }

.wb-prompt-single { margin-top: 14px; border-top: 1px solid var(--line-soft); padding-top: 12px; }
.wb-prompt-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 10px; }
.wb-prompt-tabs > button {
  border: 0; background: transparent; box-shadow: none; border-radius: 6px;
  font-size: 13px; padding: 6px 12px; color: var(--ink-3);
}
.wb-prompt-tabs > button:hover { background: var(--bg-sunk); color: var(--ink); }
.wb-prompt-tabs > button.on { background: var(--bg-sunk); color: var(--ink); font-weight: 600; }
.wb-prompt-tabs .wb-prompt-copy { margin-left: auto; background: transparent; border: 1px solid var(--line); color: var(--ink-2); font-weight: 500; font-size: 13px; }
.wb-prompt-tabs .wb-prompt-copy:hover { border-color: var(--ink-3); background: #fff; }
.wb-agent-prompt {
  font-family: var(--font-mono); font-size: 12.5px; line-height: 1.75;
  background: #FAFAF8; border: 1px solid var(--line); border-radius: 8px;
  padding: 12px 14px; color: var(--ink-2);
}
.wb-agent-steps {
  margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line-soft);
  display: flex; flex-wrap: wrap; gap: 4px 0; font-family: var(--font-sans);
}
.wb-agent-steps span { background: transparent !important; border: 0 !important; padding: 0 !important; border-radius: 0 !important; font-size: 12.5px !important; color: var(--ink-4) !important; font-family: var(--font-mono); }
.wb-agent-steps span + span::before { content: '/'; margin: 0 10px; color: #CFCFC7; font-family: var(--font-mono); }

@media (max-width: 1080px) {
  .wb-overview { grid-template-columns: repeat(2, 1fr); }
  .wb-ov-cell:nth-child(3) { border-left: 0; }
  .wb-ov-cell:nth-child(n+3) { border-top: 1px solid var(--line-soft); }
  .wb-track-grid { grid-template-columns: 1fr; }
  .wb-track-mcp { border-left: 0; border-top: 1px solid var(--line); }
}
@media (max-width: 860px) {
  .wb-grid { grid-template-columns: 1fr; }
  .wb-overview { grid-template-columns: 1fr; }
  .wb-ov-cell { border-left: 0; border-top: 1px solid var(--line-soft); }
  .wb-ov-cell:first-child { border-top: 0; }
}

/* ---------- 第二轮细节收口：组件级比例与对齐 ---------- */
/* 每日必做：左右卡片底边对齐，待办列表自动撑满 */
.wb-grid { align-items: stretch; }
.wb-card { display: flex; flex-direction: column; }
.wb-card-foot { margin-top: auto; padding-top: 12px; }
.wb-todo-list { flex: 1; }
.wb-todo-progress { height: 3px; background: #EFEEE8; border-radius: 2px; overflow: hidden; margin: 12px 0 2px; }
.wb-todo-progress > span { height: 100%; background: var(--ink); border-radius: 2px; }
.wb-todo-item { min-height: 38px; }
.wb-empty { color: var(--ink-4); font-size: 13px; }

/* 番茄钟：数字用等宽衬线感数字，分段按钮克制 */
.wb-pomo { font-variant-numeric: tabular-nums; letter-spacing: -.03em; font-weight: 600 !important; color: var(--ink) !important; font-size: 42px !important; margin: 4px 0 10px !important; }
.wb-pomo-presets, .wb-seg { background: #F3F2EC !important; border-radius: 8px !important; padding: 3px !important; gap: 2px !important; border: 0 !important; }
.wb-pomo-presets { display: flex !important; align-items: center; margin-bottom: 10px !important; }
.wb-pomo-presets .wb-card-hint { background: transparent !important; padding: 0 8px 0 10px !important; border: 0 !important; font-size: 12.5px !important; margin-left: auto; }
.wb-pomo-presets button, .wb-seg button {
  border: 0 !important; background: transparent !important; box-shadow: none !important;
  border-radius: 6px !important; color: var(--ink-3) !important; font-weight: 500 !important;
}
.wb-pomo-presets button.on, .wb-seg button.on {
  background: #FFFFFF !important; color: var(--ink) !important;
  box-shadow: 0 1px 2px rgba(0,0,0,.06) !important;
}
.wb-progress { height: 2px !important; background: #EFEEE8 !important; margin: 2px 0 12px !important; }
/* 喝水格：去掉边框小方块，改成极简刻度条 */
.wb-water-row { display: grid !important; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 6px !important; }
.wb-cup, .wb-cup:hover {
  height: 34px; border: 0 !important; border-radius: 5px !important;
  background: #F3F2EC !important; color: var(--ink-4) !important;
  font-size: 12.5px !important; font-family: var(--font-mono) !important;
  box-shadow: none !important; padding: 0 !important;
}
.wb-cup.full { background: #1E1E1B !important; color: #FFFFFF !important; }

/* 便签：色板圆点替代下拉框 */
.wb-note-add-row { margin-top: 10px; margin-bottom: 10px; }
.wb-swatches { display: flex; align-items: center; gap: 8px; }
.wb-swatch, .wb-swatch:hover {
  width: 22px; height: 22px; padding: 0 !important; border-radius: 50% !important;
  border: 1px solid #D6D4CA !important; box-shadow: none !important;
}
.wb-swatch.on { box-shadow: 0 0 0 2px #FFFFFF, 0 0 0 4px #1E1E1B !important; border-color: transparent !important; }
.wb-note-color-name { font-size: 12.5px; color: var(--ink-4); margin-left: 2px; }
.wb-note-submit { margin-left: auto; }
.wb-note { border: 1px solid var(--line-soft) !important; border-radius: 8px !important; padding: 11px 13px !important; }

/* 常用入口与能量站：字标块干净、徽章文字清晰可读 */
.wb-shortcut { border: 1px solid var(--line-soft) !important; background: #FCFBF9 !important; border-radius: 8px !important; padding: 9px 12px !important; }
.wb-shortcut-icon { width: 24px; height: 24px; border-radius: 5px; background: #EFEEE8; color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 600; flex: 0 0 24px; }
.wb-sc-add { gap: 8px !important; }
.wb-sc-add input:nth-child(1) { flex: 0 0 150px; width: 150px; min-width: 0; }
.wb-sc-add input:nth-child(2) { flex: 1 1 auto; min-width: 0; }
.wb-badge, .wb-badge.hit { opacity: 1 !important; background: #FCFBF9 !important; border: 1px solid var(--line-soft) !important; border-radius: 8px !important; padding: 9px 11px !important; }
.wb-badge-icon { font-size: 15px !important; filter: grayscale(1); opacity: .6; }
.wb-badge.hit .wb-badge-icon { filter: none; opacity: 1; }
.wb-badge strong { color: var(--ink-2) !important; font-size: 13px !important; }
.wb-badge small { color: var(--ink-4) !important; font-size: 12px !important; }
.wb-quote { border-left: 2px solid #D6D4CA !important; background: transparent !important; padding: 4px 0 4px 12px !important; }

/* 文件页：面包屑与搜索框单行排齐 */
.wb-crumb { display: flex !important; flex-wrap: nowrap !important; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; border-bottom: 1px solid var(--line-soft); padding-bottom: 10px; margin-bottom: 10px; background: transparent !important; }
.wb-crumb > div:first-child, .wb-crumb .wb-crumb-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-crumb button { white-space: nowrap; }
.wb-crumb-search { flex: 0 0 240px !important; width: 240px !important; margin-left: auto; display: flex; align-items: center; }
.wb-crumb-search input { width: 100% !important; height: 32px !important; min-height: 32px !important; font-size: 13px !important; }
.wb-file-list { flex: 1; min-height: 240px !important; }
.wb-file-row { min-height: 38px; }
.wb-root-path { font-size: 12px; color: var(--ink-4); background: transparent !important; border: 0 !important; padding: 0 !important; }

/* 装饰设置：标签固定宽 + 输入框对齐，不再一长一短 */
.wb-setting-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 28px; }
.wb-setting-grid label { display: flex !important; align-items: center; gap: 12px; font-size: 13.5px !important; color: var(--ink-3); white-space: nowrap; }
.wb-setting-grid label input { flex: 1 1 0 !important; width: auto !important; min-width: 0 !important; height: 34px !important; }
.wb-setting-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 13.5px; }
.wb-setting-row > span:first-child { min-width: 60px; color: var(--ink-3); }

/* AI 区：收紧纵向留白，整区稳定放进一屏 */
.wb-agent { gap: 10px !important; }
.wb-track-grid { margin-top: 0 !important; }
.wb-track { padding: 12px 14px !important; }
.wb-track li, .wb-track ul li { font-size: 12.5px !important; line-height: 1.55 !important; }
.wb-track ul { margin: 6px 0 0 !important; padding-left: 16px !important; }
.wb-agent-desc { margin: 0 !important; font-size: 12.5px !important; }
.wb-client-items { display: flex; flex-wrap: wrap; gap: 4px 14px !important; }
.wb-client-item { background: transparent !important; border: 0 !important; padding: 0 !important; font-size: 12.5px !important; color: var(--ink-3) !important; }
.wb-client-item em { color: var(--ink-4) !important; font-size: 12px !important; margin-left: 4px; font-style: normal; }
.wb-client-col-label { font-size: 12px !important; color: var(--ink-4) !important; }
.wb-prompt-tabs { display: flex; align-items: center; background: transparent !important; border: 0 !important; border-bottom: 1px solid var(--line) !important; border-radius: 0 !important; padding: 0 !important; gap: 18px !important; margin-bottom: 8px !important; }
.wb-prompt-tabs button:not(.wb-prompt-copy) {
  font-size: 13px !important; height: 32px !important; padding: 0 1px 8px !important;
  background: transparent !important; border: 0 !important; border-bottom: 2px solid transparent !important;
  border-radius: 0 !important; box-shadow: none !important; color: var(--ink-4) !important; margin-bottom: -1px;
}
.wb-prompt-tabs button.on:not(.wb-prompt-copy) { color: var(--ink) !important; border-bottom-color: var(--accent) !important; font-weight: 600 !important; }
.wb-prompt-tabs .wb-prompt-copy { margin-left: auto !important; height: 28px !important; padding: 0 11px !important; font-size: 12.5px !important; background: #1E1E1B !important; border-color: #1E1E1B !important; color: #FFFFFF !important; border-radius: 6px !important; box-shadow: none !important; }
.wb-agent-prompt { font-size: 13px !important; line-height: 1.6 !important; padding: 10px 12px !important; background: #FAF9F6 !important; border: 1px solid var(--line-soft) !important; border-radius: 8px !important; }
.wb-agent-steps { padding-top: 8px !important; border-top: 0 !important; margin-top: 0 !important; }

/* 根治标签栏 1px 纵向溢出触发的迷你竖滚动条 */
.wb-section-nav {
  border-bottom: 0 !important;
  box-shadow: inset 0 -1px 0 var(--line) !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scrollbar-width: none !important;
}
.wb-section-nav::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
.wb-section-nav button, .wb-section-nav button.on { margin-bottom: 0 !important; }
.wb-crumb-count { order: 2; margin-left: 10px; margin-right: auto; font-size: 12px; color: var(--ink-4); font-variant-numeric: tabular-nums; white-space: nowrap; }
.wb-crumb > button { order: 1; font-weight: 600; color: var(--ink-3); padding-left: 0; }
.wb-crumb > button:hover { color: var(--ink); background: transparent !important; }
.wb-crumb-search { order: 3; margin-left: 0 !important; }

/* ---------- 实用办公功能样式（Signal 纸面风） ---------- */
.wb-ov-click { cursor: pointer; transition: background .15s; }
.wb-ov-click:hover { background: var(--bg-sunk); }
.wb-ov-num.num-err { color: var(--err); }

.wb-todo-add-row { flex-wrap: wrap; gap: 7px !important; }
.wb-todo-add-row > input:first-child { flex: 1 1 150px !important; min-width: 0 !important; }
.wb-add-due { width: 136px !important; flex: 0 0 136px !important; min-width: 0 !important; font-size: 12.5px !important; padding: 0 8px !important; }

.wb-todo-item { gap: 8px !important; }
.wb-todo-due {
  flex: 0 0 130px; width: 130px; min-width: 0; height: 26px; padding: 0 6px;
  font-size: 12px; border: 1px solid transparent; border-radius: 5px;
  background: transparent; color: var(--ink-4); box-shadow: none !important; cursor: pointer;
}
.wb-todo-due:hover { border-color: var(--line-strong); background: #FFFFFF; }
.wb-todo-due.set { background: var(--bg-sunk); color: var(--ink-2); }
.wb-todo-due.today { border-color: rgba(138, 106, 36, .45); background: var(--amber-soft); color: var(--amber-ink); font-weight: 600; }
.wb-todo-due.overdue { border-color: rgba(201, 59, 34, .4); background: var(--hot-soft); color: var(--err); font-weight: 600; }
.wb-todo-del { opacity: .35; }

.wb-due-list { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.wb-due-list li { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13px; }
.wb-due-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-2); }
.wb-due-tag { flex-shrink: 0; font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.wb-due-tag.today { color: var(--amber-ink); font-weight: 600; }
.wb-due-tag.overdue { color: var(--err); font-weight: 600; }
.wb-due-empty { margin: 2px 0 4px; font-size: 12.5px; line-height: 1.75; color: var(--ink-4); }

.wb-shortcuts-card .wb-shortcuts { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; margin-bottom: 14px; }

/* 办公小工具箱 */
.wb-otools { min-width: 0; }
.wb-tool-pane { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.wb-tool-opts { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; font-size: 12.5px; color: var(--ink-3); }
.wb-tool-opts label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-size: 12.5px; color: var(--ink-3); white-space: nowrap; }
.wb-tool-opts input[type="checkbox"] { width: 14px; height: 14px; margin: 0; }
.wb-tool-opts select { height: 30px; width: auto; min-width: 112px; padding: 0 8px; font-size: 12.5px; border-radius: 6px; border-color: var(--line-strong); }
.wb-tool-opts .wb-link { margin-left: auto; }
.wb-tool-opts .wb-link + .wb-link { margin-left: 0; }
.wb-tool-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.wb-tool-cols .wb-note-input { margin: 0; font-size: 13px; line-height: 1.7; min-height: 150px; resize: vertical; }
.wb-output { background: #FCFBF9 !important; color: var(--ink) !important; }

.wb-count-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.wb-count-cell { background: var(--surface-2); border: 1px solid var(--line-soft); border-radius: 7px; padding: 10px 10px 8px; }
.wb-count-num { font-size: 22px; font-weight: 650; color: var(--ink); font-variant-numeric: tabular-nums; line-height: 1.2; letter-spacing: -.02em; }
.wb-count-num small { font-size: 12px; font-weight: 400; color: var(--ink-4); margin-left: 3px; }
.wb-count-label { margin-top: 4px; font-size: 12px; color: var(--ink-4); }

.wb-money-input { width: 100%; height: 42px !important; padding: 0 12px !important; font-size: 16px !important; font-weight: 600; font-variant-numeric: tabular-nums; border-color: var(--line-strong) !important; background: #FFFFFF !important; }
.wb-money-quick { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--ink-4); }
.wb-money-quick button { border: 1px solid var(--line); background: var(--surface-2); border-radius: 5px; padding: 2px 8px; font-size: 12px; color: var(--ink-3); box-shadow: none; }
.wb-money-quick button:hover { border-color: var(--ink-4); color: var(--ink); box-shadow: none; }
.wb-rmb-box { min-height: 112px; border: 1px solid var(--line); background: var(--surface-2); border-radius: 8px; padding: 14px 16px; display: flex; flex-direction: column; justify-content: center; gap: 7px; }
.wb-rmb-label { font-size: 12px; color: var(--ink-4); }
.wb-rmb-upper { font-size: 21px; font-weight: 700; color: var(--ink); line-height: 1.45; letter-spacing: .04em; word-break: break-word; }
.wb-rmb-normal { font-size: 13px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.wb-rmb-placeholder { font-size: 13px; color: var(--ink-4); line-height: 1.7; }

.wb-date-seg { align-self: flex-start; background: var(--bg-sunk); padding: 3px; border-radius: 7px; display: inline-flex; gap: 2px; }
.wb-date-seg button { border: 0; background: transparent; box-shadow: none; padding: 5px 12px; border-radius: 5px; font-size: 12.5px; color: var(--ink-3); }
.wb-date-seg button.on { background: #FFFFFF; color: var(--ink); font-weight: 600; }
.wb-date-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.wb-date-grid label { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: var(--ink-3); }
.wb-date-grid input { height: 36px; padding: 0 10px; font-size: 13.5px; border: 1px solid var(--line-strong); border-radius: 6px; background: #FFFFFF; width: 100%; min-width: 0; }
.wb-date-result { background: var(--surface-2); border: 1px solid var(--line); border-radius: 8px; padding: 16px; }
.wb-date-text { font-size: 20px; font-weight: 700; color: var(--ink); letter-spacing: -.01em; font-variant-numeric: tabular-nums; }
.wb-date-sub { margin-top: 6px; font-size: 13px; color: var(--ink-4); }

@media (max-width: 760px) {
  .wb-tool-cols { grid-template-columns: 1fr; }
  .wb-date-grid { grid-template-columns: 1fr; }
  .wb-todo-due { flex-basis: 104px; width: 104px; }
}
</style>

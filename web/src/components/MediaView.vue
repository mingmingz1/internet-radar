<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { api, watchJob } from '../api.js';
import MovieView from './MovieView.vue';

const toast = inject('toast');
const bump = inject('bump');

// media = 综合搜索（PeerTube/音频/图片）；movie = 影视专区（公共领域长片）
const mode = ref('media');
const kw = ref('');
const searching = ref(false);
const results = ref([]);
const searched = ref(false);
const sourceHint = ref('');
const okSources = ref([]);
const aiReview = ref(null);
const wants = ref('');
const useAi = ref(true);
// 来源筛选：默认全选。用户想只搜某个源（比如只搜 NASA 影像）时能缩小范围。
// 空数组 = 全部源，与后端约定一致。
const pickedSources = ref([]);
const library = ref([]);
const mediaRoot = ref('');
const sources = ref([]);
const activeKind = ref('all');

/**
 * 示例搜索词。演示时不用现想关键词——点一下就有结果。
 * 选词依据：英文（中文在多数源命中率低）、且在多个源上实测有内容。
 */
const demoQueries = ['apollo', 'monet', 'chaplin', 'classical', 'nature'];

const downloading = ref(null);
const dlProgress = ref(0);
const dlInfo = ref({ bytes: 0, totalBytes: 0, speed: 0, etaSec: 0 });
const dlMsg = ref('');

const filtered = computed(function () {
  if (activeKind.value === 'all') return results.value;
  return results.value.filter(function (r) { return r.kind === activeKind.value; });
});

const kinds = [
  { id: 'all', label: '全部' },
  { id: 'video', label: '视频' },
  { id: 'audio', label: '音频' },
  { id: 'image', label: '图片' }
];

function fmtSize(n) {
  if (!n) return '—';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtDur(s) {
  if (!s) return '';
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m + ':' + String(sec).padStart(2, '0');
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function toggleSource(id) {
  const i = pickedSources.value.indexOf(id);
  if (i === -1) pickedSources.value.push(id);
  else pickedSources.value.splice(i, 1);
}

async function doSearch() {
  const q = kw.value.trim();
  if (!q || searching.value) return;
  searching.value = true;
  searched.value = true;
  results.value = [];
  try {
    const r = await api.mediaSearch(q, {
      wants: wants.value.trim(),
      noAi: !useAi.value,
      sources: pickedSources.value.length ? pickedSources.value : undefined
    });
    results.value = r.items || [];
    sourceHint.value = r.hint || '';
    okSources.value = r.okSources || [];
    aiReview.value = r.aiReview || null;
    if (!results.value.length) toast('没有找到相关媒体，换个词试试', 'err');
  } catch (e) {
    toast('搜索失败：' + e.message, 'err');
  } finally {
    searching.value = false;
  }
}

async function loadLibrary() {
  try {
    const r = await api.mediaLibrary();
    library.value = r.items || [];
    mediaRoot.value = r.mediaRoot || '';
    bump();
  } catch (e) { /* 忽略 */ }
}

async function loadSources() {
  try {
    const r = await api.mediaSources();
    sources.value = r.sources || [];
    mediaRoot.value = r.mediaRoot || mediaRoot.value;
  } catch (e) { /* 忽略 */ }
}

function startDownload(item) {
  if (downloading.value) { toast('已有下载在进行', 'err'); return; }
  downloading.value = item.id;
  dlProgress.value = 0;
  dlInfo.value = { bytes: 0, totalBytes: 0, speed: 0, etaSec: 0 };
  dlMsg.value = '准备中…';
  api.mediaDownload(item).then(function (r) {
    watchJob(r.jobId, function (e) {
      if (typeof e.percent === 'number') dlProgress.value = e.percent;
      if (e.phase === 'download') {
        dlInfo.value = { bytes: e.bytes || 0, totalBytes: e.totalBytes || 0, speed: e.speed || 0, etaSec: e.etaSec || 0 };
      }
      if (e.message) dlMsg.value = e.message;
    }, function (res) {
      downloading.value = null;
      if (res && res.ok) {
        toast('下载完成', 'ok');
        loadLibrary();
      } else {
        toast('下载失败：' + ((res && res.error) || '未知错误'), 'err');
      }
    });
  }).catch(function (e) {
    downloading.value = null;
    toast(e.message, 'err');
  });
}

async function play(item) {
  try {
    await api.mediaPlay(item.id);
    toast('已用系统播放器打开', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

async function removeItem(item) {
  try {
    await api.mediaRemove(item.id);
    toast('已删除', 'ok');
    loadLibrary();
  } catch (e) { toast(e.message, 'err'); }
}

async function revealRoot() {
  try { await api.reveal(mediaRoot.value); } catch (e) { toast(e.message, 'err'); }
}

onMounted(function () {
  loadLibrary();
  loadSources();
});
</script>

<template>
  <section>
    <div class="view-switch" style="margin-bottom:14px">
      <button class="chip" :class="{ on: mode === 'media' }" @click="mode = 'media'">综合搜索</button>
      <button class="chip" :class="{ on: mode === 'movie' }" @click="mode = 'movie'">影视专区</button>
    </div>

    <MovieView v-if="mode === 'movie'" />

    <template v-if="mode === 'media'">
    <div class="media-search">
      <input
        v-model="kw"
        class="media-input"
        aria-label="搜索公开版权影视、音乐、图片"
        placeholder="搜索公开版权影视 / 音乐 / 图片… 例如 卓别林、古典乐、NASA"
        @keydown.enter="doSearch"
      />
      <button class="primary" :disabled="searching || !kw.trim()" @click="doSearch">
        {{ searching ? '搜索中…' : '搜索' }}
      </button>
    </div>

    <!-- 示例词：演示时不用现想关键词，点一下就能出结果。
         这些词都实测过在至少两个源上有内容。 -->
    <div class="media-suggest" aria-label="搜索示例">
      <span class="media-suggest-label">试试</span>
      <button
        v-for="s in demoQueries"
        :key="s"
        class="chip src-chip"
        @click="kw = s; doSearch()"
      >{{ s }}</button>
    </div>

    <div class="media-extra">
      <label class="ai-toggle">
        <input type="checkbox" v-model="useAi" />
        <span>让云端模型帮我审一遍</span>
      </label>
      <input
        v-if="useAi"
        v-model="wants"
        class="wants-input"
        aria-label="想要什么样的内容"
        placeholder="想要什么样的？（可选）例如：想看高质量自然纪录片，不要教程"
        @keydown.enter="doSearch"
      />
    </div>

    <!-- 来源筛选：6 个源默认全搜。想只搜某类（如只要 NASA 影像 / 只听有声书）时点一下。 -->
    <div v-if="sources.length" class="src-filter" role="group" aria-label="限定搜索来源">
      <span class="src-filter-label">来源</span>
      <button
        v-for="s in sources"
        :key="s.id"
        class="chip src-chip"
        :class="{ on: pickedSources.includes(s.id) }"
        :aria-pressed="pickedSources.includes(s.id)"
        :title="s.desc"
        @click="toggleSource(s.id)"
      >{{ s.name }}</button>
      <span v-if="pickedSources.length" class="src-filter-hint">
        已选 {{ pickedSources.length }} 个，再点一次取消
      </span>
      <span v-else class="src-filter-hint">未选 = 搜全部来源</span>
    </div>

    <div class="media-hint">
      只索引 <b>公共领域 / CC 授权</b> 的公开资源，不含盗版内容。
      来源：
      <span v-for="s in sources" :key="s.id" class="media-src-tag" :title="s.desc">{{ s.name }}</span>
    </div>

    <div v-if="searching" class="empty" style="padding:40px">
      <div class="empty-sub">正在从多个公开源检索，约 10-30 秒…</div>
    </div>

    <div v-else-if="sourceHint" class="source-hint">{{ sourceHint }}</div>

    <div v-if="aiReview" class="ai-review">
      <div class="ar-head">
        <span class="ar-badge">AI 审核</span>
        <span class="ar-summary">{{ aiReview.summary }}</span>
      </div>
    </div>

    <template v-else-if="searched">
      <div class="chips" style="margin-bottom:14px">
        <button
          v-for="k in kinds"
          :key="k.id"
          class="chip"
          :class="{ on: activeKind === k.id }"
          @click="activeKind = k.id"
        >{{ k.label }}</button>
        <span v-if="okSources.length" class="hint" style="margin-left:auto">
          共 {{ filtered.length }} 条 · 来源：{{ okSources.join(' / ') }}
        </span>
        <span v-else class="hint" style="margin-left:auto">共 {{ filtered.length }} 条</span>
      </div>

      <div v-if="!filtered.length" class="empty">
        <div class="empty-icon">🎬</div>
        <div class="empty-title">没有找到结果</div>
        <div class="empty-sub">试试更通用的词，如 music / nature / history</div>
      </div>

      <div class="media-grid">
        <div v-for="item in filtered" :key="item.id" class="media-card">
          <div class="mc-thumb">
            <img v-if="item.thumbnail" :src="item.thumbnail" :alt="item.title || '缩略图'" loading="lazy" @error="$event.target.style.display='none'" />
            <span v-else class="mc-ph">{{ item.kind === 'audio' ? '🎵' : (item.kind === 'image' ? '🖼' : '🎬') }}</span>
            <span v-if="item.duration" class="mc-dur">{{ fmtDur(item.duration) }}</span>
          </div>
          <div class="mc-body">
            <h4>{{ item.title }}</h4>
            <p v-if="item.description">{{ item.description }}</p>
            <div class="mc-meta">
              <span class="tag">{{ item.sourceName }}</span>
              <span v-if="item.licence" class="tag">{{ item.licence }}</span>
              <span v-if="item.author" class="mc-author">{{ item.author }}</span>
            </div>
            <div v-if="item.aiWhy" class="mc-why">
              <span class="mc-score">{{ item.aiScore }}</span>{{ item.aiWhy }}
            </div>
            <div class="mc-actions">
              <button class="sm primary" :disabled="!!downloading" @click="startDownload(item)">
                {{ downloading === item.id ? '下载中…' : '下载' }}
              </button>
              <a v-if="item.watchUrl" :href="item.watchUrl" target="_blank" rel="noopener" class="sm ghost mc-link">查看来源</a>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div v-if="downloading" class="dl-box">
      <div class="dl-top">
        <div class="dl-pct">{{ dlProgress }}<small>%</small></div>
        <div class="dl-nums">
          <div class="dl-line">{{ fmtSize(dlInfo.bytes) }} / {{ fmtSize(dlInfo.totalBytes) }}</div>
          <div class="dl-sub">
            <span class="dl-speed">{{ dlInfo.speed ? (dlInfo.speed / 1048576).toFixed(1) + ' MB/s' : '—' }}</span>
            <span class="dl-eta">{{ dlInfo.etaSec ? '剩余 ' + Math.ceil(dlInfo.etaSec / 60) + ' 分' : '' }}</span>
          </div>
        </div>
      </div>
      <div class="progress dl-bar"><i :style="{ transform: 'scaleX(' + ((dlProgress || 0) / 100) + ')' }"></i></div>
      <div class="dl-phase">{{ dlMsg }}</div>
    </div>

    <div class="panel" style="margin-top:24px">
      <div class="trend-head">
        <h2>本地媒体库</h2>
        <span class="badge">{{ library.length }} 个</span>
        <div class="spacer"></div>
        <button class="chip" @click="loadLibrary">刷新</button>
        <button v-if="mediaRoot" class="chip" @click="revealRoot">打开目录</button>
      </div>
      <div v-if="mediaRoot" class="hint" style="margin:-6px 0 12px;font-family:var(--font-mono);font-size:11.5px">{{ mediaRoot }}</div>

      <div v-if="!library.length" class="empty" style="padding:34px">
        <div class="empty-sub">还没有下载任何媒体</div>
      </div>

      <div v-else class="media-grid">
        <div v-for="item in library" :key="item.id" class="media-card lib">
          <div class="mc-thumb lib-thumb">
            <span class="mc-ph">{{ item.kind === 'audio' ? '🎵' : (item.kind === 'image' ? '🖼' : '🎬') }}</span>
          </div>
          <div class="mc-body">
            <h4>{{ item.title }}</h4>
            <div class="mc-meta">
              <span class="tag">{{ item.sourceName }}</span>
              <span class="tag">{{ fmtSize(item.size) }}</span>
              <span v-if="item.licence" class="tag">{{ item.licence }}</span>
            </div>
            <div class="mc-actions">
              <button class="sm run-btn" @click="play(item)">▶ 播放</button>
              <button class="sm ghost" @click="removeItem(item)">删除</button>
            </div>
          </div>
        </div>
      </div>
    </div>
    </template>
  </section>
</template>

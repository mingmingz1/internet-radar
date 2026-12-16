<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api.js';

const toast = inject('toast');
const kw = ref('');
const loading = ref(false);
const searched = ref(false);
const movies = ref([]);
const collections = ref([]);
const activeColl = ref('');
const sortBy = ref('popular');
const hint = ref('');

// 文件选择弹窗
const detail = ref(null);
const filesLoading = ref(false);

// 下载
const downloading = ref(null);
const dlPct = ref(0);
const dlMsg = ref('');

function fmtSize(n) {
  if (!n) return '—';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(0) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtNum(n) {
  if (!n) return '';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(0) + 'K';
  return String(n);
}

async function loadCollections() {
  try {
    const r = await api.movieCollections();
    collections.value = r.collections || [];
  } catch (e) { /* 忽略 */ }
}

async function doSearch() {
  if (loading.value) return;
  loading.value = true;
  searched.value = true;
  movies.value = [];
  hint.value = '';
  try {
    const r = await api.movieSearch(kw.value.trim(), {
      collections: activeColl.value || '',
      sort: sortBy.value
    });
    movies.value = r.items || [];
    hint.value = r.hint || '';
  } catch (e) {
    toast('检索失败：' + e.message, 'err');
  } finally {
    loading.value = false;
  }
}

function pickCollection(id) {
  activeColl.value = activeColl.value === id ? '' : id;
  doSearch();
}

async function openDetail(m) {
  detail.value = { movie: m, files: [], allQualities: [] };
  filesLoading.value = true;
  try {
    const r = await api.movieFiles(m.externalId);
    detail.value = { movie: m, title: r.title || m.title, files: r.files || [], allQualities: r.allQualities || [], desc: r.description || m.description };
  } catch (e) {
    toast('取文件清单失败：' + e.message, 'err');
  } finally {
    filesLoading.value = false;
  }
}

function downloadFile(movie, file) {
  if (downloading.value) { toast('已有下载在进行', 'err'); return; }
  const item = Object.assign({}, movie, {
    source: 'archive-films',
    preferFile: file.name,
    title: movie.title + ' [' + file.quality + ']'
  });
  downloading.value = file.name;
  dlPct.value = 0;
  dlMsg.value = '准备中…';
  api.mediaDownload(item).then(function (r) {
    api.watchJob ? null : null;
    // 复用全局 watchJob 需要从 api 导入，这里用轮询
    const timer = setInterval(async function () {
      try {
        const j = await api.jobDetail(r.jobId);
        const evs = j.events || [];
        const last = evs[evs.length - 1];
        if (last) {
          if (typeof last.percent === 'number') dlPct.value = last.percent;
          if (last.message) dlMsg.value = last.message;
        }
        if (j.status !== 'running') {
          clearInterval(timer);
          downloading.value = null;
          if (j.status === 'done') toast('下载完成：' + (j.result && j.result.file || ''), 'ok');
          else toast('下载失败：' + (j.error || '未知'), 'err');
        }
      } catch (e) { clearInterval(timer); downloading.value = null; }
    }, 1000);
  }).catch(function (e) {
    downloading.value = null;
    toast(e.message, 'err');
  });
}

onMounted(loadCollections);
</script>

<template>
  <section>
    <div class="media-search">
      <input
        v-model="kw"
        class="media-input"
        aria-label="搜索公共领域电影、电视剧"
        placeholder="搜索公共领域电影/电视剧… 例如 chaplin、horror、sci-fi、noir"
        @keydown.enter="doSearch"
      />
      <button class="primary" :disabled="loading" @click="doSearch">
        {{ loading ? '检索中…' : '检索影视' }}
      </button>
    </div>

    <div class="movie-colls">
      <button
        v-for="c in collections"
        :key="c.id"
        class="chip"
        :class="{ on: activeColl === c.id }"
        @click="pickCollection(c.id)"
        :title="c.desc"
      >{{ c.name }} <span class="coll-count">{{ fmtNum(c.count) }}</span></button>
    </div>

    <div class="media-hint">
      片源全部来自 <b>Internet Archive 的公共领域合集</b>（版权过期的老片），可合法下载与观看。
      想看最新院线片，请用正规平台（爱奇艺/腾讯/Netflix 等）。
    </div>

    <div v-if="hint" class="source-hint">{{ hint }}</div>

    <div v-if="loading" class="empty" style="padding:40px">
      <div class="empty-sub">正在检索公共领域影视库…</div>
    </div>

    <template v-else-if="searched && movies.length">
      <div class="toolbar" style="margin-bottom:12px">
        <span class="hint">{{ movies.length }} 部 · 按</span>
        <select v-model="sortBy" class="sort-select" @change="doSearch">
          <option value="popular">热度</option>
          <option value="recent">最新</option>
          <option value="title">片名</option>
        </select>
      </div>

      <div class="media-grid">
        <div v-for="m in movies" :key="m.id" class="media-card">
          <div class="mc-thumb">
            <img v-if="m.thumbnail" :src="m.thumbnail" :alt="m.title || '封面'" loading="lazy" @error="$event.target.style.display='none'" />
            <span v-else class="mc-ph">🎬</span>
            <span v-if="m.year" class="mc-dur">{{ m.year }}</span>
          </div>
          <div class="mc-body">
            <h4>{{ m.title }}</h4>
            <p v-if="m.creator" class="mc-author">导演/出品：{{ m.creator }}</p>
            <div class="mc-meta">
              <span class="tag">{{ m.licence }}</span>
              <span v-if="m.downloads" class="tag">{{ fmtNum(m.downloads) }} 次播放</span>
            </div>
            <div class="mc-actions">
              <button class="sm primary" @click="openDetail(m)">选集/画质</button>
              <a :href="m.watchUrl" target="_blank" rel="noopener" class="sm ghost mc-link">原始页面</a>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div v-else-if="searched" class="empty">
      <div class="empty-icon">🎬</div>
      <div class="empty-title">没有找到</div>
      <div class="empty-sub">公共领域影视以老片为主，试试 chaplin / horror / sci-fi / western</div>
    </div>

    <div v-if="downloading" class="dl-box">
      <div class="dl-top">
        <div class="dl-pct">{{ dlPct }}<small>%</small></div>
        <div class="dl-nums"><div class="dl-line">{{ dlMsg }}</div></div>
      </div>
      <div class="progress dl-bar"><i :style="{ transform: 'scaleX(' + ((dlPct || 0) / 100) + ')' }"></i></div>
    </div>

    <div v-if="detail" class="modal-mask" role="dialog" aria-modal="true" @click.self="detail = null">
      <div class="modal" style="max-width:620px">
        <h3>{{ detail.title || detail.movie.title }}</h3>
        <p class="hint" style="margin:0 0 14px">
          {{ detail.movie.year }} · {{ detail.movie.licence }}
          <span v-if="detail.allQualities && detail.allQualities.length"> · 可选画质：{{ detail.allQualities.join(' / ') }}</span>
        </p>
        <p v-if="detail.desc" class="hint" style="margin-bottom:14px;line-height:1.7">{{ detail.desc }}</p>

        <div v-if="filesLoading" class="empty" style="padding:20px">读取文件清单…</div>
        <div v-else-if="!detail.files.length" class="empty" style="padding:20px">
          <div class="empty-sub">这个条目没有可直接下载的视频文件</div>
        </div>
        <div v-else class="file-list">
          <div v-for="f in detail.files" :key="f.name" class="file-row">
            <span class="file-q" :class="'q-' + f.qualityRank">{{ f.quality }}</span>
            <span class="file-name" :title="f.name">{{ f.name }}</span>
            <span class="file-size">{{ fmtSize(f.size) }}</span>
            <button class="sm primary" :disabled="!!downloading" @click="downloadFile(detail.movie, f)">下载</button>
          </div>
        </div>

        <div class="actions">
          <button @click="detail = null">关闭</button>
        </div>
      </div>
    </div>
  </section>
</template>

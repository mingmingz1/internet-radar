<script setup>
import { ref, computed, watch, onMounted, inject } from 'vue';
import { api } from '../api.js';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');
const bump = inject('bump');
const rows = ref([]);
const loading = ref(false);
const pending = ref(null);
const keyword = ref('');

const filtered = computed(function () {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return rows.value;
  return rows.value.filter(function (r) {
    return (r.fullName + ' ' + r.name + ' ' + r.dir).toLowerCase().indexOf(kw) !== -1;
  });
});

async function load() {
  loading.value = true;
  try {
    const r = await api.installed();
    rows.value = r.installs || [];
  } catch (e) { toast(e.message, 'err'); }
  finally { loading.value = false; }
}

function ago(ms) {
  if (!ms) return '';
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return Math.floor(s / 86400) + ' 天前';
}

async function runTool(r) {
  try {
    const res = await api.run(r.fullName);
    toast('已启动：' + (res.launched || r.name), 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

const typeLabel = {
  binary: '可执行', cli: '命令行', node: 'Node', python: 'Python',
  rust: 'Rust', go: 'Go', java: 'Java', mcp: 'MCP', docs: '文档', unknown: '未知'
};

async function openDir(dir) {
  try { await api.reveal(dir); toast('已在资源管理器中打开', 'ok'); }
  catch (e) { toast(e.message, 'err'); }
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制路径', 'ok'); }
  catch (e) { toast('复制失败', 'err'); }
}
async function doRemove() {
  if (!pending.value) return;
  try {
    await api.uninstall(pending.value.fullName);
    toast('已卸载 ' + pending.value.fullName, 'ok');
    pending.value = null;
    bump();
    await load();
  } catch (e) { toast(e.message, 'err'); }
}

watch(function () { return props.refreshKey; }, load);
onMounted(load);
</script>

<template>
  <section>
    <div class="toolbar">
      <h2 style="margin:0;font-size:16px">已安装工具</h2>
      <span class="badge ok">{{ rows.length }} 个</span>
      <div class="grow"><input v-model="keyword" aria-label="搜索已安装的工具" placeholder="搜索已安装的工具…" /></div>
      <button @click="load">刷新</button>
    </div>

    <div v-if="loading" class="empty"><div class="empty-sub">加载中…</div></div>

    <div v-else-if="!rows.length" class="empty">
      <div class="empty-icon">◇</div>
      <div class="empty-title">还没有安装任何工具</div>
      <div class="empty-sub">到「今日雷达」里挑一个开源项目，点「一键安装」</div>
    </div>

    <div v-else-if="!filtered.length" class="empty">
      <div class="empty-icon">∅</div>
      <div class="empty-title">没有匹配的工具</div>
    </div>

    <div v-else class="inst-grid">
      <div v-for="r in filtered" :key="r.fullName" class="inst-card">
        <div class="inst-head">
          <div class="inst-name">{{ r.name }}</div>
          <span class="badge" :class="r.strategy === 'release' ? 'ok' : 'accent'">
            {{ r.strategy === 'release' ? '二进制' : '源码' }}
          </span>
        </div>
        <div class="inst-repo">{{ r.fullName }}</div>
        <div class="inst-path" :title="r.dir">{{ r.dir }}</div>
        <div class="inst-meta">
          <span v-if="r.tag" class="tag">{{ r.tag }}</span>
          <span v-if="r.project" class="tag type-tag" :class="'t-' + r.project.type">{{ r.project.label }}</span>
          <span>{{ ago(r.installedAt) }}</span>
        </div>

        <div v-if="r.project && r.project.hint" class="guide" :class="'g-' + r.project.type">
          <div class="guide-line">{{ r.project.hint }}</div>
          <div v-if="r.project.detail" class="guide-detail">{{ r.project.detail }}</div>
          <div v-if="r.project.command" class="guide-cmd">
            <code>{{ r.project.command }}</code>
            <button class="sm ghost" @click="copy(r.project.command)">复制</button>
          </div>
        </div>
        <div class="inst-actions">
          <button
            v-if="r.runnable"
            class="run-btn sm"
            :title="'运行 ' + (r.entry || '')"
            @click="runTool(r)"
          >▶ 运行</button>
          <button class="sm" @click="openDir(r.dir)">打开目录</button>
          <button class="sm ghost" @click="copy(r.dir)">复制</button>
          <button class="sm danger" @click="pending = r">卸载</button>
        </div>
      </div>
    </div>

    <div v-if="pending" class="modal-mask" role="dialog" aria-modal="true" aria-labelledby="uninstall-title" @click.self="pending = null">
      <div class="modal">
        <h3 id="uninstall-title">确认卸载</h3>
        <p style="color:var(--muted);font-size:13px">
          将删除目录：<br />
          <span style="font-family:ui-monospace;word-break:break-all">{{ pending.dir }}</span>
        </p>
        <p style="color:var(--err);font-size:13px">此操作不可恢复。</p>
        <div class="actions">
          <button @click="pending = null">取消</button>
          <button class="danger" @click="doRemove">确认卸载</button>
        </div>
      </div>
    </div>
  </section>
</template>

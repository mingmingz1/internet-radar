<script setup>
import { ref, computed, watch, onMounted, inject } from 'vue';
import { api } from '../api.js';
import AppIcon from './AppIcon.vue';

const props = defineProps({ refreshKey: { type: Number, default: 0 } });
const toast = inject('toast');
const bump = inject('bump');
const rows = ref([]);
const loading = ref(false);
const pending = ref(null);
const keyword = ref('');
const shortcutFor = ref(null);
const shortcutDir = ref('');
const shortcutBusy = ref(false);

function openShortcutDialog(r) {
  shortcutFor.value = r;
  shortcutDir.value = localStorage.getItem('radar.shortcutDir') || '';
  shortcutBusy.value = false;
}

async function browseShortcutDir() {
  try {
    const res = await api.pickDir(shortcutDir.value || (shortcutFor.value && shortcutFor.value.dir) || '');
    const picked = res && (res.path || res.dir);
    if (res && res.ok && picked) shortcutDir.value = picked;
  } catch (e) { toast(e.message, 'err'); }
}

async function pickDesktopShortcut() {
  try {
    const r = await api.pickDir('desktop');
    if (r && r.ok && r.path) shortcutDir.value = r.path;
  } catch (e) { await browseShortcutDir(); }
}

async function doCreateShortcut() {
  if (!shortcutFor.value || !shortcutDir.value.trim() || shortcutBusy.value) return;
  shortcutBusy.value = true;
  try {
    const res = await api.createShortcut(shortcutFor.value.fullName, shortcutDir.value.trim());
    localStorage.setItem('radar.shortcutDir', shortcutDir.value.trim());
    toast('已创建：' + res.name, 'ok');
    shortcutFor.value = null;
  } catch (e) { toast(e.message, 'err'); }
  finally { shortcutBusy.value = false; }
}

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
    <div class="page-head">
      <div class="page-head-main">
        <h2>已安装工具</h2>
        <p class="page-head-sub">一键安装到本地的开源项目，共 {{ rows.length }} 个，可运行、创建快捷方式或卸载。</p>
      </div>
      <div class="page-head-actions">
        <div class="grow"><input v-model="keyword" aria-label="搜索已安装的工具" placeholder="搜索已安装的工具…" /></div>
        <button @click="load">刷新</button>
      </div>
    </div>

    <div v-if="loading" class="loading-note">正在读取已安装工具…</div>

    <div v-else-if="!rows.length" class="empty">
      <div class="empty-icon"><AppIcon name="installed" :size="24" /></div>
      <div class="empty-title">还没有安装任何工具</div>
      <div class="empty-sub">到「今日雷达」里挑一个开源项目，点「一键安装」</div>
    </div>

    <div v-else-if="!filtered.length" class="empty">
      <div class="empty-icon"><AppIcon name="empty" :size="24" /></div>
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
          <button v-if="r.project && r.project.type === 'binary'" class="sm accent" @click="openShortcutDialog(r)">快捷方式</button>
          <button class="sm ghost" @click="copy(r.dir)">复制</button>
          <button class="sm danger" @click="pending = r">卸载</button>
        </div>
      </div>
    </div>

    <div v-if="shortcutFor" class="modal-mask" role="dialog" aria-modal="true" aria-labelledby="shortcut-title" @click.self="shortcutFor = null" @keydown.esc="shortcutFor = null">
      <div class="modal shortcut-modal">
        <h3 id="shortcut-title">创建快捷方式</h3>
        <p class="hint shortcut-desc">
          为 <strong>{{ shortcutFor.name }}</strong> 生成 <code>{{ shortcutFor.name }}.lnk</code>，指向程序主文件
          <code>{{ shortcutFor.entry }}</code>。
        </p>
        <div class="field shortcut-field">
          <label for="shortcut-dir">保存到文件夹</label>
          <div class="shortcut-row">
            <input
              id="shortcut-dir"
              v-model="shortcutDir"
              class="shortcut-input"
              placeholder="已选目录会显示在这里，也可直接粘贴路径"
              @keyup.enter="doCreateShortcut"
            />
            <button type="button" class="shortcut-pick-btn" :disabled="shortcutBusy" @click="browseShortcutDir">选择…</button>
          </div>
          <div class="shortcut-quick">
            <span>快捷选择：</span>
            <button type="button" class="shortcut-chip" :disabled="shortcutBusy" @click="shortcutDir = 'C:\\Users\\Public\\Desktop'">公共桌面</button>
            <button type="button" class="shortcut-chip" :disabled="shortcutBusy" @click="pickDesktopShortcut">当前用户桌面…</button>
            <button type="button" class="shortcut-chip" :disabled="shortcutBusy" @click="shortcutDir = shortcutFor.dir">程序所在目录</button>
          </div>
        </div>
        <div class="actions shortcut-actions">
          <button type="button" class="shortcut-cancel-btn" @click="shortcutFor = null">取消</button>
          <button type="button" class="primary shortcut-submit-btn" :disabled="shortcutBusy || !shortcutDir.trim()" @click="doCreateShortcut">
            {{ shortcutBusy ? '创建中…' : '创建快捷方式' }}
          </button>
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

<style scoped>
.shortcut-modal h3 { margin: 0 0 10px; line-height: 1.4; }
.shortcut-desc { margin: 0 0 16px !important; font-size: 13px; line-height: 1.65; word-break: break-all; }
.shortcut-field { margin-bottom: 0; }
.shortcut-field label { display: block; font-size: 13px; font-weight: 600; color: var(--ink-2); line-height: 1.4; margin-bottom: 8px; }
.shortcut-row { display: flex; align-items: stretch; gap: 8px; }
.shortcut-input { flex: 1 1 auto; min-width: 0; height: 38px; padding: 0 12px; font-size: 13px; line-height: 38px; }
.shortcut-pick-btn { flex: 0 0 auto; height: 38px; padding: 0 14px; font-size: 13px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; }
.shortcut-quick { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 10px; font-size: 12px; color: var(--ink-3); line-height: 1.4; }
.shortcut-chip { height: 26px; padding: 0 10px; font-size: 12px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; white-space: nowrap; }
.shortcut-actions { display: flex; justify-content: flex-end; align-items: center; gap: 10px; margin-top: 22px; }
.shortcut-cancel-btn, .shortcut-submit-btn { height: 36px; padding: 0 16px; font-size: 13.5px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; font-weight: 500; }
.shortcut-submit-btn { font-weight: 600; }
</style>




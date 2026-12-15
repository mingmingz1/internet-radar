<script setup>
/**
 * 目录选择器：点进去选，不用手打路径。
 *
 * Round 7 新增。原来设置页的「安装根目录」「媒体库目录」要用户手打
 * D:\Programs\RadarApps 这种路径——记不住、打错、反斜杠还会被转义。
 *
 * 交互：
 *   · 关闭时显示当前路径（可点「浏览」打开）
 *   · 打开后显示当前目录下的子文件夹，点名字进去，点「上一级」回退
 *   · 「选这个文件夹」确认，路径写回 v-model
 *   · 仍然保留手输（有些人就是想粘贴路径），但收在「手动输入」里
 */
import { ref } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  modelValue: { type: String, default: '' },
  ariaLabel: { type: String, default: '选择文件夹' },
  placeholder: { type: String, default: '点「浏览」选择文件夹' },
});
const emit = defineEmits(['update:modelValue']);

const open = ref(false);
const loading = ref(false);
const err = ref('');
const cwd = ref('');
const parent = ref(null);
const dirs = ref([]);
const isPlaces = ref(false);
const manual = ref(false);
const manualText = ref('');

async function browse(p) {
  loading.value = true;
  err.value = '';
  try {
    const r = await api.listDir(p || '');
    cwd.value = r.path || '';
    parent.value = r.parent || null;
    dirs.value = r.dirs || [];
    isPlaces.value = !!r.places;
  } catch (e) {
    err.value = e.message || '打不开这个文件夹';
  } finally {
    loading.value = false;
  }
}

function show() {
  open.value = true;
  manual.value = false;
  // 从当前已选路径开始浏览；没有就从「常用位置」开始
  browse(props.modelValue || '');
}

function enter(d) { browse(d.path); }
function up() { if (parent.value) browse(parent.value); }

function confirm() {
  emit('update:modelValue', cwd.value);
  open.value = false;
}

function applyManual() {
  const v = manualText.value.trim();
  if (!v) return;
  emit('update:modelValue', v);
  open.value = false;
  manual.value = false;
}

function clear() {
  emit('update:modelValue', '');
  open.value = false;
}
</script>

<template>
  <div class="dir-pick">
    <div class="dir-row">
      <input
        :value="modelValue"
        class="dir-path"
        :aria-label="ariaLabel"
        :placeholder="placeholder"
        @input="$emit('update:modelValue', $event.target.value)"
      />
      <button type="button" class="sm" @click="show">浏览…</button>
      <button v-if="modelValue" type="button" class="sm" @click="clear">清空</button>
    </div>

    <div v-if="open" class="dir-pop">
      <div class="dir-head">
        <button type="button" class="sm" :disabled="!parent" @click="up">↑ 上一级</button>
        <span class="dir-cwd" :title="cwd">{{ isPlaces ? '选一个位置开始' : cwd }}</span>
      </div>

      <div v-if="loading" class="dir-hint">读取中…</div>
      <div v-else-if="err" class="dir-hint err">{{ err }}</div>
      <div v-else-if="!dirs.length" class="dir-hint">这个文件夹下没有子文件夹</div>
      <div v-else class="dir-list">
        <button
          v-for="d in dirs"
          :key="d.path"
          type="button"
          class="dir-item"
          :aria-label="'进入 ' + d.name"
          @click="enter(d)"
        >
          <span class="dir-ico">📁</span>
          <span class="dir-name">{{ d.name }}</span>
        </button>
      </div>

      <div v-if="manual" class="dir-manual">
        <input v-model="manualText" :aria-label="ariaLabel + '（手动输入）'" placeholder="直接粘贴完整路径" />
        <button type="button" class="sm primary" @click="applyManual">用这个</button>
      </div>

      <div class="dir-actions">
        <button v-if="!manual" type="button" class="link-btn" @click="manual = true">手动输入路径</button>
        <span style="flex:1"></span>
        <button type="button" class="sm" @click="open = false">取消</button>
        <button v-if="!isPlaces && cwd" type="button" class="sm primary" @click="confirm">
          选这个文件夹
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dir-row { display: flex; gap: 6px; align-items: center; }
.dir-path { flex: 1; min-width: 0; }

.dir-pop {
  margin-top: 6px;
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}
.dir-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.dir-cwd {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-3);
}
.dir-list {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.dir-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 8px;
  text-align: left;
  font-size: 12.5px;
  color: var(--ink-2);
  background: transparent;
  border: 0;
  border-radius: 5px;
  cursor: pointer;
}
.dir-item:hover { background: var(--surface); color: var(--ink); }
.dir-ico { font-size: 13px; }
.dir-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.dir-hint { padding: 12px 8px; font-size: 12px; color: var(--ink-4); }
.dir-hint.err { color: var(--amber-ink); }

.dir-manual { display: flex; gap: 6px; margin-top: 8px; }
.dir-manual input { flex: 1; }

.dir-actions { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
</style>

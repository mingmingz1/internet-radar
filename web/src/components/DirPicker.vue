<script setup>
/**
 * 目录选择：点「选择…」直接弹 Windows 原生文件夹对话框。
 *
 * Round 7 第二版。第一版我画了个自己实现的目录浏览器（列子目录、点进去、
 * 上一级），用户反馈「太笨重，直接用系统原生选择器就行」——确实。
 * 系统对话框有侧边栏、面包屑、新建文件夹，自己画不出来也不该画。
 *
 * 为什么不是浏览器原生 <input type="file" webkitdirectory>：
 * 浏览器出于安全限制只给文件名，不给绝对路径，而配置要存绝对路径。
 * 所以由后端弹 Windows 的 FolderBrowserDialog，拿真实路径回来。
 */
import { ref } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  modelValue: { type: String, default: '' },
  ariaLabel: { type: String, default: '选择文件夹' },
  placeholder: { type: String, default: '点「选择…」挑一个文件夹' },
});
const emit = defineEmits(['update:modelValue']);

const busy = ref(false);
const err = ref('');

async function pick() {
  if (busy.value) return;
  busy.value = true;
  err.value = '';
  try {
    const r = await api.pickDir(props.modelValue || '');
    if (r && r.ok && r.path) {
      emit('update:modelValue', r.path);
    } else if (r && r.cancelled) {
      // 用户点了取消，什么都不做（不是错误）
    } else if (r && r.available === false) {
      err.value = r.reason || '当前系统不支持原生选择器，请手动输入路径';
    } else {
      err.value = (r && r.reason) || '没能打开文件夹选择器';
    }
  } catch (e) {
    err.value = e.message || '没能打开文件夹选择器';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="dp">
    <div class="dp-row">
      <input
        :value="modelValue"
        class="dp-input"
        :aria-label="ariaLabel"
        :placeholder="placeholder"
        @input="$emit('update:modelValue', $event.target.value)"
      />
      <button type="button" class="sm" :disabled="busy" @click="pick">
        {{ busy ? '选择中…' : '选择…' }}
      </button>
      <button v-if="modelValue" type="button" class="sm" @click="$emit('update:modelValue', '')">
        清空
      </button>
    </div>
    <div v-if="err" class="dp-err">{{ err }}</div>
  </div>
</template>

<style scoped>
.dp-row { display: flex; gap: 6px; align-items: center; }
.dp-input { flex: 1; min-width: 0; }
.dp-err { margin-top: 4px; font-size: 11.5px; color: var(--amber-ink); }
</style>

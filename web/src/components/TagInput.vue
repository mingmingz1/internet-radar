<script setup>
/**
 * 标签输入：回车 / 逗号加一个标签，点 × 删掉。
 *
 * Round 7 新增。原来分类词、排除词都是「逗号分隔的文本框」，用户不知道：
 *   · 该填几个
 *   · 格式对不对（中文逗号行不行？换行行不行？）
 *   · 填错了怎么删
 * 标签输入把「一个词」变成一个可见的小块，输入即所见。
 *
 * 对外仍然用**逗号分隔的字符串**（v-model），这样后端和已有逻辑完全不用改。
 */
import { ref, computed, watch } from 'vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '输入后按回车' },
  ariaLabel: { type: String, default: '标签输入' },
  /** 最多几个标签（0 = 不限） */
  max: { type: Number, default: 0 },
});
const emit = defineEmits(['update:modelValue']);

// 字符串 ⇄ 数组。分隔符兼容中文逗号、英文逗号、换行、分号。
function parse(s) {
  return String(s || '')
    .split(/[,，;；\n]/)
    .map(function (x) { return x.trim(); })
    .filter(Boolean);
}
const tags = ref(parse(props.modelValue));
const draft = ref('');

// 外部改了 modelValue（比如「把勾掉的变成排除词」按钮）要同步进来
watch(function () { return props.modelValue; }, function (v) {
  const next = parse(v);
  if (next.join(',') !== tags.value.join(',')) tags.value = next;
});

function sync() {
  emit('update:modelValue', tags.value.join(','));
}

function add() {
  const raw = draft.value;
  if (!raw.trim()) return;
  // 允许一次粘贴多个（逗号分隔）
  const parts = parse(raw);
  let added = 0;
  for (const p of parts) {
    if (props.max > 0 && tags.value.length >= props.max) break;
    if (tags.value.indexOf(p) === -1) { tags.value.push(p); added++; }
  }
  draft.value = '';
  if (added) sync();
}

function remove(i) {
  tags.value.splice(i, 1);
  sync();
}

// 输入框为空时按退格，删掉最后一个标签（常见交互）
function onBackspace() {
  if (draft.value === '' && tags.value.length) remove(tags.value.length - 1);
}

const atMax = computed(function () {
  return props.max > 0 && tags.value.length >= props.max;
});
</script>

<template>
  <div class="tag-input" :class="{ full: atMax }">
    <span v-for="(t, i) in tags" :key="t + i" class="tag">
      <span class="tag-text">{{ t }}</span>
      <button type="button" class="tag-x" :aria-label="'删除 ' + t" @click="remove(i)">×</button>
    </span>
    <input
      v-model="draft"
      class="tag-field"
      :aria-label="ariaLabel"
      :placeholder="atMax ? '已达上限' : (tags.length ? '继续添加…' : placeholder)"
      :disabled="atMax"
      @keydown.enter.prevent="add"
      @keydown.,.prevent="add"
      @keydown.backspace="onBackspace"
      @blur="add"
    />
  </div>
  <div v-if="max > 0" class="tag-count">{{ tags.length }} / {{ max }}</div>
</template>

<style scoped>
.tag-input {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  transition: border-color .16s;
}
/* 外层容器承担焦点样式。
   内层 input 用 outline:none 是**故意的**——它没有边框，焦点环画在外层
   才和视觉边界对齐。但必须在外层补一个够清楚的替代，否则键盘用户
   看不到焦点在哪（unslop-anything 的 focus-removed 就是抓这个）。
   原来外层只变 border-color，对比太弱（--line → --line-strong 差 4%），
   等于没提示。现在加主色边框 + 3px 光环。 */
.tag-input { transition: border-color .16s, box-shadow .16s; }
.tag-input:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.tag-input.full { opacity: .75; }

.tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 4px 2px 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-2);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 999px;
}
.tag-text { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tag-x {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px; height: 16px;
  padding: 0;
  font-size: 13px;
  line-height: 1;
  color: var(--ink-4);
  background: transparent;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
}
.tag-x:hover { color: var(--ink); background: var(--line); }

.tag-field {
  flex: 1;
  min-width: 90px;
  padding: 2px 0;
  font-size: 12.5px;
  color: var(--ink);
  background: transparent;
  border: 0;
  /* 内层输入框无边框，焦点环画在外层 .tag-input 上（见上方 :focus-within）。
     两处都画会出现「环中环」，反而难看。 */
  /* unslop-anything-ignore focus-removed */
  outline: none;
}
.tag-count { margin-top: 3px; font-size: 11px; color: var(--ink-4); }
</style>

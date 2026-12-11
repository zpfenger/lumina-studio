<template>
  <n-modal v-model:show="visible" preset="card" title="从图片库选择图片" style="width: min(860px, 92vw)">
    <div class="picker-bar">
      <n-input v-model:value="q" placeholder="搜索提示词或文件名…" clearable size="small" style="flex:1" />
      <n-checkbox v-model:checked="onlyFav">仅收藏</n-checkbox>
      <span class="muted" style="font-size: 12px">已选 {{ selectedIds.length }} / {{ max }}</span>
    </div>
    <div class="picker-grid">
      <div
        v-for="img in filtered.slice(0, 120)"
        :key="img.id"
        class="pick-card"
        :class="{ active: selectedSet.has(img.id) }"
        @click="toggle(img)"
      >
        <img :src="`${img.thumb}?w=256`" loading="lazy" :alt="img.file" />
        <span v-if="selectedSet.has(img.id)" class="pick-check">✓</span>
      </div>
    </div>
    <template #footer>
      <div style="display:flex; justify-content:flex-end; gap:8px">
        <n-button @click="visible = false">取消</n-button>
        <n-button type="primary" :disabled="!selectedIds.length" @click="confirm">
          确认添加 ({{ selectedIds.length }})
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { get } from '@/api';
import type { ImageItem } from '@/types';

const props = withDefaults(defineProps<{ show: boolean; max?: number }>(), { max: 6 });
const emit = defineEmits<{
  (e: 'update:show', v: boolean): void;
  (e: 'select', items: ImageItem[]): void;
}>();

const visible = computed({
  get: () => props.show,
  set: (v) => emit('update:show', v),
});

const items = ref<ImageItem[]>([]);
const q = ref('');
const onlyFav = ref(false);
const selectedIds = ref<number[]>([]);
const selectedSet = computed(() => new Set(selectedIds.value));

const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase();
  return items.value.filter((i) => {
    if (onlyFav.value && !i.favorite) return false;
    if (kw && !i.prompt.toLowerCase().includes(kw) && !i.file.toLowerCase().includes(kw)) return false;
    return true;
  });
});

watch(visible, async (v) => {
  if (!v) return;
  selectedIds.value = [];
  const r = await get('/api/images');
  items.value = r.items || [];
});

function toggle(img: ImageItem) {
  const idx = selectedIds.value.indexOf(img.id);
  if (idx >= 0) selectedIds.value.splice(idx, 1);
  else if (selectedIds.value.length < props.max) selectedIds.value.push(img.id);
}

function confirm() {
  const map = new Map(items.value.map((i) => [i.id, i]));
  emit('select', selectedIds.value.map((id) => map.get(id)!).filter(Boolean));
  visible.value = false;
}
</script>

<style scoped>
.picker-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
  max-height: 460px;
  overflow-y: auto;
  padding-right: 4px;
}
.pick-card {
  position: relative;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  border: 2px solid transparent;
  cursor: pointer;
  background: var(--pc-surface-2);
}
.pick-card img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.pick-card.active {
  border-color: var(--pc-primary);
}
.pick-check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--pc-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>

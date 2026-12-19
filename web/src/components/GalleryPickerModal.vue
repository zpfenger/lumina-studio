<template>
  <n-modal v-model:show="visible" preset="card" title="从图片库选择图片" style="width: min(860px, 92vw)">
    <div class="picker-bar">
      <n-input v-model:value="q" placeholder="搜索提示词或文件名…" clearable size="small" style="flex:1" @update:value="debouncedLoad" />
      <n-checkbox v-model:checked="onlyFav" @update:checked="loadFirst">仅收藏</n-checkbox>
      <span class="muted" style="font-size: 12px">已选 {{ selectedIds.length }} / {{ max }}</span>
    </div>
    <div class="picker-grid">
      <div
        v-for="img in items"
        :key="img.id"
        class="pick-card"
        :class="{ active: selectedSet.has(img.id) }"
        @click="toggle(img)"
      >
        <img :src="`${img.thumb}?w=256`" loading="lazy" decoding="async" :alt="img.file" />
        <span v-if="selectedSet.has(img.id)" class="pick-check">✓</span>
      </div>
      <div v-if="hasMore" class="picker-more">
        <n-button size="tiny" secondary :loading="loading" @click="loadMore">
          加载更多（{{ items.length }} / {{ total }}）
        </n-button>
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
import { computed, ref, shallowRef, watch } from 'vue';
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

const PAGE_SIZE = 60;
const items = shallowRef<ImageItem[]>([]);
const selectedMap = new Map<number, ImageItem>();
const total = ref(0);
const hasMore = ref(false);
const loading = ref(false);
const q = ref('');
const onlyFav = ref(false);
const selectedIds = ref<number[]>([]);
const selectedSet = computed(() => new Set(selectedIds.value));
let seq = 0;
let searchTimer: any = null;

function debouncedLoad() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadFirst, 200);
}

async function fetchPage(offset: number, append: boolean) {
  const mySeq = ++seq;
  loading.value = true;
  try {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset), facets: '0' });
    if (q.value.trim()) qs.set('q', q.value.trim());
    if (onlyFav.value) qs.set('favorite', '1');
    const r = await get(`/api/images?${qs.toString()}`);
    if (mySeq !== seq) return;
    const list: ImageItem[] = r.items || [];
    items.value = append ? [...items.value, ...list] : list;
    total.value = r.total ?? items.value.length;
    hasMore.value = Boolean(r.hasMore) && list.length > 0;
  } finally {
    if (mySeq === seq) loading.value = false;
  }
}

function loadFirst() {
  fetchPage(0, false);
}

function loadMore() {
  if (!hasMore.value || loading.value) return;
  fetchPage(items.value.length, true);
}

watch(visible, (v) => {
  if (!v) return;
  selectedIds.value = [];
  selectedMap.clear();
  loadFirst();
});

function toggle(img: ImageItem) {
  const idx = selectedIds.value.indexOf(img.id);
  if (idx >= 0) {
    selectedIds.value.splice(idx, 1);
    selectedMap.delete(img.id);
  } else if (selectedIds.value.length < props.max) {
    selectedIds.value.push(img.id);
    selectedMap.set(img.id, img);
  }
}

function confirm() {
  emit('select', selectedIds.value.map((id) => selectedMap.get(id)!).filter(Boolean));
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
.picker-more {
  grid-column: 1 / -1;
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
}
.pick-card {
  position: relative;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  border: 2px solid transparent;
  cursor: pointer;
  background: var(--pc-surface-2);
  content-visibility: auto;
  contain-intrinsic-size: 112px 112px;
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

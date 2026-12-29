<template>
  <n-modal v-model:show="visible" preset="card" title="从图片库选择图片" style="width: min(1040px, calc(100vw - 24px))">
    <div class="picker-bar">
      <n-input v-model:value="q" placeholder="搜索提示词或文件名…" clearable class="picker-search" @update:value="debouncedLoad" />
      <n-checkbox v-model:checked="onlyFav" @update:checked="loadFirst">仅收藏</n-checkbox>
      <span class="muted picker-count" role="status">已选 {{ selectedIds.length }} 张</span>
      <n-button type="primary" :disabled="!selectedIds.length" @click="confirm">添加所选{{ selectedIds.length ? ` (${selectedIds.length})` : '' }}</n-button>
    </div>
    <n-alert v-if="error" type="error" class="picker-error">{{ error }} <n-button text @click="loadFirst">重试</n-button></n-alert>
    <div class="picker-grid">
      <button
        v-for="img in items"
        :key="img.id"
        class="pick-card"
        :class="{ active: selectedSet.has(img.id) }"
        type="button"
        :aria-label="`选择 ${img.prompt || img.file}`"
        :aria-pressed="selectedSet.has(img.id)"
        :title="img.prompt || img.file"
        @click="toggle(img)"
      >
        <img :src="`${img.thumb}?w=256`" loading="lazy" decoding="async" :alt="img.file" />
        <span v-if="selectedSet.has(img.id)" class="pick-check">✓</span>
      </button>
      <div v-if="loading && !items.length" class="picker-empty">正在加载作品…</div>
      <div v-else-if="!items.length && !error" class="picker-empty muted">{{ q.trim() || onlyFav ? '没有符合条件的作品，可调整搜索或取消仅收藏。' : '暂无作品，可先在创作页生成图片。' }}</div>
    </div>
    <div v-if="items.length" class="picker-pager">
      <PagerBar
        :mode="pagerMode"
        :page="pagerPage"
        :last-page="pagerLastPage"
        :total-pages="pagerTotalPages"
        :total="total"
        :loaded-count="items.length"
        :page-size="pagerPageSize"
        :page-sizes="pagerPageSizes"
        :has-more="hasMore"
        :loading="loading"
        :loading-more="loadingMore"
        unit="张"
        @update:mode="setPagerMode"
        @update:page="goPage"
        @update:page-size="setPageSize"
        @more="loadMore"
      />
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from 'vue';
import { useMessage } from 'naive-ui';
import { get } from '@/api';
import type { ImageItem } from '@/types';
import PagerBar from './PagerBar.vue';
import { usePagedFeed } from '@/paged-feed';

const props = withDefaults(defineProps<{ show: boolean; max?: number }>(), { max: 6 });
const emit = defineEmits<{
  (e: 'update:show', v: boolean): void;
  (e: 'select', items: ImageItem[]): void;
}>();

const visible = computed({
  get: () => props.show,
  set: (v) => emit('update:show', v),
});

const selectedMap = new Map<number, ImageItem>();
const msg = useMessage();
const q = ref('');
const onlyFav = ref(false);
const selectedIds = ref<number[]>([]);
const selectedSet = computed(() => new Set(selectedIds.value));
let searchTimer: any = null;

// 跨页保留已选图片：翻页/加载更多只替换或追加展示列表，selectedMap 不受影响
const feed = usePagedFeed<ImageItem>({
  key: 'gallery-picker',
  pageSize: 60,
  pageSizes: [30, 60, 120],
  maxLimit: 500,
  keyOf: (item) => item.id,
  fallbackError: '加载作品失败',
  fetch: async ({ offset, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset), facets: '0' });
    if (q.value.trim()) qs.set('q', q.value.trim());
    if (onlyFav.value) qs.set('favorite', '1');
    return get(`/api/images?${qs.toString()}`);
  },
});
const {
  items, total, hasMore, loading, loadingMore, error,
  mode: pagerMode, page: pagerPage, lastPage: pagerLastPage, totalPages: pagerTotalPages,
  pageSize: pagerPageSize, pageSizes: pagerPageSizes,
} = feed;
const { reload, loadMore, goPage, setPageSize } = feed;
function setPagerMode(mode: 'more' | 'pages') { return feed.setMode(mode); }

function debouncedLoad() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadFirst, 200);
}

function loadFirst() {
  reload();
}

watch(visible, (v) => {
  if (!v) { clearTimeout(searchTimer); return; }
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
  } else msg.warning(`本次最多选择 ${props.max} 张图片`);
}

function confirm() {
  emit('select', selectedIds.value.map((id) => selectedMap.get(id)!).filter(Boolean));
  visible.value = false;
}
onUnmounted(() => { clearTimeout(searchTimer); });
</script>

<style scoped>
.picker-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding-bottom: 18px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--pc-border);
}
.picker-search { flex: 1; min-width: 200px; }
.picker-count { font-size: 13px; white-space: nowrap; }
.picker-error { margin-bottom: 16px; }
.picker-empty { grid-column: 1 / -1; padding: 48px 24px; text-align: center; font-size: 14px; }
.picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 14px;
  max-height: min(560px, calc(100dvh - 240px));
  overflow-y: auto;
  padding-right: 4px;
}
.picker-pager {
  display: flex;
  justify-content: center;
  padding-top: 10px;
  margin-top: 10px;
  border-top: 1px solid var(--pc-border);
}
.picker-pager :deep(.pager-bar) { padding: 2px 0 0; }
.pick-card {
  position: relative;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  border: 2px solid transparent;
  padding: 0;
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
.pick-card:hover { border-color: var(--pc-border-strong); }
.pick-card.active:hover { border-color: var(--pc-primary); }
.pick-card:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 2px; }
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
@media (max-width: 600px) { .picker-search { flex-basis: 100%; } .picker-bar :deep(.n-button--primary-type) { margin-left: auto; } .picker-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>

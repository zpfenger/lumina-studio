<template>
  <div class="page-wrap glass-panel gallery-page">
    <!-- 顶栏标题与统计 -->
    <div class="page-title-row">
      <div class="page-title">
        <Images :size="20" style="color:var(--pc-primary)" />
        <span>图片库</span>
        <span v-if="galleryMode === 'images'" class="pill-tag">{{ totalCount }} 张</span>
        <span v-if="galleryMode === 'images'" class="muted-3" style="font-size: 12px; font-weight:400">
          <template v-if="hasActiveFilter">筛选自 {{ facets.total }} 张 · </template>
          {{ fmtBytes(facets.totalBytes) }}
        </span>
      </div>

      <div v-if="galleryMode === 'images'" class="top-ops">
        <n-button size="small" type="primary" secondary @click="showPullModal = true">
          <template #icon><Download :size="14" /></template>手动拉取
        </n-button>
        <n-button size="small" :type="batchMode ? 'primary' : 'default'" secondary @click="toggleBatch">
          <template #icon><CheckSquare :size="14" /></template>
          {{ batchMode ? `退出批量 (${selectedIds.size})` : '批量管理' }}
        </n-button>
        <n-button size="small" secondary @click="showProjectModal = true">
          <template #icon><FolderPlus :size="14" /></template>项目 ({{ studio.projects.length }})
        </n-button>
        <n-button size="small" :type="filters.trash ? 'error' : 'default'" secondary @click="toggleTrash">
          <template #icon><Trash2 :size="14" /></template>回收站 ({{ facets.trash }})
        </n-button>
        <n-button size="small" secondary :loading="syncing" title="扫描本地 out/ 目录新图片" @click="syncOut">
          <template #icon><RefreshCw :size="14" /></template>扫描 out/
        </n-button>
        <n-button size="small" secondary @click="openOut">
          <template #icon><FolderOpen :size="14" /></template>打开目录
        </n-button>
      </div>
    </div>

    <div class="gallery-mode-tabs"><n-button size="small" :type="galleryMode === 'images' ? 'primary' : 'default'" secondary @click="galleryMode = 'images'">作品</n-button><n-button size="small" :type="galleryMode === 'references' ? 'primary' : 'default'" secondary @click="galleryMode = 'references'">参考图</n-button></div>
    <div v-if="galleryMode === 'references'" class="page-scroll reference-page"><ReferenceLibrary /></div>
    <div v-show="galleryMode === 'images'" class="gallery-workspace">
    <!-- 筛选条：高频条件常驻，其余收进「筛选」弹层 -->
    <div class="filter-bar">
      <n-input
        v-model:value="filters.q"
        size="medium"
        clearable
        placeholder="搜索提示词、文件名、备注…"
        class="gallery-search"
        @update:value="debouncedReload"
      >
        <template #prefix><Search :size="14" /></template>
      </n-input>

      <n-select v-model:value="filters.model" clearable placeholder="模型" style="width: 176px" :options="modelFilterOpts" @update:value="reload" />
      <n-select v-model:value="filters.project" clearable placeholder="项目" style="width: 144px" :options="projectFilterOpts" @update:value="reload" />

      <n-popover v-model:show="filterPopOpen" trigger="click" placement="bottom-start" :style="{ padding: '12px 16px' }">
        <template #trigger>
          <n-button :type="advancedCount ? 'primary' : 'default'" secondary>
            <template #icon><SlidersHorizontal :size="14" /></template>
            筛选<span v-if="advancedCount"> · {{ advancedCount }}</span>
          </n-button>
        </template>

        <div class="filter-pop">
          <div class="fp-row">
            <span class="fp-label">供应商</span>
            <n-select v-model:value="filters.provider" size="small" clearable placeholder="全部" style="width: 168px" :options="providerFilterOpts" @update:value="reload" />
          </div>
          <div class="fp-row">
            <span class="fp-label">画面比例</span>
            <n-select v-model:value="filters.ratio" size="small" clearable placeholder="全部" style="width: 168px" :options="ratioFilterOpts" @update:value="reload" />
          </div>
          <div class="fp-row">
            <span class="fp-label">标签</span>
            <n-select v-model:value="filters.tag" size="small" clearable placeholder="全部" style="width: 168px" :options="tagFilterOpts" @update:value="reload" />
          </div>
          <div class="fp-row">
            <span class="fp-label">时间范围</span>
            <n-date-picker v-model:value="dateRange" type="daterange" size="small" clearable style="width: 210px" @update:value="reload" />
          </div>
          <div class="fp-row">
            <span class="fp-label">收藏</span>
            <n-switch v-model:value="filters.favorite" size="small" @update:value="reload" />
            <span class="muted-3" style="font-size: 12px">仅看收藏（{{ facets.favorites }}）</span>
          </div>
          <div class="fp-foot">
            <n-button v-if="hasActiveFilter" size="tiny" text type="primary" @click="resetFilters">清空全部筛选</n-button>
          </div>
        </div>
      </n-popover>

      <n-select v-model:value="filters.sort" style="width: 144px" :options="sortOptions" @update:value="reload" />
      <n-button v-if="hasActiveFilter" size="small" text type="primary" @click="resetFilters">重置</n-button>
    </div>

    <!-- 批量操作栏 -->
    <div v-if="batchMode" class="batch-bar glass-subtle">
      <div class="batch-left">
        <n-button size="tiny" secondary @click="selectAll">全选已加载 ({{ items.length }})</n-button>
        <n-button size="tiny" secondary @click="selectedIds = new Set()">取消全选</n-button>
        <span class="muted" style="font-size: 12px">已选 <b>{{ selectedIds.size }}</b> 张</span>
      </div>
      <div class="batch-right">
        <template v-if="!filters.trash">
          <n-button size="tiny" type="primary" :disabled="!selectedIds.size" :loading="downloadingZip" title="流式打包，单次最多 2000 张且总大小不超过 500 MB" @click="downloadZip">
            <template #icon><Download :size="13" /></template>打包 ZIP 下载
          </n-button>
          <n-button size="tiny" secondary :disabled="!selectedIds.size" @click="batchToCanvas">发送到画布</n-button>
          <n-button size="tiny" secondary :disabled="!selectedIds.size" @click="batchAsRefs">用作参考图</n-button>
          <n-button size="tiny" secondary :disabled="!selectedIds.size" @click="batchAction('favorite', { value: true })">收藏</n-button>
          <n-button size="tiny" secondary :disabled="!selectedIds.size" @click="promptBatchTag">打标签</n-button>
          <n-dropdown :options="projectMoveOpts" trigger="click" @select="(pid: string) => batchAction('project', { projectId: pid === '__none' ? null : pid })">
            <n-button size="tiny" secondary :disabled="!selectedIds.size">移入项目</n-button>
          </n-dropdown>
          <n-button size="tiny" type="error" secondary :disabled="!selectedIds.size" @click="batchAction('trash')">移入回收站</n-button>
        </template>
        <template v-else>
          <n-button size="tiny" type="success" secondary :disabled="!selectedIds.size" @click="batchAction('restore')">恢复所选</n-button>
          <n-button size="tiny" type="error" :disabled="!selectedIds.size" @click="confirmPurge">彻底删除</n-button>
        </template>
      </div>
    </div>

    <!-- 真正自适应错落多列瀑布流 + 懒加载 + 渐进无限滚动 -->
    <div ref="scrollRef" class="masonry-scroll" @scroll="onGalleryScroll">
      <div v-if="loading && !items.length" class="sk-masonry">
        <div v-for="(r, i) in skeletonTiles" :key="i" class="sk sk-tile" :style="{ aspectRatio: r }" />
      </div>
      <div v-else-if="!items.length" class="center-empty">
        <EmptyState :icon="filters.trash ? Trash2 : Images" :title="emptyTitle" :hint="emptyHint">
          <n-button v-if="hasActiveFilter" size="small" secondary @click="resetFilters">清空筛选</n-button>
          <n-button v-else-if="!filters.trash" size="small" type="primary" :loading="syncing" @click="syncOut">
            扫描 out/ 目录
          </n-button>
        </EmptyState>
      </div>
      <template v-else>
        <div class="masonry-cols" :style="{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }">
          <div v-for="(col, ci) in masonryColumns" :key="ci" class="masonry-col">
            <article
              v-for="item in col"
              :key="item.id"
              class="masonry-card"
              :class="{ selected: selectedIds.has(item.id) }"
              :style="{ aspectRatio: item.width && item.height ? `${item.width} / ${item.height}` : '1 / 1' }"
              role="button"
              tabindex="0"
              :aria-label="item.prompt || item.file"
              @click="onCardClick(item)"
              @keydown.enter.prevent="onCardClick(item)"
              @keydown.space.prevent="onCardClick(item)"
            >
              <img
                :src="`${item.thumb}?w=512`"
                loading="lazy"
                decoding="async"
                :alt="item.file"
                class="card-img"
              />

              <div class="card-top">
                <span v-if="batchMode" class="check-dot" :class="{ on: selectedIds.has(item.id) }">
                  {{ selectedIds.has(item.id) ? '✓' : '' }}
                </span>
                <span v-else-if="item.ratio" class="ratio-chip mono">{{ item.ratio }}</span>

                <button
                  class="fav-btn"
                  :class="{ on: item.favorite }"
                  title="收藏"
                  @click.stop="toggleFavorite(item)"
                >
                  <Heart :size="14" :fill="item.favorite ? 'currentColor' : 'none'" />
                </button>
              </div>

              <div class="card-overlay">
                <div class="card-prompt line-clamp-2">{{ item.prompt || item.file }}</div>
                <div class="card-foot">
                  <span class="card-meta">{{ item.model || '本地图片' }}</span>
                  <div class="card-actions" @click.stop>
                    <template v-if="!filters.trash">
                      <button v-if="item.prompt" title="复制提示词" @click="copyPrompt(item.prompt)">
                        <Copy :size="13" />
                      </button>
                      <button title="用作参考图继续编辑" @click="editWithImage(item)">
                        <ImagePlus :size="13" />
                      </button>
                      <button title="发送到无限画布" @click="toCanvas(item)">
                        <InfinityIcon :size="13" />
                      </button>
                      <button class="danger" title="移入回收站" @click="singleImageAction(item, 'trash')">
                        <Trash2 :size="13" />
                      </button>
                    </template>
                    <template v-else>
                      <button title="恢复到图库" @click="singleImageAction(item, 'restore')">
                        <RotateCcw :size="13" />
                      </button>
                      <button class="danger" title="彻底删除" @click="confirmPurgeOne(item)">
                        <Trash2 :size="13" />
                      </button>
                    </template>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>

        <!-- 底部分页条同时充当无限滚动哨兵：连续加载模式滚动到底自动追加，翻页模式手动翻页 -->
        <div ref="sentinelRef" class="load-more-sentinel">
          <PagerBar
            :mode="pagerMode"
            :page="pagerPage"
            :last-page="pagerLastPage"
            :total-pages="pagerTotalPages"
            :total="totalCount"
            :loaded-count="items.length"
            :page-size="pagerPageSize"
            :page-sizes="pagerPageSizes"
            :has-more="hasMore"
            :loading="loading"
            :loading-more="loadingMore"
            unit="张"
            auto-hint
            @update:mode="setPagerMode"
            @update:page="goPage"
            @update:page-size="setPageSize"
            @more="loadMore"
          />
        </div>
      </template>
    </div>

    <!-- 回到顶部悬浮按钮 -->
    <transition name="fade">
      <button
        v-if="showBackTop"
        type="button"
        class="back-top-btn glass-panel"
        title="回到顶部"
        @click="scrollToTop"
      >
        <ArrowUp :size="17" />
      </button>
    </transition>

    <!-- 项目管理弹窗 -->
    <n-modal v-model:show="showProjectModal" preset="card" title="项目管理" style="width: 440px">
      <div style="display:flex; gap:8px; margin-bottom:12px">
        <n-input v-model:value="newProjName" size="small" placeholder="新项目名称" @keydown.enter="addProject" />
        <n-button size="small" type="primary" @click="addProject">创建</n-button>
      </div>
      <div class="proj-list">
        <div v-for="p in studio.projects" :key="p.id" class="proj-row">
          <div style="display:flex; align-items:center; gap:8px">
            <span class="proj-dot" :style="{ background: p.color || '#6366f1' }" />
            <span>{{ p.name }}</span>
            <span class="muted-3" style="font-size: 12px">({{ p.count || 0 }})</span>
          </div>
          <n-button text type="error" size="tiny" @click="removeProject(p.id)">删除</n-button>
        </div>
      </div>
    </n-modal>

    <!-- 批量打标签弹窗 -->
    <n-modal v-model:show="showBatchTagModal" preset="card" :title="`为已选 ${selectedIds.size} 张图片添加标签`" style="width: 420px">
      <div style="display:flex; flex-direction:column; gap:10px">
        <n-input v-model:value="batchTagDraft" placeholder="输入标签名称…" @keydown.enter="confirmBatchTag" />
        <div v-if="facets.tags.length" class="quick-tags">
          <span class="muted-3" style="font-size: 11px">已有标签：</span>
          <button
            v-for="t in facets.tags.slice(0, 14)"
            :key="t.v"
            type="button"
            class="quick-tag-chip"
            @click="batchTagDraft = t.v"
          >
            #{{ t.v }}
          </button>
        </div>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button size="small" @click="showBatchTagModal = false">取消</n-button>
          <n-button size="small" type="primary" :disabled="!batchTagDraft.trim()" @click="confirmBatchTag">添加标签</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 详情大弹窗：传入完整 items 列表，支持左右箭头/键盘秒切下一张 & 胶片条 -->
    <ImageDetailModal
      v-model:show="detailVisible"
      :image-id="detailId"
      :items="items"
      @update:image-id="(id) => detailId = id"
      @updated="onDetailUpdated"
      @deleted="onDetailDeleted"
    />

    <PullImageModal
      v-model:show="showPullModal"
      @pulled="reload"
    />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import {
  Images, CheckSquare, FolderPlus, Trash2, RefreshCw, FolderOpen, Search,
  Heart, Download, Copy, ImagePlus, Infinity as InfinityIcon, SlidersHorizontal, ArrowUp, RotateCcw,
} from 'lucide-vue-next';
import { get, post, patch, del, fmtBytes, copyToClipboard } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { ImageFacets, ImageItem } from '@/types';
import ImageDetailModal from '@/components/ImageDetailModal.vue';
import PullImageModal from '@/components/PullImageModal.vue';
import EmptyState from '@/components/EmptyState.vue';
import ReferenceLibrary from '@/components/ReferenceLibrary.vue';
import PagerBar from '@/components/PagerBar.vue';
import { usePagedFeed } from '@/paged-feed';

defineOptions({ name: 'GalleryView' });

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();

const galleryMode = ref<'images' | 'references'>('images');
const facets = ref<ImageFacets>(studio.facets);
const syncing = ref(false);
const downloadingZip = ref(false);

const filters = reactive({
  q: '',
  model: null as string | null,
  provider: null as string | null,
  project: null as string | null,
  ratio: null as string | null,
  tag: null as string | null,
  favorite: false,
  trash: false,
  sort: 'newest',
});
const dateRange = ref<[number, number] | null>(null);

const feed = usePagedFeed<ImageItem>({
  key: 'gallery',
  pageSize: 48,
  pageSizes: [24, 48, 96],
  maxLimit: 500,
  fallbackError: '加载图片库失败',
  fetch: async ({ offset, limit, append }) => {
    const qs = buildFilterParams(offset, limit, !append && offset === 0);
    return get(`/api/images?${qs.toString()}`);
  },
  onLoaded: (_list, info) => {
    const next = info.response.facets as ImageFacets | undefined;
    if (next) { facets.value = next; studio.facets = next; }
    nextTick(setupSentinel);
  },
  onError: (err: any) => msg.error(err?.message || '加载图片库失败'),
});
const {
  items, total: totalCount, hasMore, loading, loadingMore,
  mode: pagerMode, page: pagerPage, lastPage: pagerLastPage, totalPages: pagerTotalPages,
  pageSize: pagerPageSize, pageSizes: pagerPageSizes,
} = feed;
const { reload, refresh, loadMore, goPage, setPageSize } = feed;
function setPagerMode(mode: 'more' | 'pages') { return feed.setMode(mode); }

const batchMode = ref(false);
const selectedIds = ref<Set<number>>(new Set());

const detailVisible = ref(false);
const detailId = ref<number | null>(null);
const showProjectModal = ref(false);
const showPullModal = ref(false);
const newProjName = ref('');
const showBatchTagModal = ref(false);
const batchTagDraft = ref('');

const modelFilterOpts = computed(() => facets.value.models.map((f) => ({ label: `${f.v} (${f.n})`, value: f.v })));
const providerFilterOpts = computed(() => facets.value.providers.map((f) => ({ label: `${studio.providerMap.get(f.v)?.name || f.v} (${f.n})`, value: f.v })));
const projectFilterOpts = computed(() => [
  { label: '未分类', value: '__none' },
  ...studio.projects.map((p) => ({ label: p.name, value: p.id })),
]);
const projectMoveOpts = computed(() => [
  { label: '移出项目（未分类）', key: '__none' },
  ...studio.projects.map((p) => ({ label: p.name, key: p.id })),
]);
const ratioFilterOpts = computed(() => facets.value.ratios.map((f) => ({ label: `${f.v} (${f.n})`, value: f.v })));
const tagFilterOpts = computed(() => facets.value.tags.map((f) => ({ label: `#${f.v} (${f.n})`, value: f.v })));
const sortOptions = [
  { label: '最新优先', value: 'newest' },
  { label: '最早优先', value: 'oldest' },
  { label: '文件最大', value: 'largest' },
];

const hasActiveFilter = computed(() => Boolean(
  filters.q || filters.model || filters.provider || filters.project || filters.ratio || filters.tag || filters.favorite || dateRange.value,
));

const skeletonTiles = ['3 / 4', '1 / 1', '9 / 16', '4 / 3', '9 / 16', '2 / 3', '3 / 2', '1 / 1'];

const emptyTitle = computed(() => {
  if (filters.trash) return '回收站是空的';
  if (hasActiveFilter.value) return '没有符合筛选条件的图片';
  return '图库还是空的';
});

const emptyHint = computed(() => {
  if (filters.trash) return '移入回收站的图片会先保留在这里，选中后可随时恢复。';
  if (hasActiveFilter.value) return '试着放宽条件，或清空筛选后从头浏览。';
  return '在创作页生成图片，或扫描本地 out/ 目录导入已有作品。';
});

const filterPopOpen = ref(false);
const advancedCount = computed(() => [filters.provider, filters.ratio, filters.tag, filters.favorite ? 'fav' : '', dateRange.value ? 'date' : ''].filter(Boolean).length);

/* ------------------------------------------------------------------
 * 真正错落有致的多列瀑布流（最短列贪心算法 + 自然宽高比 + 渐进渲染）
 * ------------------------------------------------------------------ */
const scrollRef = ref<HTMLElement | null>(null);
const sentinelRef = ref<HTMLElement | null>(null);
const containerWidth = ref(1100);
const showBackTop = ref(false);
let savedScrollTop = 0;
let dirtyWhileAway = false;
let isActiveView = true;

function onGalleryScroll() {
  const top = scrollRef.value?.scrollTop || 0;
  savedScrollTop = top;
  const shouldShow = top > 360;
  if (showBackTop.value !== shouldShow) showBackTop.value = shouldShow;
}

function scrollToTop() {
  scrollRef.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

const colCount = computed(() => Math.max(2, Math.min(6, Math.floor((containerWidth.value + 12) / 235))));

const masonryColumns = computed(() => {
  const n = colCount.value;
  const cols: ImageItem[][] = Array.from({ length: n }, () => []);
  const heights = new Array<number>(n).fill(0);
  const list = items.value;

  for (const item of list) {
    let best = 0;
    for (let i = 1; i < n; i += 1) {
      if (heights[i] < heights[best]) best = i;
    }
    cols[best].push(item);
    const ratio = item.width && item.height ? item.height / item.width : 1;
    heights[best] += Math.max(0.45, Math.min(2.2, ratio)) + 0.06;
  }
  return cols;
});

let ro: ResizeObserver | null = null;
let io: IntersectionObserver | null = null;

function setupSentinel() {
  io?.disconnect();
  if (!sentinelRef.value || !scrollRef.value) return;
  io = new IntersectionObserver((entries) => {
    // 翻页模式下不自动追加，交由分页器控制；连续加载模式保持滚动到底自动加载
    if (entries[0]?.isIntersecting && pagerMode.value === 'more' && hasMore.value && !loadingMore.value && !loading.value) {
      loadMore();
    }
  }, { root: scrollRef.value, rootMargin: '600px' });
  io.observe(sentinelRef.value);
}

function buildFilterParams(offset: number, limit: number, withFacets: boolean) {
  const qs = new URLSearchParams();
  if (filters.q.trim()) qs.set('q', filters.q.trim());
  if (filters.model) qs.set('model', filters.model);
  if (filters.provider) qs.set('provider', filters.provider);
  if (filters.project) qs.set('project', filters.project);
  if (filters.ratio) qs.set('ratio', filters.ratio);
  if (filters.tag) qs.set('tag', filters.tag);
  if (filters.favorite) qs.set('favorite', '1');
  if (filters.trash) qs.set('trash', '1');
  if (filters.sort) qs.set('sort', filters.sort);
  if (dateRange.value) {
    qs.set('from', new Date(dateRange.value[0]).toISOString());
    qs.set('to', new Date(dateRange.value[1] + 86400000 - 1).toISOString());
  }
  qs.set('limit', String(limit));
  qs.set('offset', String(offset));
  if (!withFacets) qs.set('facets', '0');
  return qs;
}

let searchTimer: any = null;
function debouncedReload() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(reload, 220);
}

// 翻页模式下切换页码后回到列表顶部；连续加载追加下一页时保持滚动位置
watch([pagerPage, pagerMode], () => {
  if (pagerMode.value !== 'pages') return;
  scrollRef.value?.scrollTo({ top: 0 });
});

function resetFilters() {
  filters.q = '';
  filters.model = null;
  filters.provider = null;
  filters.project = null;
  filters.ratio = null;
  filters.tag = null;
  filters.favorite = false;
  dateRange.value = null;
  reload();
}

function toggleBatch() {
  batchMode.value = !batchMode.value;
  selectedIds.value = new Set();
}

function toggleTrash() {
  filters.trash = !filters.trash;
  selectedIds.value = new Set();
  reload();
}

function selectAll() {
  selectedIds.value = new Set(items.value.map((i) => i.id));
}

function onCardClick(img: ImageItem) {
  if (batchMode.value) {
    const next = new Set(selectedIds.value);
    if (next.has(img.id)) next.delete(img.id);
    else next.add(img.id);
    selectedIds.value = next;
    return;
  }
  detailId.value = img.id;
  detailVisible.value = true;
}

function onDetailUpdated(updated: ImageItem) {
  const idx = items.value.findIndex((i) => i.id === updated.id);
  if (idx >= 0) {
    const next = [...items.value];
    next[idx] = { ...next[idx], ...updated };
    items.value = next;
  }
}

function onDetailDeleted({ id }: { id: number; action: 'trash' | 'restore' | 'purge' }) {
  items.value = items.value.filter((i) => i.id !== id);
  totalCount.value = Math.max(0, totalCount.value - 1);
  facets.value = studio.facets;
  selectedIds.value.delete(id);
}

async function singleImageAction(img: ImageItem, action: 'trash' | 'restore' | 'purge') {
  try {
    const r = await post('/api/images/batch', { ids: [img.id], action });
    items.value = items.value.filter((i) => i.id !== img.id);
    totalCount.value = Math.max(0, totalCount.value - 1);
    selectedIds.value.delete(img.id);
    if (r.facets) {
      facets.value = r.facets;
      studio.facets = r.facets;
    }
    msg.success(action === 'trash' ? '已移入回收站' : action === 'restore' ? '已恢复到图库' : '已彻底删除');
  } catch (err: any) {
    msg.error(err.message || '操作失败');
  }
}

function confirmPurgeOne(img: ImageItem) {
  dialog.error({
    title: '彻底删除这张图片？',
    content: `将永久删除磁盘文件 ${img.file}，无法恢复。`,
    positiveText: '彻底删除',
    negativeText: '取消',
    onPositiveClick: () => singleImageAction(img, 'purge'),
  });
}

async function toggleFavorite(img: ImageItem) {
  const r = await patch(`/api/images/${img.id}`, { favorite: !img.favorite });
  onDetailUpdated(r.item);
  facets.value.favorites += r.item.favorite ? 1 : -1;
}

function copyPrompt(text: string) {
  copyToClipboard(text).then(() => msg.success('提示词已复制'));
}

function editWithImage(img: ImageItem) {
  studio.sendToCreate({
    prompt: img.prompt || undefined,
    refs: [{ kind: 'image', file: img.file, url: img.url, name: img.file }],
  });
  router.push('/create');
  msg.success('已带入创作页作为参考图');
}

function toCanvas(img: ImageItem) {
  studio.sendToCanvas([img]);
  router.push('/canvas');
}

function selectedList() {
  return items.value.filter((i) => selectedIds.value.has(i.id));
}

function batchToCanvas() {
  studio.sendToCanvas(selectedList());
  router.push('/canvas');
}

function batchAsRefs() {
  const list = selectedList().slice(0, 6);
  studio.sendToCreate({
    refs: list.map((img) => ({ kind: 'image', file: img.file, url: img.url, name: img.file })),
  });
  router.push('/create');
  msg.success(`已将 ${list.length} 张图片带入创作页作为参考素材`);
}

async function batchAction(action: string, extra: Record<string, unknown> = {}) {
  const ids = [...selectedIds.value];
  if (!ids.length) return;
  const r = await post('/api/images/batch', { ids, action, ...extra });
  msg.success(`操作成功（影响 ${r.affected} 张）`);
  selectedIds.value = new Set();
  await refresh();
  await studio.refreshProjects();
}

function promptBatchTag() {
  batchTagDraft.value = '';
  showBatchTagModal.value = true;
}

async function confirmBatchTag() {
  const tag = batchTagDraft.value.trim();
  if (!tag) return;
  showBatchTagModal.value = false;
  await batchAction('addTag', { tag });
}

function confirmPurge() {
  dialog.error({
    title: '彻底删除所选图片？',
    content: `将永久删除磁盘上的 ${selectedIds.value.size} 张文件，无法恢复。`,
    positiveText: '彻底删除',
    negativeText: '取消',
    onPositiveClick: () => batchAction('purge'),
  });
}

async function downloadZip() {
  const ids = [...selectedIds.value];
  if (!ids.length) return;
  downloadingZip.value = true;
  try {
    const resp = await fetch('/api/images/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!resp.ok) {
      const body = await resp.text();
      let message = `打包失败（HTTP ${resp.status}）`;
      try { const data = JSON.parse(body); message = data?.error?.message || data?.message || message; } catch { /* use status */ }
      throw new Error(message);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumina-${ids.length}imgs.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    msg.success(`已打包下载 ${ids.length} 张图片`);
  } catch (err: any) {
    msg.error(err.message || '打包下载失败');
  } finally {
    downloadingZip.value = false;
  }
}

async function syncOut() {
  syncing.value = true;
  try {
    const r = await post('/api/images/sync');
    msg.success(`扫描完成：共 ${r.scanned} 张，新收录 ${r.added} 张`);
    await reload();
  } finally {
    syncing.value = false;
  }
}

async function openOut() {
  const r = await post('/api/open-out', { target: filters.trash ? 'trash' : 'out' });
  msg.info(`已打开：${r.dir}`);
}

async function addProject() {
  if (!newProjName.value.trim()) return;
  const colors = ['#6366f1', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6'];
  await post('/api/projects', { name: newProjName.value.trim(), color: colors[studio.projects.length % colors.length] });
  newProjName.value = '';
  await studio.refreshProjects();
}

async function removeProject(id: string) {
  await del(`/api/projects/${id}`);
  await studio.refreshProjects();
  if (filters.project === id) { filters.project = null; reload(); }
}

let offImg: (() => void) | null = null;
let offDataImport: (() => void) | null = null;

onMounted(async () => {
  offDataImport = studio.onDataImported((type) => {
    if (type !== 'images' && type !== 'canvases') return;
    selectedIds.value = new Set();
    if (isActiveView) reload();
    else dirtyWhileAway = true;
  });
  if (scrollRef.value) {
    containerWidth.value = scrollRef.value.clientWidth || 1100;
    ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 0) containerWidth.value = e.contentRect.width;
      }
    });
    ro.observe(scrollRef.value);
  }
  await studio.refreshProjects();
  await reload();
  nextTick(setupSentinel);
  offImg = studio.onImagesCreated(() => {
    if (filters.trash) return;
    if (isActiveView) reload();
    else dirtyWhileAway = true;
  });
});

onDeactivated(() => {
  isActiveView = false;
});

onActivated(() => {
  isActiveView = true;
  if (dirtyWhileAway) {
    dirtyWhileAway = false;
    reload().then(() => {
      nextTick(() => {
        if (scrollRef.value) scrollRef.value.scrollTop = savedScrollTop;
        setupSentinel();
      });
    });
  } else {
    nextTick(() => {
      if (scrollRef.value) {
        containerWidth.value = scrollRef.value.clientWidth || containerWidth.value;
        scrollRef.value.scrollTop = savedScrollTop;
        showBackTop.value = savedScrollTop > 360;
      }
      setupSentinel();
    });
  }
});

onUnmounted(() => {
  ro?.disconnect();
  io?.disconnect();
  offImg?.();
  offDataImport?.();
});
</script>

<style scoped>
.gallery-page { gap: 20px; padding: 24px 28px; }
.gallery-page .page-title { font-size: 24px; }
.gallery-mode-tabs { display: flex; gap: 10px; padding-bottom: 16px; border-bottom: 1px solid var(--pc-border); }
.gallery-workspace { display: flex; flex-direction: column; gap: 24px; flex: 1; min-height: 0; }
/* 参考图模式由内部 .reference-scroll 独立滚动，避免双重滚动容器造成卡顿与滚动穿透 */
.reference-page { overflow: hidden; padding-right: 0; }
.gallery-search { width: 280px; flex: 1 1 260px !important; max-width: 420px; }
.page-wrap {
  position: relative;
}

.back-top-btn {
  position: absolute;
  right: 24px;
  bottom: 24px;
  z-index: 12;
  width: 40px;
  height: 40px;
  border-radius: 999px;
  color: var(--pc-text);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.back-top-btn:hover {
  transform: translateY(-2px);
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}

.top-ops, .filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filter-bar > * {
  flex: 0 0 auto;
}
.filter-bar { gap: 12px; padding: 16px 18px; background: var(--pc-surface-2); border: 1px solid var(--pc-border); border-radius: 12px; flex-shrink: 0; }
.top-ops { gap: 10px; }
.gallery-mode-tabs :deep(.n-button) { min-height: 36px; padding: 0 22px; }

.filter-pop {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 320px;
}

.fp-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.fp-label {
  width: 62px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--pc-text-2);
}

.fp-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 8px;
  border-top: 1px solid var(--pc-border);
}

.batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  flex-wrap: wrap;
}

.batch-left, .batch-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.masonry-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}

.masonry-cols {
  display: grid;
  gap: 16px;
  align-items: start;
}

.masonry-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.masonry-card {
  position: relative;
  width: 100%;
  border-radius: calc(var(--pc-radius) - 2px);
  overflow: hidden;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: 240px 300px;
  transition: transform 0.18s ease, box-shadow 0.2s ease, border-color 0.2s ease;
}

.masonry-card:hover {
  transform: translateY(-2px);
  border-color: var(--pc-border-strong);
  box-shadow: 0 14px 30px -12px rgba(0, 0, 0, 0.45);
}

.masonry-card.selected {
  border: 2.5px solid var(--pc-primary);
}

.card-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.card-top {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  pointer-events: none;
}

.ratio-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.72);
  color: rgba(255, 255, 255, 0.92);
}

.check-dot {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 2px solid #fff;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
}

.check-dot.on {
  background: var(--pc-primary);
  border-color: var(--pc-primary);
}

.fav-btn {
  pointer-events: auto;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: none;
  background: rgba(10, 12, 18, 0.6);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.masonry-card:hover .fav-btn, .fav-btn.on {
  opacity: 1;
}

.fav-btn.on {
  color: #f59e0b;
}

.card-overlay {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 24px 10px 8px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.84));
  color: #fff;
  display: flex;
  flex-direction: column;
  gap: 6px;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.masonry-card:hover .card-overlay {
  opacity: 1;
}

.card-prompt {
  font-size: 12px;
  line-height: 1.4;
}

.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.card-meta {
  font-size: 11px;
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-actions {
  display: flex;
  gap: 4px;
}

.card-actions button {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: none;
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.card-actions button:hover {
  background: var(--pc-primary);
}

.card-actions button.danger:hover {
  background: #ef4444;
}

.load-more-sentinel {
  padding: 16px 0 10px;
  text-align: center;
}

.center-empty {
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.sk-masonry {
  columns: 4 200px;
  column-gap: var(--sp-12);
}

.sk-tile {
  width: 100%;
  margin-bottom: var(--sp-12);
  break-inside: avoid;
}

.proj-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.quick-tag-chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 11px;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}

.quick-tag-chip:hover {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}

.proj-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--pc-surface-2);
}

.proj-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
}
@media (max-width: 1000px) { .gallery-page > .page-title-row { flex-wrap: wrap; gap: 16px; } .top-ops { width: 100%; } }
@media (max-width: 700px) {
  .gallery-page { padding: 16px; gap: 16px; }
  .filter-bar { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 12px; }
  .filter-bar > * { width: 100% !important; max-width: none; min-width: 0; }
  .gallery-search { grid-column: 1 / -1; }
  .gallery-workspace { gap: 20px; }
  .masonry-cols, .masonry-col { gap: 12px; }
}
</style>

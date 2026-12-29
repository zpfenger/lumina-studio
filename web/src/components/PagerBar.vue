<template>
  <nav class="pager-bar" :class="{ compact, loading, 'is-pages': mode === 'pages' }" aria-label="列表分页">
    <!-- 紧凑模式：窄侧栏 / 小弹窗，只保留方式切换与上一页、下一页 -->
    <template v-if="compact">
      <div v-if="!hideMode" class="pager-modes" role="group" aria-label="浏览方式">
        <button type="button" :class="{ active: mode === 'more' }" :aria-pressed="mode === 'more'" title="向下滚动或点按钮继续追加" @click="emit('update:mode', 'more')">连续加载</button>
        <button type="button" :class="{ active: mode === 'pages' }" :aria-pressed="mode === 'pages'" title="一页一页翻看" @click="emit('update:mode', 'pages')">翻页</button>
      </div>
      <div class="pager-compact-row">
        <template v-if="mode === 'pages'">
          <button type="button" class="pager-step" :disabled="page <= 1 || loading" aria-label="上一页" title="上一页" @click="emit('update:page', page - 1)">
            <ChevronLeft :size="15" />
          </button>
          <span class="pager-count" aria-live="polite">{{ page }} / {{ totalPages }}</span>
          <button type="button" class="pager-step" :disabled="page >= totalPages || loading" aria-label="下一页" title="下一页" @click="emit('update:page', page + 1)">
            <ChevronRight :size="15" />
          </button>
        </template>
        <span v-else class="pager-info">已显示 <b>{{ loadedCount }}</b> / {{ total }} {{ unit }}</span>
      </div>
      <n-button v-if="hasMore" class="pager-more" size="tiny" secondary :loading="loadingMore" :disabled="loading" @click="emit('more')">
        加载更多（{{ loadedCount }} / {{ total }}）
      </n-button>
      <span v-else-if="total > 0" class="pager-end">已全部加载</span>
    </template>

    <template v-else>
      <div class="pager-info" role="status">
        <template v-if="mode === 'pages'">
          第 <b>{{ page }}</b> / {{ totalPages }} 页
          <span v-if="lastPage > page" class="pager-extra" title="当前页后已追加的页，仍可继续翻页">· 已追加至第 {{ lastPage }} 页</span>
          <span class="pager-sep" aria-hidden="true">·</span>已显示 <b>{{ loadedCount }}</b> / {{ total }} {{ unit }}
        </template>
        <template v-else>
          已显示 <b>{{ loadedCount }}</b> / {{ total }} {{ unit }}
          <span v-if="totalPages > 1" class="pager-extra">· 第 {{ pageRange }} 页 / 共 {{ totalPages }} 页</span>
          <span v-if="autoHint && hasMore" class="pager-extra pager-hint">· 向下滚动自动加载</span>
        </template>
      </div>

      <div v-if="!hideMode" class="pager-modes" role="group" aria-label="浏览方式">
        <button type="button" :class="{ active: mode === 'more' }" :aria-pressed="mode === 'more'" title="向下滚动或点按钮继续追加" @click="emit('update:mode', 'more')">连续加载</button>
        <button type="button" :class="{ active: mode === 'pages' }" :aria-pressed="mode === 'pages'" title="一页一页翻看" @click="emit('update:mode', 'pages')">翻页</button>
      </div>

      <div v-if="mode === 'pages'" class="pager-nav">
        <button type="button" class="pager-step" :disabled="page <= 1 || loading" aria-label="上一页" title="上一页" @click="emit('update:page', page - 1)">
          <ChevronLeft :size="15" />
        </button>
        <template v-for="(item, i) in pageItems" :key="`${item}-${i}`">
          <span v-if="item === '…'" class="pager-gap" aria-hidden="true">…</span>
          <button
            v-else
            type="button"
            class="pager-num"
            :class="{ active: item === page, loaded: item !== page && item >= page && item <= lastPage }"
            :aria-current="item === page ? 'page' : undefined"
            :aria-label="`第 ${item} 页`"
            :disabled="loading"
            @click="emit('update:page', item)"
          >{{ item }}</button>
        </template>
        <button type="button" class="pager-step" :disabled="page >= totalPages || loading" aria-label="下一页" title="下一页" @click="emit('update:page', page + 1)">
          <ChevronRight :size="15" />
        </button>

        <form v-if="showJump && totalPages > 1" class="pager-jump" @submit.prevent="submitJump">
          <span>跳至</span>
          <input
            v-model="jumpText"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :aria-label="`跳转页码，1 至 ${totalPages}`"
            :placeholder="String(page)"
            title="输入页码后按回车跳转"
          />
          <span>页</span>
        </form>
      </div>

      <n-select
        v-if="mode === 'pages' && showSize && pageSizes.length > 1"
        class="pager-size"
        size="tiny"
        :value="pageSize"
        :options="sizeOptions"
        :consistent-menu-width="false"
        aria-label="每页条数"
        @update:value="(v: number) => emit('update:pageSize', v)"
      />

      <n-button v-if="hasMore" class="pager-more" size="small" secondary :loading="loadingMore" :disabled="loading" @click="emit('more')">
        <template #icon><ChevronDown :size="14" /></template>
        加载更多
      </n-button>
      <span v-else-if="total > 0" class="pager-end">已全部加载</span>
    </template>
  </nav>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-vue-next';
import type { PagerMode } from '@/paged-feed';

const props = withDefaults(defineProps<{
  mode: PagerMode;
  page: number;
  lastPage: number;
  totalPages: number;
  total: number;
  loadedCount: number;
  pageSize: number;
  pageSizes?: number[];
  hasMore?: boolean;
  loading?: boolean;
  loadingMore?: boolean;
  compact?: boolean;
  hideMode?: boolean;
  showSize?: boolean;
  showJump?: boolean;
  autoHint?: boolean;
  unit?: string;
}>(), {
  pageSizes: () => [24, 48, 96],
  hasMore: false,
  loading: false,
  loadingMore: false,
  compact: false,
  hideMode: false,
  showSize: true,
  showJump: true,
  autoHint: false,
  unit: '条',
});

const emit = defineEmits<{
  (e: 'update:mode', mode: PagerMode): void;
  (e: 'update:page', page: number): void;
  (e: 'update:pageSize', size: number): void;
  (e: 'more'): void;
}>();

const jumpText = ref('');

const sizeOptions = computed(() => props.pageSizes.map((n) => ({ label: `${n} 条/页`, value: n })));

const pageRange = computed(() => (props.lastPage <= 1 ? '1' : `1–${props.lastPage}`));

/** 页码窗口：首尾页 + 当前页相邻两页，中间以省略号折叠 */
const pageItems = computed<(number | '…')[]>(() => {
  const total = Math.max(1, props.totalPages);
  const current = Math.min(Math.max(1, props.page), total);
  if (total <= 1) return [1];
  const keep = new Set<number>([1, total, current]);
  if (current - 1 > 1) keep.add(current - 1);
  if (current + 1 < total) keep.add(current + 1);
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | '…')[] = [];
  let prev = 0;
  for (const n of sorted) {
    if (n - prev > 1) out.push('…');
    out.push(n);
    prev = n;
  }
  return out;
});

function submitJump() {
  const text = jumpText.value.trim();
  if (!text) return;
  const n = Number(text);
  jumpText.value = '';
  if (!Number.isFinite(n)) return;
  // 越界输入收敛到首/末页，而不是静默忽略
  const target = Math.min(Math.max(1, Math.floor(n)), Math.max(1, props.totalPages));
  if (target !== props.page) emit('update:page', target);
}

watch(() => props.page, () => { jumpText.value = ''; });
</script>

<style scoped>
.pager-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 12px 0 4px;
  font-size: var(--fs-xs);
  color: var(--pc-text-2);
  line-height: 1;
}

.pager-info {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px;
  white-space: nowrap;
  color: var(--pc-text-3);
  font-variant-numeric: tabular-nums;
}

.pager-info b {
  color: var(--pc-text);
  font-weight: 600;
}

.pager-extra {
  margin-left: 4px;
  color: var(--pc-text-3);
}

.pager-sep {
  margin: 0 4px;
  color: var(--pc-border-strong);
}

.pager-hint {
  opacity: 0.86;
}

/* 浏览方式分段开关 */
.pager-modes {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 999px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
}

.pager-modes button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--pc-text-3);
  font-family: inherit;
  font-size: var(--fs-2xs);
  line-height: 1;
  padding: 5px 11px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s ease, background 0.14s ease;
}

.pager-modes button:hover {
  color: var(--pc-text);
}

.pager-modes button.active {
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(var(--pc-primary-rgb), 0.28);
}

/* 页码与前后翻页 */
.pager-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.pager-step,
.pager-num {
  appearance: none;
  min-width: 30px;
  height: 30px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--pc-text-2);
  font-family: inherit;
  font-size: var(--fs-xs);
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.pager-num:hover:not(:disabled),
.pager-step:hover:not(:disabled) {
  color: var(--pc-text);
  background: var(--pc-surface-2);
  border-color: var(--pc-border);
}

.pager-num.loaded {
  color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.08);
}

.pager-num.active {
  background: var(--pc-primary);
  border-color: transparent;
  color: #fff;
  font-weight: 600;
  box-shadow: 0 6px 14px -8px rgba(var(--pc-primary-rgb), 0.9);
}

.pager-num.active:hover {
  background: var(--pc-primary);
  color: #fff;
}

.pager-step:disabled,
.pager-num:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.pager-gap {
  min-width: 18px;
  text-align: center;
  color: var(--pc-text-3);
  letter-spacing: 0.5px;
}

.pager-jump {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 6px;
  color: var(--pc-text-3);
  font-size: var(--fs-2xs);
  white-space: nowrap;
}

.pager-jump input {
  width: 44px;
  height: 28px;
  padding: 0 4px;
  border-radius: 8px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text);
  font-family: inherit;
  font-size: var(--fs-xs);
  font-variant-numeric: tabular-nums;
  text-align: center;
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.pager-jump input::placeholder {
  color: var(--pc-text-3);
}

.pager-jump input:focus {
  border-color: var(--pc-primary);
  box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.16);
}

.pager-size {
  width: 96px;
}

.pager-more {
  flex-shrink: 0;
}

.pager-end {
  color: var(--pc-text-3);
  font-size: var(--fs-2xs);
  white-space: nowrap;
}

/* 紧凑模式：纵向排列，适配 224px 素材侧栏 */
.pager-bar.compact {
  flex-direction: column;
  gap: 6px;
  padding: 8px 0 4px;
}

.pager-compact-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 28px;
}

.pager-bar.compact .pager-info {
  white-space: normal;
  justify-content: center;
  font-size: var(--fs-2xs);
}

.pager-bar.compact .pager-step {
  min-width: 28px;
  height: 28px;
}

.pager-count {
  min-width: 52px;
  text-align: center;
  font-size: var(--fs-xs);
  color: var(--pc-text-2);
  font-variant-numeric: tabular-nums;
}

.pager-bar.compact .pager-end {
  font-size: var(--fs-2xs);
}

@media (max-width: 640px) {
  .pager-bar:not(.compact) {
    gap: 8px 8px;
  }

  .pager-jump,
  .pager-hint {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pager-modes button,
  .pager-num,
  .pager-step,
  .pager-jump input {
    transition: none;
  }
}
</style>

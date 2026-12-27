<template>
  <n-modal v-model:show="visible" :mask-closable="true" transform-origin="center">
    <div v-if="detail" class="detail-shell glass-panel" :class="{ 'info-hidden': infoCollapsed }">
      <!-- 弹窗级关闭：固定在右上角 -->
      <button class="shell-close" title="关闭 (Esc)" @click="visible = false">
        <X :size="16" />
      </button>

      <!-- 左侧原图浏览舞台（支持左右切换 & 键盘方向键 & 底部缩略图条） -->
      <div class="detail-stage">
        <div class="stage-bar" :class="{ 'has-close-pad': infoCollapsed }">
          <div class="stage-meta mono">
            <span v-if="listIds.length > 1" class="idx-pill">{{ currentIndex + 1 }} / {{ listIds.length }}</span>
            <span>{{ detail.width || naturalW || '?' }} × {{ detail.height || naturalH || '?' }}</span>
            <span v-if="detail.ratio">· {{ detail.ratio }}</span>
            <span v-if="detail.bytes">· {{ fmtBytes(detail.bytes) }}</span>
          </div>
          <div class="stage-tools">
            <span v-if="listIds.length > 1" class="kbd-hint muted-3">← / → 切图 · 滚轮缩放 · 双击放大</span>
            <span v-else class="kbd-hint muted-3">滚轮缩放 · 双击放大</span>
            <n-button
              v-if="hasRefs"
              size="tiny"
              :type="compareMode ? 'primary' : 'default'"
              :secondary="compareMode"
              :quaternary="!compareMode"
              title="与参考图拉帘对比 (C)"
              @click="toggleCompareMode"
            >
              <template #icon><ArrowLeftRight :size="13" /></template>
              参考对比
            </n-button>
            <div v-if="hasRefs" class="tool-sep" />
            <n-button size="tiny" quaternary :disabled="compareMode" title="缩小 (-)" @click="stepZoom(-0.25)">
              <ZoomOut :size="14" />
            </n-button>
            <button
              type="button"
              class="zoom-pill mono"
              :disabled="compareMode"
              title="点击恢复适应窗口 (0 / Space)"
              @click="fitZoom"
            >
              {{ compareMode ? '对比' : `${Math.round(zoom * 100)}%` }}
            </button>
            <n-button size="tiny" quaternary :disabled="compareMode" title="放大 (+)" @click="stepZoom(0.25)">
              <ZoomIn :size="14" />
            </n-button>
            <n-button
              v-if="!compareMode && actualZoomScale > 1.05"
              size="tiny"
              :type="isNearActual ? 'primary' : 'default'"
              quaternary
              title="原图 1:1 像素尺寸 (1)"
              @click="toggleActualSize"
            >
              1:1
            </n-button>
            <n-button
              v-if="!compareMode"
              size="tiny"
              :type="zoom === 1 && panX === 0 && panY === 0 ? 'primary' : 'default'"
              quaternary
              title="适应窗口 (0 / Space)"
              @click="fitZoom"
            >
              适应
            </n-button>
            <div class="tool-sep" />
            <n-button
              size="tiny"
              quaternary
              :title="infoCollapsed ? '展开信息栏 (I)' : '收起信息栏，全屏看图 (I)'"
              @click="toggleInfoPanel"
            >
              <PanelRightOpen v-if="infoCollapsed" :size="15" />
              <PanelRightClose v-else :size="15" />
            </n-button>
          </div>
        </div>

        <div
          ref="canvasEl"
          class="stage-canvas"
          :class="{ pannable: canPan, panning: dragging }"
          @wheel.prevent="onWheel"
          @pointerdown="onPanStart"
          @pointermove="onPanMove"
          @pointerup="onPanEnd"
          @pointercancel="onPanEnd"
          @lostpointercapture="onPanEnd"
          @dblclick="onStageDblClick"
        >
          <!-- 左切换按钮 -->
          <button
            v-if="hasPrev"
            class="nav-arrow left"
            title="上一张 (←)"
            @pointerdown.stop
            @dblclick.stop
            @click.stop="goPrev"
          >
            <ChevronLeft :size="24" />
          </button>

          <!-- 拉帘对比模式（参考图 vs 生成结果） -->
          <div
            v-if="compareMode && activeRef"
            ref="compareEl"
            class="compare-wrap"
            @pointerdown.stop="onCompareDown"
            @pointermove.stop="onCompareMove"
            @pointerup.stop="onCompareUp"
            @pointercancel.stop="onCompareUp"
            @dblclick.stop="comparePos = 50"
          >
            <img :src="detail.url" :alt="detail.file" class="compare-base" draggable="false" />
            <div class="compare-before" :style="{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }">
              <img :src="activeRef.url" :alt="activeRef.name || 'ref'" draggable="false" />
            </div>
            <div class="compare-divider" :style="{ left: `${comparePos}%` }">
              <div class="compare-knob">
                <ArrowLeftRight :size="14" />
              </div>
            </div>
            <span class="compare-badge left">参考图{{ (detail.refs?.length || 0) > 1 ? ` #${compareRefIdx + 1}` : '' }}</span>
            <span class="compare-badge right">生成结果</span>
          </div>

          <!-- 常规缩放看图模式 -->
          <template v-else>
            <!-- 原图加载中提示（大尺寸原图下载时避免空白） -->
            <div v-if="imgLoading" class="stage-loading">
              <n-spin size="medium" />
            </div>

            <img
              :key="detail.id"
              ref="imgEl"
              :src="detail.url"
              :alt="detail.file"
              class="stage-img"
              :class="{ smooth: smoothZoom, loading: imgLoading }"
              draggable="false"
              :style="imgTransformStyle"
              @load="onImgLoad"
              @error="imgLoading = false"
            />
          </template>

          <!-- 多参考图切换胶囊（独立于对比 / 常规看图分支） -->
          <div v-if="compareMode && (detail.refs?.length || 0) > 1" class="compare-ref-bar glass-panel" @pointerdown.stop>
            <button
              v-for="(r, idx) in detail.refs"
              :key="idx"
              type="button"
              class="compare-ref-btn"
              :class="{ active: compareRefIdx === idx }"
              @click="compareRefIdx = idx"
            >
              <img :src="r.url" :alt="r.name || 'ref'" />
              <span>#{{ idx + 1 }}</span>
            </button>
          </div>

          <!-- 右切换按钮 -->
          <button
            v-if="hasNext"
            class="nav-arrow right"
            title="下一张 (→)"
            @pointerdown.stop
            @dblclick.stop
            @click.stop="goNext"
          >
            <ChevronRight :size="24" />
          </button>
        </div>

        <!-- 快捷缩略图胶片条 -->
        <div v-if="filmstripItems.length > 1" ref="stripRef" class="filmstrip">
          <button
            v-for="item in filmstripItems"
            :key="item.id"
            class="strip-item"
            :class="{ active: item.id === detail.id }"
            @click="jumpTo(item.id)"
          >
            <img :src="item.thumb" loading="lazy" />
          </button>
        </div>

        <div class="stage-foot">
          <n-button size="small" :type="detail.favorite ? 'warning' : 'default'" secondary @click="toggleFav">
            <template #icon><Heart :size="14" :fill="detail.favorite ? 'currentColor' : 'none'" /></template>
            {{ detail.favorite ? '已收藏' : '收藏' }}
          </n-button>
          <n-button size="small" type="primary" @click="restoreAndRegen">
            <template #icon><RotateCcw :size="14" /></template>
            恢复参数再次生成
          </n-button>
          <n-button size="small" secondary @click="useAsRef">
            <template #icon><ImagePlus :size="14" /></template>
            用作参考图
          </n-button>
          <n-button size="small" secondary :disabled="Boolean(detail.deletedAt)" @click="openReverse">反推提示词</n-button>
          <n-button size="small" secondary @click="sendCanvas">
            <template #icon><InfinityIcon :size="14" /></template>
            发送到画布
          </n-button>
          <n-button size="small" secondary @click="setAsBackground">
            <template #icon><Wallpaper :size="14" /></template>
            设为背景
          </n-button>
          <n-button size="small" secondary tag="a" :href="`${detail.url}?download=1`" :download="detail.file">
            <template #icon><Download :size="14" /></template>
            下载原图
          </n-button>
          <div class="foot-spacer" />
          <template v-if="detail.deletedAt">
            <n-button size="small" type="success" secondary :loading="deleting" @click="restoreCurrent">
              <template #icon><RotateCcw :size="14" /></template>
              恢复原图
            </n-button>
            <n-popconfirm @positive-click="purgeCurrent">
              <template #trigger>
                <n-button size="small" type="error" :loading="deleting">
                  <template #icon><Trash2 :size="14" /></template>
                  彻底删除
                </n-button>
              </template>
              确定永久删除磁盘文件？此操作无法恢复。
            </n-popconfirm>
          </template>
          <n-button
            v-else
            size="small"
            type="error"
            secondary
            :loading="deleting"
            title="移入回收站 (Delete)"
            @click="trashCurrent"
          >
            <template #icon><Trash2 :size="14" /></template>
            删除
          </n-button>
        </div>
      </div>

      <!-- 右侧完整元信息（支持一键收起进入沉浸看图） -->
      <div v-if="!infoCollapsed" class="detail-info">
        <div class="info-head">
          <div class="info-file mono" :title="detail.file">{{ detail.file }}</div>
          <div class="info-badges">
            <n-tag v-if="detail.model" size="small" type="primary" :bordered="false">{{ detail.model }}</n-tag>
            <n-tag v-if="detail.provider" size="small" :bordered="false">{{ providerName(detail.provider) }}</n-tag>
            <n-tag v-if="detail.mode === 'edit'" size="small" type="info" :bordered="false">参考图生图</n-tag>
          </div>
        </div>

        <div ref="infoScrollEl" class="info-scroll">
          <div class="block">
            <div class="block-head">
              <span>提示词</span>
              <n-button v-if="detail.prompt" text size="tiny" type="primary" @click="copyText(detail.prompt)">
                <template #icon><Copy :size="12" /></template>复制
              </n-button>
            </div>
            <div class="prompt-box" :class="{ expanded: pExpanded }">{{ detail.prompt ? cleanPrompt(detail.prompt) : '（历史导入图片，无记录提示词）' }}</div>
            <button v-if="isLongPrompt(detail.prompt, 120, 6)" class="prompt-more" @click="pExpanded = !pExpanded">
              {{ pExpanded ? '收起' : '展开全文' }}
            </button>
          </div>

          <div v-if="detail.negativePrompt" class="block">
            <div class="block-head">
              <span>负面提示词</span>
              <n-button text size="tiny" @click="copyText(detail.negativePrompt)">复制</n-button>
            </div>
            <div class="prompt-box muted">{{ cleanPrompt(detail.negativePrompt) }}</div>
          </div>

          <div v-if="detail.revisedPrompt" class="block">
            <div class="block-head">
              <span>上游改写提示词</span>
              <n-button text size="tiny" @click="copyText(detail.revisedPrompt)">复制</n-button>
            </div>
            <div class="prompt-box muted" :class="{ expanded: rExpanded }">{{ cleanPrompt(detail.revisedPrompt) }}</div>
            <button v-if="isLongPrompt(detail.revisedPrompt, 100, 4)" class="prompt-more" @click="rExpanded = !rExpanded">
              {{ rExpanded ? '收起' : '展开全文' }}
            </button>
          </div>

          <div v-if="detail.refs && detail.refs.length" class="block">
            <div class="block-head">
              <span>参考图 ({{ detail.refs.length }})</span>
              <n-button text size="tiny" type="primary" @click="toggleCompareMode">
                {{ compareMode ? '退出对比' : '拉帘对比' }}
              </n-button>
            </div>
            <div class="refs-strip">
              <button
                v-for="(r, i) in detail.refs"
                :key="i"
                type="button"
                class="ref-thumb"
                :class="{ active: compareMode && compareRefIdx === i }"
                title="点击与生成图拉帘对比"
                @click="openCompareWith(i)"
              >
                <img :src="r.url" alt="ref" />
              </button>
            </div>
          </div>

          <div class="block">
            <div class="block-head"><span>项目归类</span></div>
            <n-select
              size="small"
              clearable
              :value="detail.projectId"
              :options="projectOptions"
              placeholder="未分类"
              @update:value="updateProject"
            />
          </div>

          <div class="block">
            <div class="block-head"><span>标签</span></div>
            <n-dynamic-tags :value="detail.tags" @update:value="updateTags" />
          </div>

          <div class="block">
            <div class="block-head"><span>备注</span></div>
            <n-input
              v-model:value="noteDraft"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="记录这张图的想法或修改要点…"
              @blur="saveNote"
            />
          </div>

          <div class="kv-grid">
            <div class="kv"><span>生成时间</span><b>{{ fmtTime(detail.createdAt) }}</b></div>
            <div class="kv"><span>耗时</span><b>{{ fmtDuration(detail.elapsed) }}</b></div>
            <div class="kv"><span>请求尺寸</span><b class="mono">{{ detail.size || '-' }}</b></div>
            <div class="kv"><span>实际像素</span><b class="mono">{{ detail.width }}×{{ detail.height }}</b></div>
          </div>

          <n-collapse>
            <n-collapse-item title="请求参数 (Params)" name="params">
              <pre class="json-pre">{{ pretty(detail.params) }}</pre>
            </n-collapse-item>
            <n-collapse-item title="上游响应信息 (Response)" name="response">
              <pre class="json-pre">{{ pretty(detail.response) }}</pre>
            </n-collapse-item>
          </n-collapse>
        </div>
      </div>
    </div>
    <div v-else class="detail-fallback" aria-hidden="true" />
  </n-modal>
  <PromptAssistantModal v-model:show="reverseShow" operation="reverse" :image="reverseImage" @apply="applyReverse" />
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import {
  X, ChevronLeft, ChevronRight, Heart, RotateCcw, ImagePlus,
  Infinity as InfinityIcon, Wallpaper, Download, Copy,
  ZoomIn, ZoomOut, PanelRightClose, PanelRightOpen, ArrowLeftRight, Trash2,
} from 'lucide-vue-next';
import { get, post, patch, fmtBytes, fmtDuration, fmtTime, cleanPrompt, copyToClipboard } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { ImageItem } from '@/types';
import type { LlmImageInput } from '@/llm-types';
import PromptAssistantModal from './PromptAssistantModal.vue';

const props = defineProps<{
  show: boolean;
  imageId: number | null;
  imageIds?: number[];
  /** 可选缩略图映射，供底部胶片条使用 */
  items?: ImageItem[];
}>();

const emit = defineEmits<{
  (e: 'update:show', v: boolean): void;
  (e: 'update:imageId', id: number): void;
  (e: 'updated', item: ImageItem): void;
  (e: 'deleted', payload: { id: number; action: 'trash' | 'restore' | 'purge' }): void;
}>();

const visible = computed({
  get: () => props.show,
  set: (v) => emit('update:show', v),
});

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const reverseShow = ref(false), reverseImage = ref<LlmImageInput | null>(null);
function openReverse() { if (!detail.value) return; reverseImage.value = { imageId: detail.value.id, kind: 'image', file: detail.value.file, url: detail.value.url, name: detail.value.file }; reverseShow.value = true; }
async function applyReverse(prompt: string, _original: string, image?: LlmImageInput) { let refs: import('@/types').RefItem[] = []; if (image) { try { const response = await post<{ ref: import('@/types').RefItem }>('/api/references', image.dataUrl ? { data: image.dataUrl, name: image.name } : { ref: image }); refs = [response.ref]; } catch (failure: any) { msg.error(`参考图添加失败：${failure.message}，提示词仍可使用`); } } studio.sendToCreate({ prompt, ...(refs.length ? { refs } : {}) }); visible.value = false; router.push('/create'); }

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 8;

const activeId = ref<number | null>(null);
const detail = ref<ImageItem | null>(null);
const pExpanded = ref(false);
const rExpanded = ref(false);
const infoCollapsed = ref(false);
const imgLoading = ref(false);
const deleting = ref(false);

// 图生图拉帘对比状态
const compareMode = ref(false);
const compareRefIdx = ref(0);
const comparePos = ref(50);
const compareEl = ref<HTMLElement | null>(null);
let compareDragging = false;

const hasRefs = computed(() => Boolean(detail.value?.refs && detail.value.refs.length > 0));
const activeRef = computed(() => detail.value?.refs?.[compareRefIdx.value] || detail.value?.refs?.[0] || null);

function toggleCompareMode() {
  if (!hasRefs.value) return;
  compareMode.value = !compareMode.value;
  if (compareMode.value) {
    compareRefIdx.value = 0;
    comparePos.value = 50;
  } else {
    nextTick(measureStageAndImg);
  }
}

function openCompareWith(idx: number) {
  compareRefIdx.value = idx;
  if (!compareMode.value) {
    compareMode.value = true;
    comparePos.value = 50;
  }
}

function updateCompareByClientX(clientX: number) {
  const el = compareEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return;
  const pct = ((clientX - rect.left) / rect.width) * 100;
  comparePos.value = Math.max(0, Math.min(100, Number(pct.toFixed(2))));
}

function onCompareDown(e: PointerEvent) {
  if (e.button !== 0) return;
  compareDragging = true;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  updateCompareByClientX(e.clientX);
}

function onCompareMove(e: PointerEvent) {
  if (!compareDragging) return;
  updateCompareByClientX(e.clientX);
}

function onCompareUp(e: PointerEvent) {
  if (!compareDragging) return;
  compareDragging = false;
  try { (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
}

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const dragging = ref(false);
const smoothZoom = ref(false);

const canvasEl = ref<HTMLElement | null>(null);
const imgEl = ref<HTMLImageElement | null>(null);
const stripRef = ref<HTMLElement | null>(null);
const infoScrollEl = ref<HTMLElement | null>(null);
const noteDraft = ref('');

function isLongPrompt(text?: string | null, minChars = 120, minLines = 6) {
  const s = cleanPrompt(text);
  if (!s) return false;
  return s.length > minChars || s.split('\n').length > minLines;
}

// 实时跟踪舞台和图片渲染盒尺寸，让 canPan / 1:1 / clampPan 始终精确
const stageSize = ref({ w: 0, h: 0 });
const imgBoxSize = ref({ w: 0, h: 0 });
const naturalW = ref(0);
const naturalH = ref(0);

let smoothTimer: ReturnType<typeof setTimeout> | null = null;
let stageRO: ResizeObserver | null = null;

function enableSmoothBriefly() {
  smoothZoom.value = true;
  if (smoothTimer) clearTimeout(smoothTimer);
  smoothTimer = setTimeout(() => {
    smoothZoom.value = false;
  }, 200);
}

function measureStageAndImg() {
  if (canvasEl.value) {
    stageSize.value = { w: canvasEl.value.clientWidth, h: canvasEl.value.clientHeight };
  }
  if (imgEl.value) {
    imgBoxSize.value = { w: imgEl.value.offsetWidth, h: imgEl.value.offsetHeight };
  }
}

function bindStageObserver() {
  stageRO?.disconnect();
  if (!canvasEl.value) return;
  measureStageAndImg();
  stageRO = new ResizeObserver(() => {
    measureStageAndImg();
    clampPan();
  });
  stageRO.observe(canvasEl.value);
}

watch(canvasEl, () => {
  bindStageObserver();
});

const imgTransformStyle = computed(() => ({
  transform: `translate3d(${panX.value}px, ${panY.value}px, 0) scale(${zoom.value})`,
}));

/** 原图 1:1 真实像素对应的 zoom 倍率 */
const actualZoomScale = computed(() => {
  const rw = imgBoxSize.value.w;
  const nw = naturalW.value || detail.value?.width || 0;
  if (!rw || !nw) return 1;
  return Math.max(1, Math.min(MAX_ZOOM, nw / rw));
});

const isNearActual = computed(() => (
  actualZoomScale.value > 1.05 && Math.abs(zoom.value - actualZoomScale.value) < 0.08
));

/** 图片放大后在任一轴超出舞台范围时即可拖拽平移 */
const canPan = computed(() => {
  if (compareMode.value || zoom.value <= 1.001) return false;
  const sw = stageSize.value.w;
  const sh = stageSize.value.h;
  const bw = imgBoxSize.value.w;
  const bh = imgBoxSize.value.h;
  if (!sw || !sh || !bw || !bh) return zoom.value > 1.001;
  return bw * zoom.value > sw + 2 || bh * zoom.value > sh + 2;
});

const listIds = computed(() => {
  if (props.items?.length) return props.items.map((i) => i.id);
  if (props.imageIds?.length) return props.imageIds;
  return activeId.value ? [activeId.value] : [];
});

const currentIndex = computed(() => {
  if (!activeId.value) return -1;
  return listIds.value.indexOf(activeId.value);
});

const hasPrev = computed(() => currentIndex.value > 0);
const hasNext = computed(() => currentIndex.value >= 0 && currentIndex.value < listIds.value.length - 1);

/** 胶片条只展示当前图前后各 12 张，既轻量又能快速跳跃 */
const filmstripItems = computed(() => {
  if (!props.items?.length || currentIndex.value < 0) return [];
  const start = Math.max(0, currentIndex.value - 12);
  const end = Math.min(props.items.length, currentIndex.value + 13);
  return props.items.slice(start, end).map((i) => ({ id: i.id, thumb: `${i.thumb}?w=256`, url: i.url }));
});

const projectOptions = computed(() => studio.projects.map((p) => ({ label: p.name, value: p.id })));

function providerName(id: string) {
  return studio.providerMap.get(id)?.name || id;
}

function pretty(v: unknown) {
  if (!v || (typeof v === 'object' && !Object.keys(v as object).length)) return '{}';
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

function resetTransform(animate = false) {
  dragging.value = false;
  if (animate) enableSmoothBriefly();
  else smoothZoom.value = false;
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function scrollFilmstripActive() {
  nextTick(() => {
    const active = stripRef.value?.querySelector('.strip-item.active') as HTMLElement | null;
    active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  });
}

function preloadNeighbors() {
  if (!props.items?.length || currentIndex.value < 0) return;
  for (const offset of [-1, 1]) {
    const nb = props.items[currentIndex.value + offset];
    if (nb?.url) {
      const img = new Image();
      img.src = nb.url;
    }
  }
}

async function load(id: number) {
  // 每次切图或打开弹窗都彻底重置缩放、平移、对比与折叠状态，避免上一张偏移导致下一张看不见
  resetTransform(false);
  compareMode.value = false;
  compareRefIdx.value = 0;
  comparePos.value = 50;
  pExpanded.value = false;
  rExpanded.value = false;
  if (infoScrollEl.value) infoScrollEl.value.scrollTop = 0;
  imgLoading.value = true;
  naturalW.value = 0;
  naturalH.value = 0;

  // 先用 items 里的基本信息即时展示，零白屏闪烁
  const cached = props.items?.find((i) => i.id === id);
  if (cached) {
    detail.value = { ...cached };
    noteDraft.value = cached.note || '';
    if (cached.width) naturalW.value = cached.width;
    if (cached.height) naturalH.value = cached.height;
  }
  scrollFilmstripActive();
  nextTick(() => {
    if (imgEl.value?.complete && imgEl.value.naturalWidth > 0) {
      onImgLoad();
    }
  });
  try {
    const r = await get(`/api/images/${id}`);
    if (activeId.value !== id) return; // 防止快速连续切图时旧请求回写
    detail.value = r.item;
    noteDraft.value = r.item?.note || '';
    if (r.item?.width) naturalW.value = r.item.width;
    if (r.item?.height) naturalH.value = r.item.height;
    preloadNeighbors();
  } catch (err: any) {
    msg.error(err.message || '读取详情失败');
  }
}

function onImgLoad() {
  imgLoading.value = false;
  if (imgEl.value) {
    naturalW.value = imgEl.value.naturalWidth || naturalW.value;
    naturalH.value = imgEl.value.naturalHeight || naturalH.value;
  }
  nextTick(() => {
    measureStageAndImg();
    clampPan();
  });
}

function jumpTo(id: number) {
  if (id === activeId.value) return;
  activeId.value = id;
  emit('update:imageId', id);
  load(id);
}

function goPrev() {
  if (hasPrev.value) jumpTo(listIds.value[currentIndex.value - 1]);
}

function goNext() {
  if (hasNext.value) jumpTo(listIds.value[currentIndex.value + 1]);
}

function toggleInfoPanel() {
  infoCollapsed.value = !infoCollapsed.value;
  nextTick(() => {
    measureStageAndImg();
    clampPan();
  });
}

function onKeyDown(e: KeyboardEvent) {
  if (!visible.value || reverseShow.value) return;
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { e.preventDefault(); goPrev(); }
  else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); goNext(); }
  else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFav(); }
  else if (e.key === 'c' || e.key === 'C') { if (hasRefs.value) { e.preventDefault(); toggleCompareMode(); } }
  else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); toggleInfoPanel(); }
  else if (e.key === ' ' || e.key === '0') { if (!compareMode.value) { e.preventDefault(); fitZoom(); } }
  else if (e.key === '1') { if (!compareMode.value) { e.preventDefault(); toggleActualSize(); } }
  else if (e.key === '+' || e.key === '=') { if (!compareMode.value) { e.preventDefault(); stepZoom(0.25); } }
  else if (e.key === '-' || e.key === '_') { if (!compareMode.value) { e.preventDefault(); stepZoom(-0.25); } }
  else if (e.key === 'Delete') {
    if (detail.value && !detail.value.deletedAt && !deleting.value) {
      e.preventDefault();
      trashCurrent();
    }
  }
}

watch(() => props.imageId, (id) => {
  if (id && id !== activeId.value) {
    activeId.value = id;
    if (props.show) load(id);
    else resetTransform(false);
  }
}, { immediate: true });

watch(() => props.show, (s) => {
  if (s) {
    window.addEventListener('keydown', onKeyDown);
    const target = props.imageId ?? activeId.value;
    if (target) {
      activeId.value = target;
      load(target);
    }
    nextTick(bindStageObserver);
  } else {
    window.removeEventListener('keydown', onKeyDown);
    dragging.value = false;
    stageRO?.disconnect();
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown);
  stageRO?.disconnect();
  if (smoothTimer) clearTimeout(smoothTimer);
});

/** 以画布中心为界，把平移量夹在图片超出容器的范围内，确保始终在可视区域内 */
function clampPan() {
  const canvas = canvasEl.value;
  const img = imgEl.value;
  if (!canvas || !img) return;
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const overflowX = Math.max(0, (img.offsetWidth * zoom.value - cw) / 2);
  const overflowY = Math.max(0, (img.offsetHeight * zoom.value - ch) / 2);
  panX.value = overflowX > 0 ? Math.min(overflowX, Math.max(-overflowX, panX.value)) : 0;
  panY.value = overflowY > 0 ? Math.min(overflowY, Math.max(-overflowY, panY.value)) : 0;
}

function setZoom(next: number, animate = false, anchor?: { cx: number; cy: number }) {
  const prev = zoom.value;
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(next.toFixed(3))));
  if (animate) enableSmoothBriefly();
  else smoothZoom.value = false;

  if (clamped <= 1) {
    zoom.value = clamped;
    panX.value = 0;
    panY.value = 0;
    return;
  }

  if (anchor && prev > 0) {
    const k = clamped / prev;
    panX.value = anchor.cx - (anchor.cx - panX.value) * k;
    panY.value = anchor.cy - (anchor.cy - panY.value) * k;
  } else if (prev > 0) {
    const k = clamped / prev;
    panX.value *= k;
    panY.value *= k;
  }
  zoom.value = clamped;
  measureStageAndImg();
  clampPan();
}

function stepZoom(delta: number) {
  setZoom(zoom.value + delta, true);
}

/** 适应窗口：zoom = 1 时图片通过 CSS max-width/max-height 完整铺满可视舞台 */
function fitZoom() {
  resetTransform(true);
}

/** 切换 1:1 原图真实像素尺寸 */
function toggleActualSize() {
  measureStageAndImg();
  if (isNearActual.value || actualZoomScale.value <= 1.05) {
    fitZoom();
  } else {
    setZoom(actualZoomScale.value, true);
  }
}

/** 双击图片：已放大则一键适应窗口；适应状态则以点击位置为锚点平滑放大 */
function onStageDblClick(e: MouseEvent) {
  if (compareMode.value) return;
  if (zoom.value > 1.05) {
    fitZoom();
    return;
  }
  measureStageAndImg();
  const canvas = canvasEl.value;
  const targetZoom = Math.min(MAX_ZOOM, Math.max(2, Math.min(actualZoomScale.value, 3)));
  if (canvas) {
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    setZoom(targetZoom, true, { cx, cy });
  } else {
    setZoom(targetZoom, true);
  }
}

let panStart = { x: 0, y: 0, px: 0, py: 0, pointerId: -1 };

function onPanStart(e: PointerEvent) {
  if (e.button !== 0 && e.button !== 1) return;
  if (!canPan.value) return;
  e.preventDefault();
  smoothZoom.value = false;
  dragging.value = true;
  panStart = { x: e.clientX, y: e.clientY, px: panX.value, py: panY.value, pointerId: e.pointerId };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onPanMove(e: PointerEvent) {
  if (!dragging.value) return;
  panX.value = panStart.px + (e.clientX - panStart.x);
  panY.value = panStart.py + (e.clientY - panStart.y);
  clampPan();
}

function onPanEnd(e: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  try {
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  } catch { /* ignore */ }
}

function onWheel(e: WheelEvent) {
  if (compareMode.value) return;
  const canvas = canvasEl.value;
  if (!canvas) return;
  smoothZoom.value = false;
  // 乘法缩放比固定步长更自然（兼容鼠标滚轮与触控板精细滚动）
  const intensity = Math.min(1, Math.max(0.25, Math.abs(e.deltaY) / 100));
  const factor = e.deltaY < 0 ? 1 + 0.16 * intensity : 1 / (1 + 0.16 * intensity);
  const next = zoom.value * factor;
  const rect = canvas.getBoundingClientRect();
  const cx = e.clientX - rect.left - rect.width / 2;
  const cy = e.clientY - rect.top - rect.height / 2;
  setZoom(next, false, { cx, cy });
}

async function toggleFav() {
  if (!detail.value) return;
  const r = await patch(`/api/images/${detail.value.id}`, { favorite: !detail.value.favorite });
  detail.value = r.item;
  emit('updated', r.item);
}

async function updateProject(pid: string | null) {
  if (!detail.value) return;
  const r = await patch(`/api/images/${detail.value.id}`, { projectId: pid });
  detail.value = r.item;
  emit('updated', r.item);
}

async function updateTags(tags: string[]) {
  if (!detail.value) return;
  const r = await patch(`/api/images/${detail.value.id}`, { tags });
  detail.value = r.item;
  emit('updated', r.item);
}

async function saveNote() {
  if (!detail.value || noteDraft.value === detail.value.note) return;
  const r = await patch(`/api/images/${detail.value.id}`, { note: noteDraft.value });
  detail.value = r.item;
  emit('updated', r.item);
  msg.success('备注已保存');
}

function copyText(text: string) {
  copyToClipboard(text).then(() => msg.success('已复制'));
}

function restoreAndRegen() {
  if (!detail.value) return;
  const d = detail.value;
  const p = (d.params || {}) as Record<string, any>;
  studio.sendToCreate({
    prompt: d.prompt,
    negativePrompt: d.negativePrompt,
    modelId: d.modelId,
    modelName: d.model,
    providerId: d.provider || null,
    params: {
      size: p.size || d.size || undefined,
      quality: p.quality,
      format: p.format,
      background: p.background,
      n: p.n,
    },
    refs: d.refs || [],
    projectId: d.projectId,
  });
  visible.value = false;
  router.push('/create');
  msg.success('已恢复全部参数到创作页');
}

function useAsRef() {
  if (!detail.value) return;
  const d = detail.value;
  studio.sendToCreate({
    refs: [{ kind: 'image', file: d.file, url: d.url, name: d.file }],
  });
  visible.value = false;
  router.push('/create');
  msg.success('已添加到参考图');
}

function sendCanvas() {
  if (!detail.value) return;
  studio.sendToCanvas([detail.value]);
  visible.value = false;
  router.push('/canvas');
  msg.success('已发送到无限画布');
}

async function runSingleRemove(action: 'trash' | 'restore' | 'purge') {
  if (!detail.value || deleting.value) return;
  const id = detail.value.id;
  // 先在父级移除该项前算好下一张图 ID，删完平滑切到下一张
  const ids = listIds.value;
  const idx = ids.indexOf(id);
  const nextId = idx >= 0 ? (ids[idx + 1] ?? ids[idx - 1] ?? null) : null;
  deleting.value = true;
  try {
    const r = await post('/api/images/batch', { ids: [id], action });
    if (r.facets) studio.facets = r.facets;
    emit('deleted', { id, action });
    msg.success(action === 'trash' ? '已移入回收站' : action === 'restore' ? '已从回收站恢复' : '已彻底删除');
    if (nextId && nextId !== id) {
      jumpTo(nextId);
    } else {
      visible.value = false;
    }
  } catch (err: any) {
    msg.error(err.message || '操作失败');
  } finally {
    deleting.value = false;
  }
}

function trashCurrent() { return runSingleRemove('trash'); }
function restoreCurrent() { return runSingleRemove('restore'); }
function purgeCurrent() { return runSingleRemove('purge'); }

function setAsBackground() {
  if (!detail.value) return;
  studio.updateTheme({ bgImage: detail.value.url, bgOpacity: 0.34, bgBlur: 10 });
  msg.success('已设为界面背景图片');
}
</script>

<style scoped>
.detail-fallback {
  display: none;
}

.detail-shell {
  position: relative;
  width: min(96vw, 1920px);
  height: 94vh;
  display: grid;
  grid-template-columns: 1fr 360px;
  overflow: hidden;
}

.detail-shell.info-hidden {
  grid-template-columns: 1fr;
}

.shell-close {
  position: absolute;
  top: 9px;
  right: 10px;
  z-index: 8;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface);
  backdrop-filter: blur(10px);
  color: var(--pc-text-2);
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.shell-close:hover {
  color: var(--pc-text);
  background: var(--pc-surface-2);
}

.detail-stage {
  display: flex;
  flex-direction: column;
  background: var(--pc-stage);
  border-right: 1px solid var(--pc-border);
  min-width: 0;
  min-height: 0;
}

.detail-shell.info-hidden .detail-stage {
  border-right: none;
}

.stage-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--pc-border);
  flex-shrink: 0;
}

.stage-bar.has-close-pad {
  padding-right: 48px;
}

.stage-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--pc-text-2);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.idx-pill {
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
  font-weight: 700;
}

.kbd-hint {
  font-size: 11px;
  margin-right: 6px;
  white-space: nowrap;
}

@media (max-width: 1120px) {
  .kbd-hint {
    display: none;
  }
}

.stage-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.zoom-pill {
  min-width: 48px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--pc-text);
  font-size: 12px;
  text-align: center;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.zoom-pill:hover {
  background: var(--pc-surface-2);
  border-color: var(--pc-border);
}

.tool-sep {
  width: 1px;
  height: 14px;
  background: var(--pc-border-strong);
  margin: 0 2px;
}

.stage-canvas {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px 14px;
  touch-action: none;
  user-select: none;
}

.stage-canvas.pannable {
  cursor: grab;
}

.stage-canvas.panning {
  cursor: grabbing;
}

.stage-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.stage-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  border-radius: 8px;
  will-change: transform;
  transform-origin: center center;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35);
  transition: opacity 0.14s ease;
}

.stage-img.loading {
  opacity: 0.35;
}

/* 仅按钮/双击触发缩放时启用平滑动画，拖拽与滚轮缩放零延迟跟手 */
.stage-img.smooth {
  transition: transform 0.18s cubic-bezier(0.2, 0, 0, 1), opacity 0.14s ease;
}

/* 图生图拉帘对比 */
.compare-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  max-height: 100%;
  border-radius: 10px;
  overflow: hidden;
  cursor: ew-resize;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.38);
  touch-action: none;
  user-select: none;
}

.compare-base {
  display: block;
  max-width: 100%;
  max-height: calc(94vh - 180px);
  width: auto;
  height: auto;
  object-fit: contain;
  pointer-events: none;
}

.compare-before {
  position: absolute;
  inset: 0;
  background: var(--pc-stage);
  pointer-events: none;
}

.compare-before img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.compare-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-50%);
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 12px rgba(0, 0, 0, 0.55);
  pointer-events: none;
}

.compare-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: var(--pc-primary);
  border: 2px solid #fff;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
}

.compare-badge {
  position: absolute;
  top: 10px;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.72);
  backdrop-filter: blur(8px);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  pointer-events: none;
}

.compare-badge.left { left: 10px; }
.compare-badge.right { right: 10px; }

.compare-ref-bar {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
}

.compare-ref-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px 2px 2px;
  border-radius: 8px;
  border: 1.5px solid transparent;
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.compare-ref-btn.active {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}

.compare-ref-btn img {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  object-fit: cover;
  display: block;
}

.nav-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 5;
  width: 40px;
  height: 60px;
  border-radius: 12px;
  border: 1px solid var(--pc-border-strong);
  background: var(--pc-surface);
  color: var(--pc-text);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 0.16s ease, background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.nav-arrow:hover {
  opacity: 1;
  background: var(--pc-primary);
  border-color: var(--pc-primary);
  color: #fff;
}

.nav-arrow.left { left: 12px; }
.nav-arrow.right { right: 12px; }

.filmstrip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border-top: 1px solid var(--pc-border);
  overflow-x: auto;
  flex-shrink: 0;
}

.strip-item {
  width: 42px;
  height: 42px;
  flex-shrink: 0;
  padding: 0;
  border-radius: 7px;
  overflow: hidden;
  border: 2px solid transparent;
  background: var(--pc-surface-2);
  cursor: pointer;
  opacity: 0.58;
  transition: all 0.15s ease;
}

.strip-item:hover { opacity: 0.9; }
.strip-item.active {
  opacity: 1;
  border-color: var(--pc-primary);
  transform: scale(1.06);
}

.strip-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.stage-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 14px;
  border-top: 1px solid var(--pc-border);
  flex-shrink: 0;
}

.foot-spacer {
  flex: 1;
  min-width: 8px;
}

.detail-info {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 16px;
  gap: 12px;
}

.info-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 32px;
}

.info-file {
  font-size: 12px;
  color: var(--pc-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-badges {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.info-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 4px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-text-2);
}

.prompt-box {
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  max-height: 176px;
  overflow-y: auto;
}

.prompt-box.expanded {
  max-height: none;
  overflow-y: visible;
}

.prompt-box.muted {
  max-height: 120px;
}

.prompt-box.muted.expanded {
  max-height: none;
  overflow-y: visible;
}

.prompt-more {
  align-self: flex-start;
  margin-top: 4px;
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-primary);
  cursor: pointer;
}

.prompt-more:hover {
  text-decoration: underline;
}

.refs-strip {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ref-thumb {
  width: 56px;
  height: 56px;
  padding: 0;
  border-radius: 8px;
  overflow: hidden;
  border: 1.5px solid var(--pc-border);
  background: var(--pc-surface-2);
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;
}

.ref-thumb:hover,
.ref-thumb.active {
  border-color: var(--pc-primary);
  transform: scale(1.04);
}

.ref-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.kv-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.kv {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  font-size: 11px;
  color: var(--pc-text-3);
}

.kv b {
  font-size: 12px;
  color: var(--pc-text);
  font-weight: 500;
}

.json-pre {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  font-size: 11px;
  line-height: 1.45;
  overflow-x: auto;
  max-height: 220px;
}

@media (max-width: 900px) {
  .detail-shell {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(52vh, 1fr) minmax(0, 40vh);
    height: 94vh;
  }
  .detail-shell.info-hidden {
    grid-template-rows: 1fr;
  }
  .detail-stage {
    border-right: none;
    border-bottom: 1px solid var(--pc-border);
  }
  .detail-shell.info-hidden .detail-stage {
    border-bottom: none;
  }
}
</style>

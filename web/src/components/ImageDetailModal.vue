<template>
  <n-modal v-model:show="visible" :mask-closable="true" transform-origin="center">
    <div v-if="detail" class="detail-shell glass-panel">
      <!-- 弹窗级关闭：固定在右上角，不再藏在缩放工具组里 -->
      <button class="shell-close" title="关闭 (Esc)" @click="visible = false">
        <X :size="16" />
      </button>
      <!-- 左侧原图浏览舞台（支持左右切换 & 键盘方向键 & 底部缩略图条） -->
      <div class="detail-stage">
        <div class="stage-bar">
          <div class="stage-meta mono">
            <span v-if="listIds.length > 1" class="idx-pill">{{ currentIndex + 1 }} / {{ listIds.length }}</span>
            <span>{{ detail.width || '?' }} × {{ detail.height || '?' }}</span>
            <span v-if="detail.ratio">· {{ detail.ratio }}</span>
            <span>· {{ fmtBytes(detail.bytes) }}</span>
          </div>
          <div class="stage-tools">
            <span v-if="listIds.length > 1" class="kbd-hint muted-3">← / → 切图</span>
            <n-button size="tiny" quaternary @click="setZoom(zoom - 0.25)">-</n-button>
            <span class="mono" style="font-size: 12px">{{ Math.round(zoom * 100) }}%</span>
            <n-button size="tiny" quaternary @click="setZoom(zoom + 0.25)">+</n-button>
            <n-button size="tiny" quaternary title="适应窗口" @click="fitZoom">适应窗口</n-button>
          </div>
        </div>

        <div
          ref="canvasEl"
          class="stage-canvas"
          :class="{ pannable: zoom > 1, panning: dragging }"
          @wheel.prevent="onWheel"
          @pointerdown="onPanStart"
          @pointermove="onPanMove"
          @pointerup="onPanEnd"
          @pointercancel="onPanEnd"
        >
          <!-- 左切换按钮 -->
          <button
            v-if="hasPrev"
            class="nav-arrow left"
            title="上一张 (←)"
            @pointerdown.stop
            @click.stop="goPrev"
          >
            <ChevronLeft :size="24" />
          </button>

          <img
            :key="detail.id"
            :src="detail.url"
            :alt="detail.file"
            ref="imgEl"
            class="stage-img"
            draggable="false"
            :style="{ transform: `translate(${panX}px, ${panY}px) scale(${zoom})` }"
            @dblclick.stop="toggleZoomAt"
          />

          <!-- 右切换按钮 -->
          <button
            v-if="hasNext"
            class="nav-arrow right"
            title="下一张 (→)"
            @pointerdown.stop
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
        </div>
      </div>

      <!-- 右侧完整元信息 -->
      <div class="detail-info">
        <div class="info-head">
          <div class="info-file mono" :title="detail.file">{{ detail.file }}</div>
          <div class="info-badges">
            <n-tag v-if="detail.model" size="small" type="primary" :bordered="false">{{ detail.model }}</n-tag>
            <n-tag v-if="detail.provider" size="small" :bordered="false">{{ providerName(detail.provider) }}</n-tag>
            <n-tag v-if="detail.mode === 'edit'" size="small" type="info" :bordered="false">参考图生图</n-tag>
          </div>
        </div>

        <div class="info-scroll">
          <div class="block">
            <div class="block-head">
              <span>提示词</span>
              <n-button v-if="detail.prompt" text size="tiny" type="primary" @click="copyText(detail.prompt)">
                <template #icon><Copy :size="12" /></template>复制
              </n-button>
            </div>
            <div class="prompt-box" :class="{ expanded: pExpanded }">{{ detail.prompt ? cleanPrompt(detail.prompt) : '（历史导入图片，无记录提示词）' }}</div>
            <button v-if="(detail.prompt || '').length > 260" class="prompt-more" @click="pExpanded = !pExpanded">
              {{ pExpanded ? '收起' : '展开全文' }}
            </button>
          </div>

          <div v-if="detail.negativePrompt" class="block">
            <div class="block-head"><span>负面提示词</span></div>
            <div class="prompt-box muted">{{ cleanPrompt(detail.negativePrompt) }}</div>
          </div>

          <div v-if="detail.revisedPrompt" class="block">
            <div class="block-head">
              <span>上游改写提示词</span>
              <n-button text size="tiny" @click="copyText(detail.revisedPrompt)">复制</n-button>
            </div>
            <div class="prompt-box muted" :class="{ expanded: rExpanded }">{{ cleanPrompt(detail.revisedPrompt) }}</div>
            <button v-if="(detail.revisedPrompt || '').length > 260" class="prompt-more" @click="rExpanded = !rExpanded">
              {{ rExpanded ? '收起' : '展开全文' }}
            </button>
          </div>

          <div v-if="detail.refs && detail.refs.length" class="block">
            <div class="block-head"><span>参考图 ({{ detail.refs.length }})</span></div>
            <div class="refs-strip">
              <a v-for="(r, i) in detail.refs" :key="i" :href="r.url" target="_blank" class="ref-thumb">
                <img :src="r.url" alt="ref" />
              </a>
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
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import {
  X, ChevronLeft, ChevronRight, Heart, RotateCcw, ImagePlus,
  Infinity as InfinityIcon, Wallpaper, Download, Copy,
} from 'lucide-vue-next';
import { get, patch, fmtBytes, fmtDuration, fmtTime, cleanPrompt } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { ImageItem } from '@/types';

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
}>();

const visible = computed({
  get: () => props.show,
  set: (v) => emit('update:show', v),
});

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();

const activeId = ref<number | null>(null);
const detail = ref<ImageItem | null>(null);
const pExpanded = ref(false);
const panX = ref(0);
const panY = ref(0);
const dragging = ref(false);
const canvasEl = ref<HTMLElement | null>(null);
const imgEl = ref<HTMLImageElement | null>(null);
const rExpanded = ref(false);
const zoom = ref(1);
const noteDraft = ref('');
const stripRef = ref<HTMLElement | null>(null);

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
  zoom.value = 1;
  // 先用 items 里的基本信息即时展示，零白屏闪烁
  const cached = props.items?.find((i) => i.id === id);
  if (cached) {
    detail.value = { ...cached };
    noteDraft.value = cached.note || '';
  }
  try {
    const r = await get(`/api/images/${id}`);
    if (activeId.value !== id) return; // 防止快速连续切图时旧请求回写
    detail.value = r.item;
    noteDraft.value = r.item?.note || '';
    preloadNeighbors();
  } catch (err: any) {
    msg.error(err.message || '读取详情失败');
  }
}

function jumpTo(id: number) {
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

function onKeyDown(e: KeyboardEvent) {
  if (!visible.value) return;
  if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { e.preventDefault(); goPrev(); }
  else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); goNext(); }
  else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFav(); }
  else if (e.key === ' ') { e.preventDefault(); setZoom(1); }
}

watch(() => props.imageId, (id) => {
  if (id && id !== activeId.value) {
    activeId.value = id;
    // 换图时收起上次展开的提示词，避免滚动位置错乱
    pExpanded.value = false;
    rExpanded.value = false;
    panX.value = 0;
    panY.value = 0;
    zoom.value = 1;
    if (props.show) load(id);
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
  } else {
    window.removeEventListener('keydown', onKeyDown);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown);
});

/** 以画布中心为界，把平移量夹在图片超出容器的范围内，保证永远看不到"空白边框"外的内容 */
function clampPan() {
  const canvas = canvasEl.value;
  const img = imgEl.value;
  if (!canvas || !img) return;
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const overflowX = Math.max(0, (img.offsetWidth * zoom.value - cw) / 2);
  const overflowY = Math.max(0, (img.offsetHeight * zoom.value - ch) / 2);
  panX.value = Math.min(overflowX, Math.max(-overflowX, panX.value));
  panY.value = Math.min(overflowY, Math.max(-overflowY, panY.value));
}

function setZoom(next: number) {
  zoom.value = Math.max(0.25, Math.min(4, next));
  if (zoom.value <= 1) {
    panX.value = 0;
    panY.value = 0;
  }
  clampPan();
}

/** 适应窗口：等比缩放到刚好铺满可视区，并回到中心 */
function fitZoom() {
  const canvas = canvasEl.value;
  const img = imgEl.value;
  if (!canvas || !img || !img.naturalWidth) {
    setZoom(1);
    return;
  }
  const k = Math.min(canvas.clientWidth / img.offsetWidth, canvas.clientHeight / img.offsetHeight);
  panX.value = 0;
  panY.value = 0;
  zoom.value = Math.max(0.25, Math.min(4, Number((k * zoom.value).toFixed(3))));
  clampPan();
}

function toggleZoomAt() {
  if (zoom.value === 1) {
    setZoom(1.8);
  } else {
    setZoom(1);
  }
}

let panStart = { x: 0, y: 0, px: 0, py: 0 };

function onPanStart(e: PointerEvent) {
  if (zoom.value <= 1) return;
  dragging.value = true;
  panStart = { x: e.clientX, y: e.clientY, px: panX.value, py: panY.value };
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
  (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
}

function onWheel(e: WheelEvent) {
  const canvas = canvasEl.value;
  const step = e.deltaY < 0 ? 0.15 : -0.15;
  const next = Math.max(0.25, Math.min(4, zoom.value + step));
  if (canvas && zoom.value > 0) {
    // 以光标所在点为锚缩放，滚轮放大时目标位置不跑
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const k = next / zoom.value;
    panX.value = cx - (cx - panX.value) * k;
    panY.value = cy - (cy - panY.value) * k;
  }
  zoom.value = next;
  if (zoom.value <= 1) {
    panX.value = 0;
    panY.value = 0;
  }
  clampPan();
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
  navigator.clipboard.writeText(text).then(() => msg.success('已复制'));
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
  width: min(1220px, 95vw);
  height: min(860px, 92vh);
  display: grid;
  grid-template-columns: 1fr 360px;
  overflow: hidden;
}

.shell-close {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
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

.stage-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--pc-border);
}

.stage-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--pc-text-2);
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
}

.stage-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.stage-canvas {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 64px;
  touch-action: none;
}

.stage-canvas.pannable {
  cursor: grab;
}

.stage-canvas.panning {
  cursor: grabbing;
}

.stage-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  border-radius: 8px;
  transition: transform 0.14s ease;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.35);
}

.nav-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 5;
  width: 44px;
  height: 64px;
  border-radius: 12px;
  border: 1px solid var(--pc-border-strong);
  background: var(--pc-surface);
  color: var(--pc-text);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.16s ease;
}

.nav-arrow:hover {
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
  padding: 8px 12px;
  border-top: 1px solid var(--pc-border);
  overflow-x: auto;
}

.strip-item {
  width: 44px;
  height: 44px;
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
  padding: 10px 12px;
  border-top: 1px solid var(--pc-border);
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
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
  overflow: hidden;
}

.prompt-box.expanded {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
}

/* 负面提示词保持短展示，不参与折叠 */
.prompt-box.muted {
  -webkit-line-clamp: 4;
}

.prompt-box.muted.expanded {
  -webkit-line-clamp: unset;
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
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--pc-border);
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

@media (max-width: 860px) {
  .detail-shell {
    grid-template-columns: 1fr;
    height: 92vh;
  }
}
</style>

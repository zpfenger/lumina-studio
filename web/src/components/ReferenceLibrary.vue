<template>
  <section class="reference-library" :class="{ selectable }">
    <div class="reference-toolbar">
      <n-button v-for="tab in tabs" :key="tab.value" size="small" :type="filter === tab.value ? 'primary' : 'default'" secondary @click="setFilter(tab.value)">{{ tab.label }}</n-button>
      <n-input v-model:value="search" size="small" clearable placeholder="搜索名称、来源或标签" class="reference-search" @update:value="debouncedLoad" />
      <n-button size="small" secondary :loading="loading" @click="reload">刷新</n-button>
      <n-button v-if="!selectable" size="small" secondary :loading="uploading" @click="fileInput?.click()">上传参考图</n-button>
      <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden @change="upload" />
    </div>
    <div class="reference-scroll">
      <div v-if="loading && !items.length" class="reference-empty">正在加载参考图…</div>
      <div v-else-if="!items.length" class="reference-empty muted">{{ filter === 'favorite' ? '暂无常用参考图，可在全部参考图中标记。' : filter === 'trash' ? '参考图回收站为空。' : '暂无参考图，可上传图片或从图库选取。' }}</div>
      <div v-else class="reference-grid">
        <article v-for="asset in items" :key="asset.id" class="reference-card" :class="{ selected: selected.some(ref => ref.assetId === asset.id) }">
          <button class="reference-image" :disabled="asset.missing || selectable && isAdded(asset)" :aria-label="`${selectable ? '选择' : '查看'} ${asset.name}`" :aria-pressed="selectable ? selected.some(ref => ref.assetId === asset.id) : undefined" @click="selectable ? useAsset(asset) : openDetail(asset)">
            <img v-if="!asset.missing" :src="thumbUrl(asset)" :alt="asset.name" loading="lazy" decoding="async" />
            <span v-else>文件缺失</span>
            <span v-if="asset.favorite" class="reference-favorite">常用</span>
            <span v-if="selectable && selected.some(ref => ref.assetId === asset.id)" class="reference-order">{{ selected.findIndex(ref => ref.assetId === asset.id) + 1 }}</span>
          </button>
          <div class="reference-name" :title="asset.name">{{ asset.name }}</div>
          <div class="reference-meta muted-3">{{ asset.width }} × {{ asset.height }} · 使用 {{ asset.useCount }} 次</div>
          <div class="reference-actions reference-card-actions">
            <template v-if="!selectable">
              <n-button v-if="filter !== 'trash'" size="tiny" text type="primary" :disabled="asset.missing" @click="useAsset(asset)">用作参考</n-button>
              <n-button size="tiny" text @click="openDetail(asset)">查看</n-button>
              <n-button v-if="asset.missing && /^https?:\/\//i.test(asset.sourceUrl)" size="tiny" text type="primary" :loading="caching === asset.id" @click="cacheAsset(asset)">重新缓存</n-button>
              <n-button v-if="filter !== 'trash'" size="tiny" text @click="change(asset, { favorite: !asset.favorite })">{{ asset.favorite ? '取消常用' : '设为常用' }}</n-button>
              <n-button v-else size="tiny" text type="primary" @click="change(asset, { trash: false })">恢复</n-button>
              <n-popconfirm v-if="filter === 'trash'" @positive-click="removeAsset(asset)">
                <template #trigger><n-button size="tiny" text type="error">彻底删除</n-button></template>
                彻底删除后无法恢复，相关参考图文件也会被移除；图片库原作品不受影响。确定继续吗？
              </n-popconfirm>
              <n-popconfirm v-else @positive-click="change(asset, { trash: true })">
                <template #trigger><n-button size="tiny" text type="error">删除</n-button></template>
                删除后将移入参考图回收站，可随时恢复。确定删除吗？
              </n-popconfirm>
            </template>
            <template v-else>
              <n-button v-if="filter !== 'trash'" size="small" :disabled="asset.missing || isAdded(asset)" :type="selected.some(ref => ref.assetId === asset.id) ? 'primary' : 'default'" secondary @click="useAsset(asset)">{{ isAdded(asset) ? '已添加' : selected.some(ref => ref.assetId === asset.id) ? '取消选择' : '选择' }}</n-button>
              <n-button size="tiny" text @click="openDetail(asset)">查看</n-button>
              <n-button v-if="asset.missing && /^https?:\/\//i.test(asset.sourceUrl)" size="tiny" text type="primary" :loading="caching === asset.id" @click="cacheAsset(asset)">重新缓存</n-button>
            </template>
          </div>
        </article>
      </div>
    </div>
    <div class="reference-footer">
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
      <span v-if="selectable && !hideSelectionFooter" class="reference-selected">已选 {{ selected.length }} 张</span>
      <n-button v-if="selectable && !hideSelectionFooter" type="primary" :disabled="!selected.length" @click="emit('select', selected.slice())">添加所选{{ selected.length ? ` (${selected.length})` : '' }}</n-button>
    </div>
    <n-modal v-model:show="detailVisible" preset="card" :title="detail?.name || '参考图'" style="width: min(840px, 94vw)">
      <template v-if="detail">
        <div class="reference-preview"><img v-if="!detail.missing" :src="detail.url" :alt="detail.name" /><span v-else class="muted">文件缺失，历史记录仍保留。</span></div>
        <div class="reference-detail-info muted">来源：{{ sourceLabel(detail.sourceType) }}{{ detail.sourceFile ? ` · ${detail.sourceFile}` : '' }}<br />最近使用：{{ detail.lastUsedAt ? new Date(detail.lastUsedAt).toLocaleString() : '尚未用于生成' }} · 使用 {{ detail.useCount }} 次</div>
        <div v-if="!selectable" class="reference-editor"><n-input v-model:value="draftName" placeholder="参考图名称" /><n-input v-model:value="draftTags" placeholder="标签，以逗号分隔" /><n-button size="small" :loading="saving" @click="saveDetail">保存名称与标签</n-button></div>
        <div v-if="history.length" class="reference-history"><b>最近使用记录</b><div v-for="entry in history" :key="entry.usageKey" class="muted-3">{{ new Date(entry.createdAt).toLocaleString() }} · {{ entry.taskId || entry.usageKey }}</div></div>
      </template>
      <template #footer><div v-if="detail" class="reference-actions">
        <n-button v-if="!detail.deletedAt" size="small" :disabled="detail.missing" type="primary" @click="useAsset(detail); detailVisible = false">{{ selectable ? '选择参考图' : '带入创作' }}</n-button>
        <n-button v-if="!selectable && !detail.deletedAt" size="small" :disabled="detail.missing" secondary @click="openReverse(detail)">反推提示词</n-button>
        <n-button v-if="detail.missing && /^https?:\/\//i.test(detail.sourceUrl)" size="small" :loading="caching === detail.id" @click="cacheAsset(detail)">重新缓存</n-button>
        <n-button size="small" secondary @click="change(detail, { favorite: !detail.favorite })">{{ detail.favorite ? '取消常用' : '设为常用' }}</n-button>
        <template v-if="!selectable">
          <n-button v-if="detail.deletedAt" size="small" secondary type="primary" @click="change(detail, { trash: false }); detailVisible = false">恢复参考图</n-button>
          <n-popconfirm v-else @positive-click="change(detail, { trash: true }); detailVisible = false">
            <template #trigger><n-button size="small" secondary type="error">移入回收站</n-button></template>
            删除后将移入参考图回收站，可随时恢复。确定删除吗？
          </n-popconfirm>
          <n-popconfirm v-if="detail.deletedAt" @positive-click="removeAsset(detail)">
            <template #trigger><n-button size="small" secondary type="error">彻底删除</n-button></template>
            彻底删除后无法恢复，相关参考图文件也会被移除；图片库原作品不受影响。确定继续吗？
          </n-popconfirm>
        </template>
        <n-button size="small" @click="detailVisible = false">关闭</n-button>
      </div></template>
    </n-modal>
    <PromptAssistantModal v-model:show="reverseShow" operation="reverse" :image="reverseImage" @apply="applyReverse" />
  </section>
</template>

<script setup lang="ts">
import { onMounted, onActivated, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import { get, post, patch, del, fileToDataUrl } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { ReferenceAsset, RefItem } from '@/types';
import type { LlmImageInput } from '@/llm-types';
import PromptAssistantModal from './PromptAssistantModal.vue';
import PagerBar from './PagerBar.vue';
import { usePagedFeed } from '@/paged-feed';
const props = withDefaults(defineProps<{ selectable?: boolean; hideSelectionFooter?: boolean; max?: number; initialFilter?: string; existing?: RefItem[] }>(), { selectable: false, hideSelectionFooter: false, max: 6, initialFilter: 'all', existing: () => [] });
const emit = defineEmits<{ select: [refs: RefItem[]]; 'selection-change': [refs: RefItem[]] }>();
const router = useRouter(); const studio = useStudioStore(); const msg = useMessage();
const reverseShow = ref(false), reverseImage = ref<LlmImageInput | null>(null);
function openReverse(asset: ReferenceAsset) { reverseImage.value = { ...toRef(asset) }; detailVisible.value = false; reverseShow.value = true; }
async function applyReverse(prompt: string, _original: string, image?: LlmImageInput) { let refs: RefItem[] = []; if (image) { try { const response = await post<{ ref: RefItem }>('/api/references', image.dataUrl ? { data: image.dataUrl, name: image.name } : { ref: image }); refs = [response.ref]; } catch (failure: any) { msg.error(`参考图添加失败：${failure.message}，提示词仍可使用`); } } studio.sendToCreate({ prompt, ...(refs.length ? { refs } : {}) }); router.push('/create'); }
const tabs = props.selectable ? [{ value: 'favorite', label: '常用' }, { value: 'recent', label: '最近使用' }, { value: 'all', label: '全部参考图' }] : [{ value: 'all', label: '全部' }, { value: 'recent', label: '最近使用' }, { value: 'favorite', label: '常用' }, { value: 'trash', label: '回收站' }];
const filter = ref(props.initialFilter); const search = ref('');
const selected = ref<RefItem[]>([]); const fileInput = ref<HTMLInputElement | null>(null); const uploading = ref(false); const saving = ref(false);
watch(selected, refs => emit('selection-change', refs.map(ref => ({ ...ref }))), { deep: true });
const isAdded = (asset: ReferenceAsset) => props.existing.some(ref => ref.assetId === asset.id || ref.kind === 'ref' && ref.file === asset.file);
const caching = ref<string | null>(null);
const detailVisible = ref(false); const detail = ref<ReferenceAsset | null>(null); const draftName = ref(''); const draftTags = ref('');
const history = ref<{ usageKey: string; taskId: string | null; createdAt: string }[]>([]); let timer: ReturnType<typeof setTimeout> | undefined; let initialFallback = 0;
const toRef = (asset: ReferenceAsset): RefItem => ({ kind: 'ref', assetId: asset.id, file: asset.file, url: asset.url, name: asset.name, sourceType: asset.sourceType });
const thumbUrl = (asset: ReferenceAsset) => `/files/ref-thumb/${encodeURIComponent(asset.file)}?w=384`;
// 参考图库同时被图库「参考图」页与选择弹窗复用：连续加载与翻页共用同一分页状态
const feed = usePagedFeed<ReferenceAsset>({
  key: 'references', pageSize: 48, pageSizes: [24, 48, 96], maxLimit: 200,
  keyOf: (asset) => asset.id, fallbackError: '加载参考图失败',
  fetch: async ({ offset, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (search.value.trim()) qs.set('q', search.value.trim());
    if (filter.value === 'favorite') qs.set('favorite', '1'); if (filter.value === 'recent') qs.set('recent', '1'); if (filter.value === 'trash') qs.set('trash', '1');
    return get(`/api/references?${qs}`);
  },
  onLoaded: (_list, info) => {
    // 选择弹窗默认打开「常用/最近使用」，没有数据时自动回退到全部参考图
    if (initialFallback < 2 && props.selectable && ['favorite', 'recent'].includes(filter.value) && !search.value && !info.response.total) {
      initialFallback += 1; filter.value = filter.value === 'favorite' ? 'recent' : 'all'; feed.reload();
    } else initialFallback = 2;
  },
  onError: (error: any) => msg.error(error.message || '加载参考图失败'),
});
const { items, total, hasMore, loading, loadingMore, mode: pagerMode, page: pagerPage, lastPage: pagerLastPage, totalPages: pagerTotalPages, pageSize: pagerPageSize, pageSizes: pagerPageSizes } = feed;
const { reload, refresh, loadMore, goPage, setPageSize } = feed;
function setPagerMode(mode: 'more' | 'pages') { return feed.setMode(mode); }
function setFilter(value: string) { filter.value = value; reload(); }
function debouncedLoad() { clearTimeout(timer); timer = setTimeout(() => reload(), 220); }
async function change(asset: ReferenceAsset, body: Record<string, unknown>) {
  try { const result = await patch(`/api/references/${asset.id}`, body); if (detail.value?.id === asset.id) detail.value = result.item; await refresh(); }
  catch (error: any) { msg.error(error.message || '更新参考图失败'); }
}
async function removeAsset(asset: ReferenceAsset) {
  try {
    await del(`/api/references/${asset.id}`);
    if (detail.value?.id === asset.id) { detailVisible.value = false; detail.value = null; }
    selected.value = selected.value.filter(ref => ref.assetId !== asset.id);
    await refresh();
    msg.success('参考图已彻底删除');
  } catch (error: any) { msg.error(error.message || '删除参考图失败'); }
}
async function openDetail(asset: ReferenceAsset) {
  detail.value = asset; draftName.value = asset.name; draftTags.value = asset.tags.join(', '); history.value = []; detailVisible.value = true;
  try { const result = await get(`/api/references/${asset.id}`); if (detail.value?.id === asset.id) { detail.value = result.item; history.value = result.history || []; } } catch (error: any) { msg.error(error.message); }
}
async function cacheAsset(asset: ReferenceAsset) {
  if (caching.value) return; caching.value = asset.id;
  try { const result = await post(`/api/references/${asset.id}/cache`); if (detail.value?.id === asset.id) { detail.value = result.item; history.value = result.history || []; } await refresh(); msg.success('参考图已重新缓存，历史使用记录已保留'); }
  catch (error: any) { msg.error(error.message || '重新缓存参考图失败'); }
  finally { caching.value = null; }
}
async function saveDetail() { if (!detail.value) return; saving.value = true; await change(detail.value, { name: draftName.value, tags: draftTags.value.split(/[,，]/).map(t => t.trim()).filter(Boolean) }); saving.value = false; }
function useAsset(asset: ReferenceAsset) {
  if (asset.missing || asset.deletedAt) return;
  if (!props.selectable) { studio.sendToCreate({ refs: [toRef(asset)] }); router.push('/create'); return; }
  const index = selected.value.findIndex(ref => ref.assetId === asset.id);
  if (index >= 0) { selected.value.splice(index, 1); return; }
  if (props.existing.some(ref => ref.assetId === asset.id || ref.kind === 'ref' && ref.file === asset.file)) return msg.info('该参考图已经添加');
  if (selected.value.length >= props.max) return msg.warning(`本次最多选择 ${props.max} 张参考图`);
  selected.value.push(toRef(asset));
}
async function upload(event: Event) {
  const files = Array.from((event.target as HTMLInputElement).files || []); uploading.value = true;
  try { for (const file of files) await post('/api/references', { data: await fileToDataUrl(file), name: file.name }); await reload(); msg.success(`已归档 ${files.length} 张参考图`); }
  catch (error: any) { msg.error(error.message || '上传参考图失败'); await reload(); }
  finally { uploading.value = false; if (fileInput.value) fileInput.value.value = ''; }
}
function sourceLabel(source: string) { return ({ upload: '本地上传', gallery: '作品图库', image: '作品图库', url: '图片地址' } as Record<string, string>)[source] || source; }
onMounted(() => reload()); onActivated(() => refresh()); onUnmounted(() => { clearTimeout(timer); });
</script>

<style scoped>
.reference-library{display:flex;flex-direction:column;gap:12px;min-height:0;height:100%}.reference-toolbar,.reference-actions,.reference-footer{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.reference-search{width:240px;max-width:100%}.reference-scroll{flex:1;min-height:0;overflow-y:auto;padding-right:4px}.reference-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}.reference-card{padding:8px;border:1px solid var(--pc-border);border-radius:10px;background:var(--pc-surface)}.reference-card.selected{border-color:var(--pc-primary)}.reference-image{display:block;position:relative;width:100%;height:140px;background:var(--pc-surface-2);border:0;border-radius:6px;overflow:hidden;color:var(--pc-text-3);cursor:pointer}.reference-image img{width:100%;height:100%;object-fit:cover}.reference-favorite{position:absolute;top:7px;right:7px;padding:2px 6px;border-radius:4px;background:var(--pc-primary);color:#fff;font-size:11px}.reference-name{font-size:12px;font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin-top:8px}.reference-meta{font-size:11px;margin:4px 0 8px}.reference-empty{padding:40px 15px;text-align:center}.reference-footer{justify-content:flex-end;font-size:12px;padding-top:10px;border-top:1px solid var(--pc-border);flex-shrink:0}.reference-footer .reference-selected{margin-left:auto;color:var(--pc-text-2)}.reference-preview{display:flex;align-items:center;justify-content:center;min-height:160px;max-height:60vh;background:var(--pc-surface-2);border-radius:8px}.reference-preview img{max-width:100%;max-height:60vh;object-fit:contain}.reference-detail-info{font-size:12px;margin:14px 0;overflow-wrap:anywhere}.reference-editor{display:grid;grid-template-columns:1fr 1fr auto;gap:8px}.reference-history{font-size:12px;max-height:120px;overflow:auto;margin-top:14px}.reference-image:focus-visible{outline:2px solid var(--pc-primary);outline-offset:2px}@media(max-width:600px){.reference-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.reference-editor{grid-template-columns:1fr}.reference-image{height:120px}.reference-footer{flex-wrap:wrap}}
.reference-toolbar { gap: 10px; padding-bottom: 16px; border-bottom: 1px solid var(--pc-border); flex-shrink: 0; }
.reference-toolbar :deep(.n-button) { min-height: 36px; }
.reference-search { flex: 1 1 220px; max-width: 360px; }
.reference-grid { grid-template-columns: repeat(auto-fill, minmax(178px, 1fr)); gap: 16px; padding-bottom: 12px; }
.reference-card { padding: 12px; transition: border-color .16s ease, background .16s ease; }
.reference-card:hover { border-color: var(--pc-border-strong); }
.reference-card.selected { border-color: var(--pc-primary); background: rgba(var(--pc-primary-rgb), .06); }
.reference-image { height: 160px; }
.reference-name { font-size: 14px; margin-top: 12px; }
.reference-meta { font-size: 12px; line-height: 1.6; margin: 6px 0 10px; }
.reference-actions { gap: 10px; }
.reference-order { position: absolute; top: 10px; left: 10px; width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 14px; font-weight: 600; background: var(--pc-primary); box-shadow: 0 2px 8px #0003; }
.reference-image:disabled { cursor: default; opacity: .65; }
.selectable .reference-image:not(:disabled) { cursor: pointer; }
.reference-footer { padding-top: 14px; gap: 12px; }
.reference-footer :deep(.pager-bar) { flex: 1 1 auto; justify-content: flex-start; padding: 0; }
/* 参考图列表性能与操作行：缩略图 + 离屏跳过渲染 + 操作按钮单行不换行 */
.reference-scroll { overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.reference-grid { grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); }
.reference-card { content-visibility: auto; contain: layout paint style; contain-intrinsic-size: auto 262px; }
.reference-card-actions { flex-wrap: nowrap; gap: 3px; overflow: visible; }
.reference-card-actions :deep(.n-button) { padding: 0 3px; min-height: 24px; font-size: 12px; white-space: nowrap; flex-shrink: 0; }
.reference-card-actions :deep(.n-button.n-button--primary-type) { font-weight: 600; }
.reference-library.selectable .reference-card-actions { flex-wrap: wrap; }
@media (max-width: 600px) {
  .reference-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .reference-card { padding: 9px; }
  .reference-image { height: 126px; }
  .reference-search { flex-basis: 100%; max-width: none; }
  .reference-card-actions { flex-wrap: wrap; gap: 0; overflow: visible; }
  .reference-card-actions :deep(.n-button) { font-size: 11px; padding: 0 3px; }
}
</style>

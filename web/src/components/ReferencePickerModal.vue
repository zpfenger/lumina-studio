<template>
  <n-modal v-model:show="visible" preset="card" title="选择参考图" style="width: min(1040px, calc(100vw - 24px))">
    <div class="picker-layout">
      <div class="picker-tools"><n-button secondary @click="showGallery = true">从作品图库选择</n-button><span class="picker-selection" role="status">{{ selectedRefs.length ? `已选 ${selectedRefs.length} 张` : '点击图片选择，可跨分类多选' }}</span><n-button type="primary" :disabled="!selectedRefs.length" @click="confirm(selectedRefs)">添加所选{{ selectedRefs.length ? ` (${selectedRefs.length})` : '' }}</n-button></div>
      <div class="picker-library"><ReferenceLibrary v-if="visible" selectable hide-selection-footer :max="max" initial-filter="favorite" :existing="existing" @select="confirm" @selection-change="selectedRefs = $event" /></div>
    </div>
    <GalleryPickerModal v-model:show="showGallery" :max="max" @select="fromGallery" />
  </n-modal>
</template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useMessage } from 'naive-ui';
import { post } from '@/api';
import { mergeReferenceSelection } from '@/reference-selection';
import type { ImageItem, RefItem } from '@/types';
import ReferenceLibrary from './ReferenceLibrary.vue';
import GalleryPickerModal from './GalleryPickerModal.vue';
const props = withDefaults(defineProps<{ show: boolean; max?: number; existing?: RefItem[] }>(), { max: 6, existing: () => [] });
const emit = defineEmits<{ 'update:show': [value: boolean]; select: [refs: RefItem[]] }>();
const visible = computed({ get: () => props.show, set: (value: boolean) => emit('update:show', value) });
const showGallery = ref(false); const msg = useMessage();
const selectedRefs = ref<RefItem[]>([]);
watch(visible, () => { selectedRefs.value = []; });
function confirm(refs: RefItem[]) { emit('select', refs); visible.value = false; }
async function fromGallery(items: ImageItem[]) {
  try {
    const refs: RefItem[] = [];
    for (const image of items) {
      const result = await post('/api/references', { ref: { kind: 'image', file: image.file, url: image.url, name: image.file } });
      if (!props.existing.some(ref => ref.assetId === result.ref.assetId || ref.kind === 'image' && ref.file === image.file)) refs.push(result.ref);
    }
    const unique = mergeReferenceSelection([], refs, props.max);
    if (unique.overflow) return msg.warning(`本次最多选择 ${props.max} 张参考图`);
    if (unique.items.length) confirm(unique.items); else msg.info('所选图片已在参考图中');
  }
  catch (error: any) { msg.error(error.message || '归档参考图失败'); }
}
</script>
<style scoped>
.picker-layout { display: flex; flex-direction: column; height: min(650px, calc(100dvh - 160px)); min-height: 180px; gap: 18px; }
.picker-tools { display: flex; gap: 14px; align-items: center; flex-shrink: 0; padding-bottom: 16px; border-bottom: 1px solid var(--pc-border); }
.picker-selection { margin-left: auto; color: var(--pc-text-2); font-size: 13px; }
.picker-library { flex: 1; min-height: 0; overflow: hidden; }
@media (max-width: 600px) { .picker-tools { flex-wrap: wrap; gap: 10px; } .picker-selection { order: 3; flex-basis: 100%; } .picker-tools :deep(.n-button--primary-type) { margin-left: auto; } .picker-layout { height: calc(100dvh - 160px); } }
</style>

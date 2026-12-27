<template>
  <n-modal v-model:show="visible" preset="card" title="选择参考图" style="width: min(920px, 96vw)">
    <div class="picker-tools"><n-button size="small" secondary @click="showGallery = true">从作品图库选择</n-button><span class="muted-3">图库选图也会归档为参考素材</span></div>
    <div class="picker-library"><ReferenceLibrary v-if="visible" selectable :max="max" initial-filter="favorite" :existing="existing" @select="confirm" /></div>
    <GalleryPickerModal v-model:show="showGallery" :max="max" @select="fromGallery" />
  </n-modal>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue';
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
<style scoped>.picker-tools{display:flex;gap:10px;align-items:center;margin-bottom:16px;font-size:12px}.picker-library{max-height:68vh;overflow:auto;padding:2px}</style>

<template>
  <n-modal :show="show" preset="card" :title="title" style="width: min(900px, 94vw)" @update:show="close">
    <PromptAssistantPanel
      :show="show"
      :operation="operation"
      :text="text"
      :prompt-id="promptId"
      :category="category"
      :image="image"
      @update:show="close"
      @apply="(value, original, image) => emit('apply', value, original, image)"
      @saved="emit('saved')"
      @completed="(job) => emit('completed', job)"
    />
  </n-modal>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { LlmImageInput, LlmJob, LlmOperation } from '@/llm-types';
import PromptAssistantPanel from './PromptAssistantPanel.vue';

const props = withDefaults(defineProps<{ show: boolean; operation?: LlmOperation; text?: string; promptId?: string | null; category?: string; image?: LlmImageInput | null }>(), { operation: 'optimize', text: '', promptId: null, category: '', image: null });
const emit = defineEmits<{ 'update:show': [value: boolean]; apply: [value: string, original: string, image?: LlmImageInput]; saved: []; completed: [job: LlmJob] }>();
const title = computed(() => ({ optimize: '优化提示词', translate: '翻译为中文', generate: 'AI 生成提示词', reverse: '图片反推提示词' }[props.operation]));
function close(value: boolean) { emit('update:show', value); }
</script>

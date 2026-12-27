<template>
  <n-modal :show="show" preset="card" title="批量翻译为中文" style="width:min(780px,94vw)" @update:show="(value: boolean) => emit('update:show', value)">
    <div class="bulk-controls">
      <n-select v-model:value="model" :options="models" filterable placeholder="选择文本模型" :disabled="submitting" />
      <n-button type="primary" size="small" :loading="submitting" :disabled="!model || !prompts.length || submitting || busy" @click="run">翻译所选 {{ prompts.length }} 条</n-button>
      <n-button v-if="busy" size="small" secondary @click="cancelAll">取消未完成任务</n-button>
    </div>
    <n-alert v-if="error" type="error" :show-icon="false">{{ error }}</n-alert>
    <div v-if="rows.length" class="bulk-summary" role="status">
      <span>完成 <b>{{ counts.succeeded }}</b></span>
      <span v-if="counts.failed">失败 <b class="err">{{ counts.failed }}</b></span>
      <span v-if="counts.canceled">取消 <b>{{ counts.canceled }}</b></span>
      <span v-if="counts.notSubmitted">未提交 <b>{{ counts.notSubmitted }}</b></span>
      <span v-if="counts.pending">进行中 <b>{{ counts.pending }}</b></span>
    </div>
    <div v-if="rows.length" class="bulk-list">
      <div v-for="row in rows" :key="row.id" class="bulk-row">
        <div class="bulk-main">
          <strong>{{ row.title }}</strong>
          <p v-if="row.error || row.job?.error" class="row-error">{{ row.error || row.job?.error }}</p>
          <p v-else-if="row.job?.result" class="row-result">{{ row.job.result }}</p>
        </div>
        <n-tag size="small" :bordered="false" :type="row.job?.status === 'succeeded' ? 'success' : row.error || row.job?.status === 'failed' ? 'error' : 'default'">{{ row.notSubmitted ? '已停止' : row.error ? '提交失败' : statusName(row.job?.status) }}</n-tag>
        <n-button v-if="row.notSubmitted || row.error || ['failed','canceled'].includes(row.job?.status || '')" size="tiny" secondary :loading="row.retrying" :disabled="row.retrying || submitting" @click="retry(row)">重试</n-button>
      </div>
    </div>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { get, post } from '@/api';
import type { LlmConnection, LlmDefaults, LlmJob } from '@/llm-types';
const props = defineProps<{ show: boolean; prompts: { id: string; title: string }[] }>();
const emit = defineEmits<{ 'update:show': [value: boolean]; completed: [] }>();
interface TranslationRow { id: string; title: string; job?: LlmJob; error?: string; notSubmitted?: boolean; retrying?: boolean }
const rows = ref<TranslationRow[]>([]), model = ref<string | null>(null), models = ref<{ label: string; value: string }[]>([]), submitting = ref(false), error = ref('');
let alive = true, sequence = 0, submissionCanceled = false, cancelSequence = 0;
const busy = computed(() => submitting.value || rows.value.some(row => row.retrying || row.job && ['queued', 'running'].includes(row.job.status)));
const counts = computed(() => ({ succeeded: rows.value.filter(row => row.job?.status === 'succeeded').length, failed: rows.value.filter(row => row.error || row.job?.status === 'failed').length, canceled: rows.value.filter(row => row.job?.status === 'canceled').length, notSubmitted: rows.value.filter(row => row.notSubmitted).length, pending: rows.value.filter(row => !row.error && !row.notSubmitted && (!row.job || ['queued','running'].includes(row.job.status))).length }));
const statusName = (status?: string) => ({ queued: '排队中', running: '翻译中', succeeded: '已完成', failed: '失败', canceled: '已取消' }[status || ''] || '等待中');
async function loadModels() {
  try { const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections'); models.value = data.items.filter(connection => connection.enabled).flatMap(connection => connection.models.filter(item => item.text !== 'unsupported').map(item => ({ label: `${connection.name} / ${item.id}`, value: JSON.stringify({ connectionId: connection.id, modelId: item.id }) }))); const preferred = data.preferences.translate || data.preferences.text; if (!models.value.some(option => option.value === model.value)) { const candidate = preferred ? JSON.stringify(preferred) : null; model.value = models.value.some(option => option.value === candidate) ? candidate : models.value[0]?.value || null; } }
  catch (failure: any) { error.value = failure.message; }
}
watch(() => props.show, show => { sequence += 1; if (show) { loadModels(); if (busy.value && !submitting.value) poll(sequence); } }, { immediate: true });
async function submitRow(row: TranslationRow) {
  if (!model.value) return false; const cancellation = cancelSequence;
  try { row.error = ''; row.notSubmitted = false; row.job = (await post<{ item: LlmJob }>('/api/llm/jobs', { ...JSON.parse(model.value), operation: 'translate', promptId: row.id })).item; if ((cancellation !== cancelSequence || submitting.value && submissionCanceled) && ['queued','running'].includes(row.job.status)) row.job = (await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job.id}/cancel`)).item; return true; }
  catch (failure: any) { row.error = failure.message; return false; }
}
async function run() {
  if (!model.value || busy.value) return; error.value = ''; submitting.value = true; submissionCanceled = false; rows.value = props.prompts.map(prompt => ({ id: prompt.id, title: prompt.title }));
  try { for (const row of rows.value) { if (submissionCanceled || !alive) row.notSubmitted = true; else await submitRow(row); } } finally { submitting.value = false; if (props.show && alive) poll(++sequence); }
}
async function poll(token: number) {
  while (alive && props.show && token === sequence) {
    const pending = rows.value.filter(row => row.job && ['queued','running'].includes(row.job.status));
    if (!pending.length) { emit('completed'); return; }
    const responses = await Promise.allSettled(pending.map(row => get<{ item: LlmJob }>(`/api/llm/jobs/${row.job!.id}`)));
    if (!alive || token !== sequence) return;
    responses.forEach((response, index) => { if (response.status === 'fulfilled') pending[index]!.job = response.value.item; else error.value = '任务状态获取失败，将继续查询。'; });
    await new Promise(resolve => setTimeout(resolve, 900));
  }
}
async function retry(row: TranslationRow) { if (row.retrying || submitting.value) return; row.retrying = true; const cancellation = cancelSequence; try { if (row.job) { row.job = (await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job.id}/retry`)).item; if (cancellation !== cancelSequence && ['queued','running'].includes(row.job.status)) row.job = (await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job.id}/cancel`)).item; } else if (!await submitRow(row)) return; row.error = ''; row.notSubmitted = false; if (props.show) poll(++sequence); } catch (failure: any) { row.error = failure.message; } finally { row.retrying = false; } }
async function cancelAll() { submissionCanceled = true; cancelSequence += 1; const pending = rows.value.filter(row => row.job && ['queued','running'].includes(row.job.status)); await Promise.allSettled(pending.map(async row => { try { row.job = (await post<{ item: LlmJob }>(`/api/llm/jobs/${row.job!.id}/cancel`)).item; } catch (failure: any) { error.value = failure.message; } })); if (props.show) poll(++sequence); }
onUnmounted(() => { alive = false; sequence += 1; });
</script>

<style scoped>
.bulk-controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
.bulk-controls :deep(.n-select) { min-width: 220px; flex: 1; }
.bulk-summary { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--pc-text-3); padding: 8px 10px; border-radius: 8px; background: var(--pc-surface-2); margin-bottom: 8px; }
.bulk-summary b { color: var(--pc-text); }
.bulk-summary .err { color: #fb7185; }
.bulk-list { max-height: 52vh; overflow-y: auto; }
.bulk-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 2px; border-bottom: 1px solid var(--pc-border); }
.bulk-main { min-width: 0; flex: 1; }
.bulk-main strong { font-size: 13px; display: block; }
.row-error { color: #fb7185; font-size: 12px; margin: 4px 0 0; }
.row-result { font-size: 12px; color: var(--pc-text-3); max-height: 52px; overflow: hidden; white-space: pre-wrap; margin: 4px 0 0; }
</style>

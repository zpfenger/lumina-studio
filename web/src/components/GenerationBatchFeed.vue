<template>
  <div class="batch-feed">
    <section v-for="batch in batches" :key="batch.id" class="batch-card glass-subtle">
      <div class="batch-head">
        <div v-if="batch.items.length > 1"><b>{{ summary(batch).message }}</b><span class="batch-count"> · 预计 {{ batch.plannedImages }} 张</span></div>
        <div v-else class="channel-identity">
          <n-tag size="tiny" :type="statusType(batch.items[0]?.task?.status)" :bordered="false">{{ statusText(batch.items[0]?.task?.status) }}</n-tag>
          <strong>{{ batch.items[0]?.input.providerName || batch.items[0]?.input.providerId }} / {{ batch.items[0]?.input.modelName }}</strong>
          <span v-if="batch.plannedImages > 1" class="batch-count">{{ batch.plannedImages }} 张</span>
          <span v-if="batch.items[0]?.task" class="batch-count">{{ fmtDuration(elapsed(batch.items[0].task)) }}</span>
        </div>
        <div class="batch-actions">
          <n-button size="tiny" text @click="emit('restore', batch)">恢复参数</n-button>
          <n-button size="tiny" text :disabled="submitting" @click="emit('repeat', batch)">再来一次</n-button>
          <n-button v-if="summary(batch).active" size="tiny" text type="error" :disabled="busy.has(batch.id)" @click="cancelBatch(batch)">{{ batch.items.length > 1 ? '取消本批' : '取消' }}</n-button>
          <template v-if="batch.items.length === 1">
            <n-button size="tiny" text @click="copyPrompt(batch.items[0].input.prompt)">复制提示词</n-button>
            <n-button v-if="batch.items[0].task && ['failed','canceled'].includes(batch.items[0].task.status) && batch.items[0].task.pullUrls?.length" size="tiny" text @click="emit('quick-pull', batch.items[0].task)">拉取图片</n-button>
            <n-button v-if="batch.items[0].task && ['failed','canceled'].includes(batch.items[0].task.status)" size="tiny" text @click="emit('pull', batch.items[0].task)">手动拉取</n-button>
          </template>
          <n-popconfirm @positive-click="removeBatch(batch)">
            <template #trigger>
              <n-button size="tiny" text type="error" :disabled="busy.has(batch.id)">删除</n-button>
            </template>
            删除这条记录？进行中的任务会被取消，已生成的图片仍保留在图库。
          </n-popconfirm>
        </div>
      </div>
      <div class="batch-prompt line-clamp-2">{{ cleanPrompt(batch.input.prompt) }}</div>
      <article v-for="item in batch.items" :key="item.channelId" class="batch-channel">
        <div v-if="batch.items.length > 1" class="channel-head">
          <div class="channel-identity">
            <n-tag size="tiny" :type="statusType(item.task?.status)" :bordered="false">{{ statusText(item.task?.status) }}</n-tag>
            <strong>{{ item.input.providerName || item.input.providerId }} / {{ item.input.modelName }}</strong>
            <span v-if="(item.input.params.n || 1) > 1 || item.attempt > 1" class="batch-count">{{ [ (item.input.params.n || 1) > 1 ? `${item.input.params.n} 张` : '', item.attempt > 1 ? `第 ${item.attempt} 次` : '' ].filter(Boolean).join(' · ') }}</span>
          </div>
          <div class="batch-actions">
            <span v-if="item.task" class="batch-count">{{ fmtDuration(elapsed(item.task)) }}</span>
            <n-button v-if="item.task && ['queued','running','paused'].includes(item.task.status)" size="tiny" text type="error" :disabled="busy.has(item.taskId)" @click="cancelChannel(batch, item)">取消</n-button>
            <n-button v-if="item.task && ['failed','canceled'].includes(item.task.status) && item.task.pullUrls?.length" size="tiny" text @click="emit('quick-pull', item.task)">拉取图片</n-button>
            <n-button v-if="item.task && ['failed','canceled'].includes(item.task.status)" size="tiny" text @click="emit('pull', item.task)">手动拉取</n-button>
            <n-button size="tiny" text @click="copyPrompt(item.input.prompt)">复制提示词</n-button>
          </div>
        </div>
        <div v-if="item.task && ['queued','running'].includes(item.task.status)" class="channel-progress">
          <n-progress type="line" :percentage="progress(item.task)" :processing="item.task.status === 'running'" :height="5" :show-indicator="false" />
          <span>{{ item.task.status === 'queued' ? batch.items.length > 1 ? '排队等待并发空闲，其他渠道独立执行' : '排队等待生成' : '正在生成，完成后立即显示结果' }}</span>
        </div>
        <p v-if="item.task?.warning" class="channel-warning" role="status">{{ item.task.warning }}</p>
        <p v-if="item.task?.status === 'failed'" class="channel-error" role="alert">{{ item.task.error || '此渠道生成失败' }}</p>
        <div v-if="item.task && ['failed','canceled'].includes(item.task.status)" class="channel-retry">
          <n-select size="small" :value="retryEntries[`${batch.id}:${item.channelId}`] || `${item.input.modelId}::${item.input.providerId}::${item.input.endpointId}`" :options="retryOptions" placeholder="选择重试渠道" :disabled="busy.has(item.taskId)" @update:value="(value: string) => retryEntries[`${batch.id}:${item.channelId}`] = value" />
          <n-button size="tiny" :disabled="busy.has(item.taskId)" @click="retryChannel(batch, item)">重试此渠道</n-button>
          <span v-if="item.history.length" class="batch-count">保留 {{ item.history.length }} 次历史尝试</span>
        </div>
        <div v-if="imagesFor(item).length" class="batch-images">
          <div v-for="image in imagesFor(item)" :key="image.id" class="batch-image">
            <button class="batch-image-open" type="button" :title="image.prompt || image.file" @click="emit('detail', image)"><img :src="`${image.thumb.split('?')[0]}?w=512`" :alt="image.prompt || image.file" loading="lazy" /></button>
            <div class="batch-image-actions">
              <button type="button" title="设为参考图" @click="emit('reference', image)"><ImagePlus :size="13" /></button>
              <button type="button" title="发送到无限画布" @click="emit('canvas', image)"><InfinityIcon :size="13" /></button>
              <a :href="image.url" :download="image.file" title="下载原图"><Download :size="13" /></a>
              <button type="button" title="移入回收站" @click="emit('trash', image)"><Trash2 :size="13" /></button>
            </div>
          </div>
        </div>
      </article>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import { useMessage } from 'naive-ui';
import { ImagePlus, Infinity as InfinityIcon, Download, Trash2 } from 'lucide-vue-next';
import { del, get, post, cleanPrompt, copyToClipboard, fmtDuration } from '@/api';
import type { ImageItem, Model, Provider, TaskItem } from '@/types';
import { canvasBatchSummary as summary } from '@/canvas-batches';
import { channelEntryOptions, channelFromEntry, type GenerationBatch, type GenerationBatchItem } from '@/generation-channels';
import { validateCreationRetryEntry } from '@/create-batches';

const props = withDefaults(defineProps<{ batches: GenerationBatch[]; models: Model[]; providers: Provider[]; now: number; submitting?: boolean }>(), { submitting: false });
const emit = defineEmits<{ updated: [batch: GenerationBatch]; repeat: [batch: GenerationBatch]; restore: [batch: GenerationBatch]; detail: [image: ImageItem]; reference: [image: ImageItem]; canvas: [image: ImageItem]; trash: [image: ImageItem]; pull: [task: TaskItem]; 'quick-pull': [task: TaskItem]; removed: [batchId: string] }>();
const msg = useMessage();
const busy = reactive(new Set<string>());
const retryEntries = reactive<Record<string, string>>({});
function imagesFor(item: GenerationBatchItem) { return [...new Map([...(item.task?.images || []), ...item.history.flatMap(history => history.task?.images || [])].map(image => [image.id, image])).values()]; }
function statusText(status?: string) { return ({ queued: '排队中', running: '生成中', paused: '已暂停', succeeded: '已完成', failed: '失败', canceled: '已取消' } as Record<string, string>)[status || ''] || '记录缺失'; }
function statusType(status?: string): 'default' | 'info' | 'warning' | 'success' | 'error' { return ({ queued: 'default', running: 'info', paused: 'warning', succeeded: 'success', failed: 'error', canceled: 'default' } as const)[status as 'queued'] || 'default'; }
function elapsed(task: TaskItem) { return task.status === 'running' && task.startedAt ? Math.max(0, props.now - new Date(task.startedAt).getTime()) : task.elapsed || 0; }
function progress(task: TaskItem) { return task.status === 'queued' ? 8 : Math.min(95, Math.max(12, Math.round(elapsed(task) / (task.estimateMs || 45000) * 90))); }
// 引用需稳定：每次渲染新建数组会触发 n-select 重置菜单并滚回当前选中项
const retryOptions = computed(() => channelEntryOptions(props.models, props.providers));
async function copyPrompt(prompt: string) { try { await copyToClipboard(prompt); msg.success('提示词已复制'); } catch { msg.error('复制失败'); } }
async function cancelBatch(batch: GenerationBatch) { busy.add(batch.id); try { const result = await post<{ item: GenerationBatch }>(`/api/task-batches/${batch.id}/cancel`); emit('updated', result.item); } catch (error: any) { msg.error(error.message || '取消失败'); } finally { busy.delete(batch.id); } }
async function removeBatch(batch: GenerationBatch) { busy.add(batch.id); try { await del(`/api/task-batches/${batch.id}`); emit('removed', batch.id); msg.success('已删除记录'); } catch (error: any) { msg.error(error.message || '删除失败'); } finally { busy.delete(batch.id); } }
async function cancelChannel(batch: GenerationBatch, item: GenerationBatchItem) { busy.add(item.taskId); try { await post(`/api/tasks/${item.taskId}/cancel`); const result = await get<{ item: GenerationBatch }>(`/api/task-batches/${batch.id}`); emit('updated', result.item); } catch (error: any) { msg.error(error.message || '取消失败'); } finally { busy.delete(item.taskId); } }
async function retryChannel(batch: GenerationBatch, item: GenerationBatchItem) {
  busy.add(item.taskId);
  try {
    const original = `${item.input.modelId}::${item.input.providerId}::${item.input.endpointId}`;
    const entry = retryEntries[`${batch.id}:${item.channelId}`] || original;
    const channel = channelFromEntry(validateCreationRetryEntry(entry, props.models, props.providers), props.models, props.providers, item.input.params, item.channelId);
    const promptOnly = Boolean(item.input.promptOnly && !props.models.find(model => model.id === channel.modelId)?.caps.requireRefs);
    const result = await post<{ item: GenerationBatch }>(`/api/task-batches/${batch.id}/channels/${encodeURIComponent(item.channelId)}/retry`, {
      modelId: channel.modelId, providerId: channel.providerId, endpointId: channel.endpointId,
      params: entry === original ? item.input.params : channel.params, promptOnly,
    }); emit('updated', result.item);
  }
  catch (error: any) { msg.error(error.message || '重试失败'); } finally { busy.delete(item.taskId); }
}
</script>

<style scoped>
.batch-feed { display: flex; flex-direction: column; gap: 14px; }
.batch-card { padding: 14px 16px; }
.batch-head,.channel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.batch-head { font-size: 13px; }
.batch-count { color: var(--pc-text-3); font-size: 11px; }
.batch-actions { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.batch-prompt { font-size: 12px; color: var(--pc-text-2); margin: 12px 0; white-space: pre-wrap; }
.batch-channel { padding: 12px 0; border-top: 1px solid var(--pc-border); }
.batch-channel:last-child { padding-bottom: 0; }
.channel-identity { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.channel-progress { display: flex; flex-direction: column; gap: 7px; margin-top: 12px; color: var(--pc-text-3); font-size: 11px; }
.channel-warning { color: #d97706; background: rgba(245, 158, 11, 0.14); border-radius: 7px; padding: 7px 10px; font-size: 12px; line-height: 1.6; margin: 10px 0 0; overflow-wrap: anywhere; }
.channel-error { color: var(--pc-danger, #d64e5a); font-size: 12px; margin: 12px 0 0; overflow-wrap: anywhere; }
.channel-retry { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin-top: 10px; }
.channel-retry :deep(.n-select) { width: min(340px, 100%); }
.batch-images { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.batch-image { width: 176px; position: relative; border-radius: 9px; overflow: hidden; background: var(--pc-surface); border: 1px solid var(--pc-border); }
.batch-image-open { display: block; width: 100%; height: 170px; padding: 0; border: 0; background: none; cursor: pointer; }
.batch-image-open img { width: 100%; height: 100%; object-fit: contain; }
.batch-image-actions { display: flex; justify-content: flex-end; gap: 3px; padding: 5px; }
.batch-image-actions button,.batch-image-actions a { width: 25px; height: 24px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 5px; color: var(--pc-text-2); background: none; cursor: pointer; }
.batch-image-actions button:hover,.batch-image-actions a:hover { background: var(--pc-surface-2); color: var(--pc-primary); }
@media(max-width:560px) { .batch-card { padding: 12px; } .batch-image { width: calc(50% - 5px); } }
</style>

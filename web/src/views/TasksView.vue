<template>
  <div class="page-wrap glass-panel">
    <div class="page-title-row">
      <div class="page-title">
        <ListChecks :size="20" style="color:var(--pc-primary)" />
        <span>任务中心</span>
        <n-tag v-if="studio.stats.running" size="small" type="info" :bordered="false">{{ studio.stats.running }} 运行中</n-tag>
        <n-tag v-if="studio.stats.counts.queued" size="small" :bordered="false">{{ studio.stats.counts.queued }} 排队中</n-tag>
      </div>

      <div style="display:flex; gap:8px; flex-wrap:wrap">
        <n-button size="small" type="primary" secondary @click="openManualPull(null)">
          <template #icon><Download :size="14" /></template>手动拉取链接
        </n-button>
        <n-button size="small" :type="queueCfg.paused ? 'success' : 'warning'" secondary @click="togglePauseQueue">
          <template #icon>
            <Play v-if="queueCfg.paused" :size="14" />
            <Pause v-else :size="14" />
          </template>
          {{ queueCfg.paused ? '恢复全局队列' : '暂停全局队列' }}
        </n-button>
        <n-button size="small" secondary @click="studio.refreshTasks()">
          <template #icon><RefreshCw :size="14" /></template>刷新
        </n-button>
        <n-dropdown :options="clearOptions" trigger="click" @select="onClear">
          <n-button size="small" secondary type="error">清理记录</n-button>
        </n-dropdown>
      </div>
    </div>

    <!-- 并发控制台：全局 + 每个服务商独立并发 -->
    <div class="ctrl-panel glass-subtle">
      <div class="ctrl-global">
        <div class="ctrl-item">
          <span class="muted">全局最大并发</span>
          <n-input-number
            v-model:value="queueCfg.maxConcurrency"
            size="tiny"
            :min="1"
            :max="16"
            style="width: 90px"
            @update:value="saveQueueCfg"
          />
        </div>
        <div class="ctrl-item">
          <span class="muted">失败自动重试</span>
          <n-input-number
            v-model:value="queueCfg.autoRetry"
            size="tiny"
            :min="0"
            :max="5"
            style="width: 84px"
            @update:value="saveQueueCfg"
          />
          <span class="muted-3" style="font-size: 11px">次</span>
        </div>
      </div>

      <div class="ctrl-providers">
        <span class="muted-3" style="font-size: 12px">各供应商独立并发限制：</span>
        <div v-for="p in studio.providers" :key="p.id" class="pv-conc-chip">
          <span class="pv-dot" :class="{ busy: (studio.stats.perProvider[p.id] || 0) > 0 }" />
          <span>{{ p.name }}</span>
          <span class="mono muted" style="font-size: 11px">
            {{ studio.stats.perProvider[p.id] || 0 }} /
          </span>
          <n-input-number
            :value="p.concurrency"
            size="tiny"
            :min="1"
            :max="12"
            :show-button="false"
            style="width: 44px"
            @update:value="(v: number | null) => v && updateProviderConc(p.id, v)"
          />
        </div>
        <div v-if="visibleTasks.length < filteredTasks.length" style="text-align:center; padding: 12px 0">
          <n-button size="small" secondary @click="taskRenderLimit += 40">
            加载更多任务（{{ visibleTasks.length }} / {{ filteredTasks.length }}）
          </n-button>
        </div>
      </div>
    </div>

    <!-- 状态切换 -->
    <div class="status-tabs">
      <button
        v-for="s in statusTabs"
        :key="s.id"
        class="st-pill"
        :class="{ active: activeTab === s.id }"
        @click="activeTab = s.id"
      >
        <span>{{ s.label }}</span>
        <span class="st-cnt">{{ s.count }}</span>
      </button>
    </div>

    <!-- 任务列表 -->
    <div class="page-scroll">
      <div v-if="!filteredTasks.length" class="empty-box">
        <EmptyState
          :icon="ListChecks"
          :title="emptyTitle"
          :hint="emptyHint"
        >
          <n-button v-if="activeTab !== 'all'" size="small" secondary @click="activeTab = 'all'">查看全部任务</n-button>
          <n-button v-else size="small" type="primary" @click="router.push('/create')">去创作页生成</n-button>
        </EmptyState>
      </div>
      <div v-else class="task-list">
        <div v-for="t in visibleTasks" :key="t.id" class="task-card glass-subtle">
          <div class="task-top">
            <div class="task-badges">
              <n-tag size="small" :type="statusType(t.status)" :bordered="false">{{ statusText(t.status) }}</n-tag>
              <b>{{ t.modelName }}</b>
              <n-tag v-if="t.providerId" size="tiny" :bordered="false">{{ providerName(t.providerId) }}</n-tag>
              <n-tag v-if="t.source === 'canvas'" size="tiny" type="info" :bordered="false">画布</n-tag>
              <span v-if="t.params.size" class="mono muted-3" style="font-size: 12px">{{ t.params.size }}</span>
              <span class="muted-3" style="font-size: 12px">尝试 {{ t.attempts }} 次</span>
            </div>
            <div class="task-time muted-3" style="font-size: 12px">
              {{ fmtTime(t.createdAt) }} · 耗时 {{ fmtDuration(liveElapsed(t)) }}
            </div>
          </div>

          <div class="task-prompt" :class="{ expanded: expanded.has(t.id) }">{{ cleanPrompt(t.prompt) }}</div>
          <button
            v-if="isLongTaskPrompt(t.prompt)"
            class="prompt-toggle"
            @click="expanded.has(t.id) ? expanded.delete(t.id) : expanded.add(t.id)"
          >
            {{ expanded.has(t.id) ? '收起' : '展开全文' }}
          </button>

          <div v-if="t.status === 'running' || t.status === 'queued'" class="task-prog">
            <n-progress
              type="line"
              :percentage="progressPct(t)"
              :processing="t.status === 'running'"
              :height="6"
              :show-indicator="false"
            />
          </div>

          <div v-if="t.error" class="task-err">{{ t.error }}</div>
          <div v-if="t.warning" class="task-warning" role="status">{{ t.warning }}</div>

          <div v-if="t.status !== 'succeeded' && t.pullUrls?.length" class="task-pull-bar">
            <span class="muted" style="font-size: 12px">
              检测到 {{ t.pullUrls.length }} 张上游已生成的结果图，可直接拉取到本地图库
            </span>
            <n-button
              size="tiny"
              type="primary"
              :loading="pullingTaskIds.has(t.id)"
              @click="quickPullTask(t)"
            >
              <template #icon><Download :size="12" /></template>
              一键拉取 ({{ t.pullUrls.length }})
            </n-button>
          </div>

          <!-- 结果缩略图 -->
          <div v-if="t.images?.length" class="task-imgs">
            <img
              v-for="img in t.images"
              :key="img.id"
              :src="`${img.thumb}?w=256`"
              loading="lazy"
              decoding="async"
              class="task-thumb"
              @click="openDetail(img.id)"
            />
          </div>

          <div class="task-ops">
            <n-button v-if="t.status === 'queued'" size="tiny" secondary @click="pause(t.id)">暂停</n-button>
            <n-button v-if="t.status === 'paused'" size="tiny" type="primary" secondary @click="resume(t.id)">恢复</n-button>
            <n-button v-if="t.status === 'running' || t.status === 'queued' || t.status === 'paused'" size="tiny" type="error" secondary @click="cancel(t.id)">取消</n-button>
            <n-button
              v-if="t.status === 'failed' || t.status === 'canceled'"
              size="tiny"
              :type="t.pullUrls?.length ? 'primary' : 'default'"
              secondary
              :loading="pullingTaskIds.has(t.id)"
              @click="t.pullUrls?.length ? quickPullTask(t) : openManualPull(t)"
            >
              <template #icon><Download :size="12" /></template>
              {{ t.pullUrls?.length ? `拉取结果图 (${t.pullUrls.length})` : '手动拉取链接' }}
            </n-button>
            <n-button
              v-if="(t.status === 'failed' || t.status === 'canceled') && t.pullUrls?.length"
              size="tiny"
              secondary
              @click="openManualPull(t)"
            >
              编辑链接拉取
            </n-button>
            <n-button v-if="t.status === 'failed' || t.status === 'canceled'" size="tiny" type="warning" secondary @click="retry(t.id)">失败重试</n-button>
            <n-dropdown
              v-if="(t.status === 'failed' || t.status === 'canceled') && altProvidersFor(t).length > 1"
              :options="altProvidersFor(t)"
              trigger="click"
              @select="(pid: string) => retry(t.id, pid)"
            >
              <n-button size="tiny" secondary>换供应商重试</n-button>
            </n-dropdown>
            <n-button v-if="t.status === 'succeeded'" size="tiny" secondary @click="retry(t.id)">再来一次</n-button>
            <n-button v-if="t.prompt" size="tiny" secondary @click="copyTaskPrompt(t.prompt)">复制提示词</n-button>
            <n-button size="tiny" secondary @click="reuseToCreate(t)">带回创作页</n-button>
            <n-popconfirm @positive-click="remove(t.id)">
              <template #trigger>
                <n-button size="tiny" quaternary type="error" style="margin-left:auto">删除记录</n-button>
              </template>
              删除这条任务记录？已生成的图片仍保留在图库。
            </n-popconfirm>
          </div>
        </div>
        <div v-if="visibleTasks.length < filteredTasks.length" style="text-align:center; padding: 12px 0">
          <n-button size="small" secondary @click="taskRenderLimit += 40">
            加载更多任务（{{ visibleTasks.length }} / {{ filteredTasks.length }}）
          </n-button>
        </div>
      </div>
    </div>

    <ImageDetailModal
      v-model:show="detailVisible"
      :image-id="detailId"
      :items="allTaskImages"
      @update:image-id="(id) => detailId = id"
      @deleted="onTaskImageDeleted"
    />

    <PullImageModal
      v-model:show="pullModalVisible"
      :task="pullModalTask"
      @pulled="onPulled"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import { ListChecks, Play, Pause, RefreshCw, Download } from 'lucide-vue-next';
import { post, put, patch, del, fmtDuration, fmtTime, cleanPrompt, copyToClipboard } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { TaskItem } from '@/types';
import ImageDetailModal from '@/components/ImageDetailModal.vue';
import PullImageModal from '@/components/PullImageModal.vue';
import EmptyState from '@/components/EmptyState.vue';

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();

const activeTab = ref('all');
const taskRenderLimit = ref(40);
const queueCfg = reactive({
  maxConcurrency: studio.queue.maxConcurrency || 4,
  paused: studio.queue.paused || false,
  autoRetry: studio.queue.autoRetry || 0,
});

const detailVisible = ref(false);
const detailId = ref<number | null>(null);
const pullModalVisible = ref(false);
const pullModalTask = ref<TaskItem | null>(null);
const pullingTaskIds = reactive(new Set<string>());
const allTaskImages = computed(() => filteredTasks.value.flatMap((t) => t.images || []));
const nowTick = ref(Date.now());
const expanded = reactive(new Set<string>());
let timer: any = null;

const statusTabs = computed(() => {
  const c = studio.stats.counts || {};
  return [
    { id: 'all', label: '全部', count: studio.tasks.length },
    { id: 'active', label: '进行中 / 排队', count: (c.running || 0) + (c.queued || 0) + (c.paused || 0) },
    { id: 'succeeded', label: '已完成', count: c.succeeded || 0 },
    { id: 'failed', label: '失败 / 取消', count: (c.failed || 0) + (c.canceled || 0) },
  ];
});

const emptyTitle = computed(() => (activeTab.value === 'all' ? '还没有任务记录' : '当前分类暂无任务'));
const emptyHint = computed(() => (activeTab.value === 'all'
  ? '在创作页提交一次生图，任务会实时出现在这里，并保留完整参数与失败原因。'
  : '换个分类看看，或回到「全部」查看历史任务。'));

const filteredTasks = computed(() => {
  if (activeTab.value === 'all') return studio.tasks;
  if (activeTab.value === 'active') return studio.tasks.filter((t) => ['running', 'queued', 'paused'].includes(t.status));
  if (activeTab.value === 'succeeded') return studio.tasks.filter((t) => t.status === 'succeeded');
  return studio.tasks.filter((t) => ['failed', 'canceled'].includes(t.status));
});

const visibleTasks = computed(() => filteredTasks.value.slice(0, taskRenderLimit.value));

const clearOptions = [
  { label: '清理已完成', key: 'succeeded' },
  { label: '清理失败与取消', key: 'failed,canceled' },
  { label: '清理全部已结束', key: 'succeeded,failed,canceled' },
];

function isLongTaskPrompt(text?: string | null) {
  const s = cleanPrompt(text);
  return s.length > 100 || s.split('\n').length > 3;
}

function copyTaskPrompt(text: string) {
  copyToClipboard(text).then(() => msg.success('提示词已复制'));
}

function providerName(id: string) {
  return studio.providerMap.get(id)?.name || id;
}

function statusText(s: string) {
  const m: Record<string, string> = { queued: '排队中', running: '生成中', paused: '已暂停', succeeded: '已完成', failed: '失败', canceled: '已取消' };
  return m[s] || s;
}

function statusType(s: string): any {
  const m: Record<string, string> = { queued: 'default', running: 'info', paused: 'warning', succeeded: 'success', failed: 'error', canceled: 'default' };
  return m[s] || 'default';
}

function liveElapsed(t: TaskItem) {
  if (t.status === 'running' && t.startedAt) return Math.max(0, nowTick.value - new Date(t.startedAt).getTime());
  return t.elapsed || 0;
}

function progressPct(t: TaskItem) {
  if (t.status === 'queued') return 8;
  const est = t.estimateMs || 45000;
  return Math.min(95, Math.max(12, Math.round((liveElapsed(t) / est) * 90)));
}

function altProvidersFor(t: TaskItem) {
  const m = t.modelId ? studio.modelMap.get(t.modelId) : null;
  if (!m) return [];
  return m.endpoints
    .filter((e) => e.enabled)
    .map((e) => ({ label: studio.providerMap.get(e.providerId)?.name || e.providerId, key: e.providerId }));
}

async function saveQueueCfg() {
  const val = { maxConcurrency: queueCfg.maxConcurrency, paused: queueCfg.paused, autoRetry: queueCfg.autoRetry };
  await put('/api/settings/queue', { value: val });
  studio.queue = val;
}

async function togglePauseQueue() {
  queueCfg.paused = !queueCfg.paused;
  await saveQueueCfg();
  msg.info(queueCfg.paused ? '已暂停队列调度（进行中任务不受影响）' : '已恢复队列调度');
}

async function updateProviderConc(pid: string, concurrency: number) {
  await patch(`/api/providers/${pid}`, { concurrency });
  await studio.refreshProviders();
  msg.success('已更新该供应商并发限制');
}

async function pause(id: string) { await post(`/api/tasks/${id}/pause`); }
async function resume(id: string) { await post(`/api/tasks/${id}/resume`); }
async function cancel(id: string) { await post(`/api/tasks/${id}/cancel`); }
async function retry(id: string, providerId?: string) {
  await post(`/api/tasks/${id}/retry`, providerId ? { providerId } : {});
  msg.success('已重新加入队列');
}

async function quickPullTask(t: TaskItem) {
  if (pullingTaskIds.has(t.id)) return;
  pullingTaskIds.add(t.id);
  try {
    const r = await post(`/api/tasks/${t.id}/pull`);
    if (r.facets) studio.facets = r.facets;
    const count = r.images?.length || 0;
    if (r.failed?.length) {
      msg.warning(`已拉取 ${count} 张，另有 ${r.failed.length} 张失败`);
    } else {
      msg.success(`已成功拉取 ${count} 张结果图到本地图库`);
    }
    await studio.refreshTasks();
  } catch (err: any) {
    msg.error(err?.message || '拉取失败');
  } finally {
    pullingTaskIds.delete(t.id);
  }
}

function openManualPull(t: TaskItem | null) {
  pullModalTask.value = t;
  pullModalVisible.value = true;
}

function onPulled() {
  studio.refreshTasks();
}

async function remove(id: string) { await del(`/api/tasks/${id}`); }

async function onClear(key: string) {
  const r = await post('/api/tasks/clear', { statuses: key.split(',') });
  msg.success(`已清理 ${r.deleted} 条记录`);
}

function reuseToCreate(t: TaskItem) {
  studio.sendToCreate({
    prompt: t.prompt,
    negativePrompt: t.negativePrompt,
    modelId: t.modelId,
    modelName: t.modelName,
    providerId: t.forcedProvider || t.providerId,
    params: t.params,
    refs: t.refs,
    projectId: t.projectId,
  });
  router.push('/create');
}

function openDetail(id: number) {
  detailId.value = id;
  detailVisible.value = true;
}

function onTaskImageDeleted({ id }: { id: number }) {
  for (const t of studio.tasks) {
    if (t.images?.length) t.images = t.images.filter((i) => i.id !== id);
  }
}

onMounted(() => {
  Object.assign(queueCfg, studio.queue);
  studio.refreshTasks();
  timer = setInterval(() => {
    if (studio.stats.running > 0) nowTick.value = Date.now();
  }, 1000);
});

onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.ctrl-panel {
  padding: 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ctrl-global, .ctrl-providers {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
}

.ctrl-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pv-conc-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  background: var(--pc-surface);
  border: 1px solid var(--pc-border);
  font-size: 12px;
}

.pv-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--pc-text-3);
}

.pv-dot.busy {
  background: var(--pc-accent);
  box-shadow: 0 0 8px var(--pc-accent);
}

.status-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.st-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  font-size: 13px;
  cursor: pointer;
}

.st-pill.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
  font-weight: 600;
}

.st-cnt {
  font-size: 11px;
  opacity: 0.8;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.task-card {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  content-visibility: auto;
  contain-intrinsic-size: 100% 160px;
}

.task-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.task-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.task-prompt {
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--pc-text-2);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}

.task-prompt.expanded {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
  color: var(--pc-text);
}

.prompt-toggle {
  align-self: flex-start;
  border: none;
  background: none;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-primary);
  cursor: pointer;
}

.prompt-toggle:hover {
  text-decoration: underline;
}

.prompt-toggle:focus-visible {
  outline: 2px solid var(--pc-primary);
  outline-offset: 2px;
  border-radius: 3px;
}

.task-err {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(244, 63, 94, 0.12);
  color: #fb7185;
  font-size: 12px;
}

.task-warning {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
  font-size: 12px;
  line-height: 1.6;
}

.task-pull-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(var(--pc-primary-rgb), 0.1);
  border: 1px solid rgba(var(--pc-primary-rgb), 0.25);
}

.task-imgs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.task-thumb {
  width: 84px;
  height: 84px;
  border-radius: 8px;
  object-fit: cover;
  cursor: pointer;
  border: 1px solid var(--pc-border);
  transition: transform 0.14s ease, border-color 0.14s ease;
}

.task-thumb:hover {
  transform: scale(1.04);
  border-color: var(--pc-primary);
}

.task-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px solid var(--pc-border);
}

.empty-box {
  height: 100%;
  min-height: 280px;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>

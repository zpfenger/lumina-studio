<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="modalTitle"
    style="width: min(560px, 94vw)"
  >
    <div class="pull-form">
      <div v-if="task" class="pull-task-hint glass-subtle">
        <div class="pull-task-meta">
          <n-tag size="tiny" type="primary" :bordered="false">{{ task.modelName }}</n-tag>
          <n-tag v-if="task.providerId" size="tiny" :bordered="false">{{ providerName(task.providerId) }}</n-tag>
          <span v-if="task.pullUrls?.length" class="muted-3" style="font-size: 12px">
            已识别 {{ task.pullUrls.length }} 个结果图链接
          </span>
        </div>
        <div class="pull-task-prompt line-clamp-2 muted">{{ task.prompt }}</div>
      </div>

      <div class="field-block">
        <div class="field-label-row">
          <span class="field-label">图片链接（每行一个，支持多张同时拉取）</span>
          <span class="muted-3" style="font-size: 11px">
            {{ task ? '支持直接粘贴完整链接或相对路径' : '粘贴完整 http(s):// 链接，或选供应商后粘贴 /api/... 路径' }}
          </span>
        </div>
        <n-input
          v-model:value="urlsText"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 7 }"
          placeholder="https://mengmaai.pro/api/v1/gallery/media/xxx.png"
        />
      </div>

      <template v-if="!task">
        <div class="field-grid">
          <div class="field-block">
            <span class="field-label">关联供应商（可选，用于补全相对路径与鉴权）</span>
            <n-select
              v-model:value="providerId"
              size="small"
              clearable
              placeholder="自动按域名匹配"
              :options="providerOptions"
            />
          </div>
          <div class="field-block">
            <span class="field-label">归入项目（可选）</span>
            <n-select
              v-model:value="projectId"
              size="small"
              clearable
              placeholder="未分类"
              :options="projectOptions"
            />
          </div>
        </div>

        <div class="field-block">
          <span class="field-label">提示词 / 备注（可选，保存到图库元数据）</span>
          <n-input
            v-model:value="promptDraft"
            type="textarea"
            size="small"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="留空也可以，稍后可在图片详情里补充…"
          />
        </div>
      </template>

      <div v-if="lastFailed.length" class="pull-warn">
        <div class="pull-warn-title">部分链接拉取失败（{{ lastFailed.length }}）：</div>
        <div v-for="(f, i) in lastFailed" :key="i" class="pull-warn-item mono">
          {{ f.url }} — {{ f.error }}
        </div>
      </div>
    </div>

    <template #footer>
      <div class="pull-foot">
        <span class="muted-3" style="font-size: 12px">
          拉取后会自动落盘至本地 <span class="mono">out/</span> 并收录进图库
        </span>
        <div style="display:flex; gap:8px">
          <n-button size="small" secondary :disabled="pulling" @click="visible = false">取消</n-button>
          <n-button
            size="small"
            type="primary"
            :loading="pulling"
            :disabled="!parsedUrls.length"
            @click="submit"
          >
            {{ pulling ? '拉取中…' : `开始拉取 (${parsedUrls.length})` }}
          </n-button>
        </div>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useMessage } from 'naive-ui';
import { post } from '@/api';
import { useStudioStore } from '@/stores/studio';
import type { ImageItem, TaskItem } from '@/types';

const props = defineProps<{
  show: boolean;
  task?: TaskItem | null;
}>();

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void;
  (e: 'pulled', payload: { items: ImageItem[]; task?: TaskItem }): void;
}>();

const studio = useStudioStore();
const msg = useMessage();

const visible = computed({
  get: () => props.show,
  set: (v) => emit('update:show', v),
});

const urlsText = ref('');
const providerId = ref<string | null>(null);
const projectId = ref<string | null>(null);
const promptDraft = ref('');
const pulling = ref(false);
const lastFailed = ref<{ url: string; error: string }[]>([]);

const modalTitle = computed(() => (props.task ? '手动拉取任务结果图' : '手动拉取远程图片'));

const providerOptions = computed(() => studio.providers.map((p) => ({ label: p.name, value: p.id })));
const projectOptions = computed(() => studio.projects.map((p) => ({ label: p.name, value: p.id })));

const parsedUrls = computed(() =>
  urlsText.value
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean),
);

function providerName(id: string) {
  return studio.providerMap.get(id)?.name || id;
}

watch(
  () => [props.show, props.task] as const,
  ([open, t]) => {
    if (!open) return;
    lastFailed.value = [];
    if (t) {
      urlsText.value = (t.pullUrls || []).join('\n');
      providerId.value = t.providerId || t.forcedProvider || null;
      projectId.value = t.projectId || null;
      promptDraft.value = t.prompt || '';
    } else {
      urlsText.value = '';
      providerId.value = null;
      projectId.value = null;
      promptDraft.value = '';
    }
  },
  { immediate: true },
);

async function submit() {
  const urls = parsedUrls.value;
  if (!urls.length) return msg.warning('请先粘贴图片链接');
  pulling.value = true;
  lastFailed.value = [];
  try {
    if (props.task) {
      const r = await post(`/api/tasks/${props.task.id}/pull`, { urls });
      if (r.facets) studio.facets = r.facets;
      lastFailed.value = r.failed || [];
      const count = r.images?.length || 0;
      if (lastFailed.value.length) {
        msg.warning(`已拉取 ${count} 张，${lastFailed.value.length} 张失败`);
      } else {
        msg.success(`已拉取 ${count} 张图片到本地图库`);
        visible.value = false;
      }
      emit('pulled', { items: r.images || [], task: r.item });
    } else {
      const r = await post('/api/images/pull', {
        urls,
        providerId: providerId.value,
        projectId: projectId.value,
        prompt: promptDraft.value.trim(),
      });
      if (r.facets) studio.facets = r.facets;
      lastFailed.value = r.failed || [];
      const count = r.items?.length || 0;
      if (lastFailed.value.length) {
        msg.warning(`已拉取 ${count} 张，${lastFailed.value.length} 张失败`);
      } else {
        msg.success(`已拉取 ${count} 张图片到本地图库`);
        visible.value = false;
      }
      emit('pulled', { items: r.items || [] });
    }
  } catch (err: any) {
    msg.error(err?.message || '拉取失败');
  } finally {
    pulling.value = false;
  }
}
</script>

<style scoped>
.pull-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pull-task-hint {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pull-task-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pull-task-prompt {
  font-size: 12px;
  line-height: 1.5;
}

.field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.field-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--pc-text-2);
}

.pull-warn {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.28);
  color: #f59e0b;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pull-warn-title {
  font-weight: 600;
}

.pull-warn-item {
  word-break: break-all;
  font-size: 11px;
  opacity: 0.92;
}

.pull-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
</style>

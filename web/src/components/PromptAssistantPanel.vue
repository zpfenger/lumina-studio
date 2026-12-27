<template>
  <div class="assistant-panel" :class="{ 'is-embedded': embedded, 'is-compact': compact }">
    <n-alert v-if="error" type="error" :show-icon="false" closable @close="error = ''">{{ error }}</n-alert>

    <div v-if="!models.length && !loading" class="assistant-empty">
      <span>尚未配置可用{{ operation === 'reverse' ? '视觉' : '文本' }}模型</span>
      <n-button text type="primary" size="small" @click="openSettings">前往设置</n-button>
    </div>

    <template v-if="compact">
      <div class="compact-row">
        <n-select v-model:value="selectedModel" :options="models" filterable :loading="loading" size="small" placeholder="选择模型" />
        <n-button type="primary" size="small" :loading="busy" :disabled="runDisabled" @click="run">{{ actionLabel }}</n-button>
        <n-button v-if="busy && job" size="small" secondary @click="cancel">取消</n-button>
        <n-button v-if="job && ['failed', 'canceled'].includes(job.status)" size="small" secondary :disabled="busy || saving" @click="retry">重试</n-button>
        <span v-if="statusText" class="assistant-status" role="status">{{ statusText }}</span>
      </div>
    </template>

    <template v-else>
      <div class="assistant-controls">
        <label class="ctl ctl-model">
          <span>{{ operation === 'reverse' ? '视觉模型' : '模型' }}</span>
          <n-select v-model:value="selectedModel" :options="models" filterable :loading="loading" size="small" placeholder="选择模型" />
        </label>
        <label v-if="operation !== 'translate'" class="ctl">
          <span>输出语言</span>
          <n-select v-model:value="language" :options="languageOptions" size="small" />
        </label>
        <label v-if="operation === 'optimize'" class="ctl">
          <span>优化方式</span>
          <n-select v-model:value="style" :options="styleOptions" size="small" />
        </label>
        <label v-if="operation === 'generate'" class="ctl">
          <span>生成方式</span>
          <n-select v-model:value="generationMode" :options="generationOptions" size="small" />
        </label>
        <label v-if="operation === 'reverse'" class="ctl">
          <span>反推范围</span>
          <n-select v-model:value="focus" :options="focusOptions" size="small" />
        </label>
        <n-button v-if="embedded" text size="tiny" class="ctl-collapse" @click="close">收起</n-button>
      </div>

      <p v-if="operation === 'reverse' && selectedConnection?.location !== 'local'" class="assistant-tip muted-3">
        {{ selectedConnection?.location === 'cloud' ? '云端服务将接收这张图片。' : '运行位置未确认，所选服务可能接收图片。' }}
      </p>

      <div class="assistant-content">
        <div v-if="operation === 'reverse'" class="assistant-col">
          <span class="field-label">图片</span>
          <div class="assistant-image">
            <img v-if="imagePreview" :src="imagePreview" :alt="selectedImage?.name || '反推输入图片'" />
            <span v-else class="muted-3">上传或选择图片</span>
          </div>
          <div class="assistant-image-actions">
            <n-button size="tiny" secondary @click="imageInput?.click()">上传图片</n-button>
            <n-button size="tiny" secondary @click="pickerShow = true">选择参考图 / 图库</n-button>
            <span v-if="job?.input.imageSnapshot" class="muted-3 snapshot-info">{{ job.input.imageSnapshot.width }} × {{ job.input.imageSnapshot.height }} · {{ Math.round(job.input.imageSnapshot.bytes / 1024) }} KB{{ job.input.imageSnapshot.resized ? ' · 已缩放' : '' }}</span>
          </div>
          <input ref="imageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="uploadImage" />
          <n-input v-model:value="requirements" size="small" placeholder="补充要求（可选），例如保留画面文字" />
          <div class="assistant-checks">
            <n-checkbox v-model:checked="includeReference" size="small">应用时同时作为参考图</n-checkbox>
            <n-checkbox v-model:checked="saveExample" size="small">存为模板时附带示例图</n-checkbox>
          </div>
        </div>

        <div v-else class="assistant-col">
          <span class="field-label">{{ fieldLabel }}</span>
          <n-input v-model:value="inputText" type="textarea" :rows="inputRows" :readonly="operation === 'translate' && Boolean(promptId)" :placeholder="inputPlaceholder" />
          <template v-if="operation === 'generate'">
            <div class="generation-row">
              <n-input v-model:value="generationCategory" size="small" placeholder="分类（可选）" />
              <n-input v-model:value="generationStyle" size="small" placeholder="风格（可选）" />
              <n-input-number v-model:value="count" :min="1" :max="5" size="small" style="width: 86px" />
            </div>
          </template>
          <n-input v-if="operation === 'optimize'" v-model:value="requirements" size="small" placeholder="补充要求（可选），例如保留主体、突出自然光" />
        </div>

        <div class="assistant-col">
          <span class="field-label">{{ resultLabel }}</span>
          <n-input v-model:value="result" type="textarea" :rows="resultRows" placeholder="结果可编辑" />
        </div>
      </div>

      <div class="assistant-actions">
        <span class="assistant-status" role="status">{{ statusText }}</span>
        <div class="assistant-buttons">
          <n-button v-if="busy && job" size="small" secondary @click="cancel">取消</n-button>
          <n-button v-if="job && ['failed', 'canceled'].includes(job.status)" size="small" secondary :disabled="busy || saving" @click="retry">重试</n-button>
          <n-button v-if="result.trim()" size="small" secondary :disabled="busy" @click="copy">复制</n-button>
          <n-button v-if="showSave && result.trim()" size="small" secondary :loading="saving" :disabled="busy || saving" @click="savePrompt">存为模板</n-button>
          <n-button v-if="result.trim()" size="small" secondary :disabled="busy || saving" @click="apply">{{ applyText }}</n-button>
          <n-button type="primary" size="small" :loading="busy" :disabled="runDisabled || saving" @click="run">{{ actionLabel }}</n-button>
        </div>
      </div>
    </template>

    <ReferencePickerModal v-model:show="pickerShow" :max="1" @select="selectImage" />
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import { get, post, copyToClipboard, fileToDataUrl } from '@/api';
import type { RefItem } from '@/types';
import type { LlmConnection, LlmDefaults, LlmImageInput, LlmJob, LlmOperation } from '@/llm-types';
import ReferencePickerModal from './ReferencePickerModal.vue';

const props = withDefaults(defineProps<{
  show: boolean;
  operation?: LlmOperation;
  text?: string;
  promptId?: string | null;
  category?: string;
  image?: LlmImageInput | null;
  embedded?: boolean;
  compact?: boolean;
  applyLabel?: string;
  showSave?: boolean;
}>(), { operation: 'optimize', text: '', promptId: null, category: '', image: null, embedded: false, compact: false, applyLabel: '', showSave: true });

const emit = defineEmits<{
  'update:show': [value: boolean];
  apply: [value: string, original: string, image?: LlmImageInput];
  saved: [];
  completed: [job: LlmJob];
}>();

const router = useRouter();
const msg = useMessage();
const inputText = ref('');
const result = ref('');
const requirements = ref('');
const selectedModel = ref<string | null>(null);
const connections = ref<LlmConnection[]>([]);
const language = ref('zh');
const style = ref('保留原意，补充合理的构图与光影');
const generationMode = ref('requirements');
const generationCategory = ref('');
const generationStyle = ref('');
const count = ref<number | null>(1);
const focus = ref('完整图像提示词');
const loading = ref(false);
const submitting = ref(false);
const saving = ref(false);
const error = ref('');
const job = ref<LlmJob | null>(null);
const selectedImage = ref<LlmImageInput | null>(null);
const submittedImage = ref<LlmImageInput | null>(null);
const imageInput = ref<HTMLInputElement | null>(null);
const pickerShow = ref(false);
const includeReference = ref(false);
const saveExample = ref(true);
const submittedText = ref('');
let polling = 0;
let alive = true;
let sessionKey = '';
let deliveredJob = '';

interface AssistantSession {
  text: string;
  result: string;
  requirements: string;
  job: LlmJob | null;
  image: LlmImageInput | null;
  submittedImage: LlmImageInput | null;
  submittedText: string;
  model: string | null;
  deliveredJob: string;
  includeReference: boolean;
  submitting: boolean;
  error: string;
}
const sessions = new Map<string, AssistantSession>();
function snapshotSession(): AssistantSession {
  return {
    text: inputText.value, result: result.value, requirements: requirements.value, job: job.value,
    image: selectedImage.value, submittedImage: submittedImage.value, submittedText: submittedText.value,
    model: selectedModel.value, deliveredJob, includeReference: includeReference.value,
    submitting: submitting.value, error: error.value,
  };
}
function restoreSession(state: AssistantSession) {
  inputText.value = state.text; result.value = state.result; requirements.value = state.requirements;
  job.value = state.job; selectedImage.value = state.image; submittedImage.value = state.submittedImage;
  submittedText.value = state.submittedText; selectedModel.value = state.model; deliveredJob = state.deliveredJob;
  includeReference.value = state.includeReference; submitting.value = state.submitting; error.value = state.error;
}

const actionLabel = computed(() => ({ optimize: '优化提示词', translate: '翻译为中文', generate: '生成提示词', reverse: '反推提示词' }[props.operation]));
const applyText = computed(() => props.applyLabel || (props.operation === 'translate' ? (props.promptId ? '查看译文' : '带入创作') : props.operation === 'reverse' ? '带入创作' : '应用到提示词'));
const fieldLabel = computed(() => ({ optimize: '当前提示词', translate: '英文原文', generate: '主题与要求', reverse: '' }[props.operation]));
const resultLabel = computed(() => (props.operation === 'translate' ? '中文译文' : '建议提示词'));
const inputPlaceholder = computed(() => ({
  optimize: '输入要优化的提示词',
  translate: '粘贴英文提示词',
  generate: '描述主题、场景或限制；随机模式可留空',
  reverse: '',
}[props.operation]));
const inputRows = computed(() => (props.operation === 'generate' ? (props.embedded ? 3 : 5) : (props.embedded ? 5 : 9)));
const resultRows = computed(() => (props.embedded ? 5 : 11));
const busy = computed(() => submitting.value || Boolean(job.value && ['queued', 'running'].includes(job.value.status)));
const statusText = computed(() => submitting.value ? '提交中…' : job.value?.status === 'queued' ? '排队中…' : job.value?.status === 'running' ? '生成中…' : job.value?.status === 'succeeded' ? '已完成' : '');
const runDisabled = computed(() => !selectedModel.value || busy.value || saving.value || (['optimize', 'translate'].includes(props.operation) && !inputText.value.trim()) || (props.operation === 'reverse' && !selectedImage.value));
const languageOptions = [{ label: '中文', value: 'zh' }, { label: '英文', value: 'en' }, { label: '中英双语', value: 'bilingual' }];
const generationOptions = [{ label: '按要求生成', value: 'requirements' }, { label: '随机生成', value: 'random' }];
const focusOptions = ['完整图像提示词', '主体与动作', '画面风格', '构图与光影'].map(value => ({ label: value, value }));
const styleOptions = [{ label: '保留原意', value: '保留原意，补充合理的构图与光影' }, { label: '丰富细节', value: '保留主体与要求，丰富合理的场景、构图和光影细节' }, { label: '精简表达', value: '保留所有关键要求，精简表达，避免重复' }];
const models = computed(() => connections.value.filter(connection => connection.enabled).flatMap(connection => connection.models.filter(model => (props.operation === 'reverse' ? model.vision : model.text) !== 'unsupported').map(model => ({ label: `${connection.name} / ${model.id}${(props.operation === 'reverse' ? model.vision : model.text) === 'unknown' ? '（能力未验证）' : ''}`, value: JSON.stringify({ connectionId: connection.id, modelId: model.id }) }))));
const selected = computed<{ connectionId: string; modelId: string } | null>(() => { try { return selectedModel.value ? JSON.parse(selectedModel.value) : null; } catch { return null; } });
const selectedConnection = computed(() => connections.value.find(connection => connection.id === selected.value?.connectionId));
const imagePreview = computed(() => selectedImage.value?.dataUrl || selectedImage.value?.url || (job.value?.input.imageSnapshot ? `/api/llm/jobs/${job.value.id}/image` : ''));

async function load(token: number) {
  loading.value = true;
  try {
    const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections');
    if (!alive || token !== polling) return;
    connections.value = data.items;
    const preferred = props.operation === 'reverse' ? data.preferences.vision : (data.preferences as any)[props.operation] || data.preferences.text;
    if (!models.value.some(model => model.value === selectedModel.value)) {
      const candidate = preferred ? JSON.stringify(preferred) : null;
      selectedModel.value = models.value.some(model => model.value === candidate) ? candidate : models.value[0]?.value || null;
    }
  } catch (failure: any) { if (token === polling) error.value = failure.message; }
  finally { if (token === polling) loading.value = false; }
}

watch(() => [props.show, props.operation, props.promptId, props.image] as const, ([show]) => {
  const token = ++polling;
  if (!show) return;
  const nextKey = JSON.stringify([props.operation, props.promptId, props.text, props.image]);
  if (nextKey !== sessionKey) {
    if (sessionKey) sessions.set(sessionKey, snapshotSession());
    sessionKey = nextKey;
    const cached = sessions.get(nextKey);
    if (cached) restoreSession(cached);
    else {
      inputText.value = props.text; selectedImage.value = props.image ? { ...props.image } : null;
      submittedImage.value = null; submittedText.value = ''; result.value = ''; requirements.value = '';
      job.value = null; selectedModel.value = null; deliveredJob = ''; includeReference.value = false;
      error.value = ''; submitting.value = false;
    }
    generationCategory.value = props.category;
  }
  load(token);
  if (job.value) poll(job.value.id, token);
}, { immediate: true });

async function poll(id: string, token: number) {
  while (alive && props.show && token === polling) {
    try {
      const data = await get<{ item: LlmJob }>(`/api/llm/jobs/${id}`);
      if (!alive || token !== polling) return;
      job.value = data.item;
      if (!['queued', 'running'].includes(data.item.status)) {
        if (data.item.status === 'succeeded' && deliveredJob !== id) {
          result.value = data.item.result; deliveredJob = id; emit('completed', data.item);
        } else if (data.item.status !== 'succeeded') error.value = data.item.error;
        return;
      }
    } catch (failure: any) {
      if (token === polling) error.value = `任务状态获取失败：${failure.message}，将继续查询。`;
    }
    await new Promise(resolve => setTimeout(resolve, 800));
  }
}

async function run() {
  if (!selected.value || busy.value || saving.value) return;
  error.value = ''; result.value = ''; deliveredJob = '';
  submittedText.value = inputText.value;
  submittedImage.value = selectedImage.value ? { ...selectedImage.value } : null;
  job.value = null; submitting.value = true;
  const key = sessionKey, pendingSession = snapshotSession(); const token = ++polling;
  try {
    const data = await post<{ item: LlmJob }>('/api/llm/jobs', {
      ...selected.value, operation: props.operation, text: submittedText.value, image: submittedImage.value,
      requirements: requirements.value, language: language.value, focus: focus.value,
      style: props.operation === 'generate' ? generationStyle.value : style.value,
      random: generationMode.value === 'random', count: count.value || 1,
      category: generationCategory.value || props.category,
      ...(props.operation === 'translate' && props.promptId ? { promptId: props.promptId } : {}),
    });
    if (!alive) return;
    if (key !== sessionKey) { sessions.set(key, { ...pendingSession, job: data.item, submittedText: data.item.input.text, submitting: false }); return; }
    submittedText.value = data.item.input.text; job.value = data.item; submitting.value = false;
    if (props.show) await poll(data.item.id, token === polling ? token : ++polling);
  } catch (failure: any) {
    if (key === sessionKey) error.value = failure.message;
    else sessions.set(key, { ...pendingSession, submitting: false, error: failure.message });
  } finally { if (key === sessionKey) submitting.value = false; }
}

async function retry() {
  if (!job.value || busy.value || saving.value) return;
  error.value = ''; result.value = ''; deliveredJob = ''; submitting.value = true;
  const key = sessionKey, pendingSession = snapshotSession();
  try {
    const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${job.value.id}/retry`);
    if (!alive) return;
    if (key !== sessionKey) { sessions.set(key, { ...pendingSession, job: data.item, submitting: false }); return; }
    job.value = data.item; submitting.value = false;
    if (props.show) await poll(data.item.id, ++polling);
  } catch (failure: any) {
    if (key === sessionKey) error.value = failure.message;
    else sessions.set(key, { ...pendingSession, submitting: false, error: failure.message });
  } finally { if (key === sessionKey) submitting.value = false; }
}

async function cancel() {
  if (!job.value) return;
  const key = sessionKey, id = job.value.id, pendingSession = snapshotSession();
  try {
    const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${id}/cancel`);
    if (!alive) return;
    if (key !== sessionKey) {
      const cached = sessions.get(key) || pendingSession;
      if (cached.job?.id === id) sessions.set(key, { ...cached, job: data.item });
      return;
    }
    if (job.value?.id !== id) return;
    job.value = data.item; polling += 1;
  } catch (failure: any) { if (key === sessionKey && job.value?.id === id) msg.error(failure.message); }
}

async function uploadImage(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 20 * 1024 * 1024) return msg.warning('请选择 20 MB 以内的 PNG、JPEG、WebP 或 GIF 图片');
    selectedImage.value = { dataUrl: await fileToDataUrl(file), name: file.name };
  } catch (failure: any) { msg.error(failure.message); }
  finally { input.value = ''; }
}

function selectImage(refs: RefItem[]) { const ref = refs[0]; if (ref) selectedImage.value = { ...ref }; }
async function copy() { try { await copyToClipboard(result.value); msg.success('已复制'); } catch { msg.error('复制失败'); } }

async function savePrompt() {
  if (saving.value || busy.value || !result.value.trim()) return;
  saving.value = true;
  const content = result.value, operation = props.operation, resultJob = job.value, category = generationCategory.value || props.category || '创意综合';
  try {
    const images: string[] = [];
    if (operation === 'reverse' && saveExample.value && resultJob?.input.imageSnapshot) {
      const response = await fetch(`/api/llm/jobs/${resultJob.id}/image`);
      if (!response.ok) throw new Error('读取示例图失败，请重试');
      const blob = await response.blob();
      const data = await fileToDataUrl(new File([blob], 'reverse.png', { type: blob.type || 'image/png' }));
      images.push((await post<{ url: string }>('/api/prompt-images', { data })).url);
    }
    await post('/api/prompts', { title: operation === 'translate' ? '中文翻译提示词' : operation === 'reverse' ? '图片反推提示词' : 'AI 创作提示词', content, category, images, note: `LLM ${operation} · ${resultJob?.modelId || ''}` });
    msg.success('已存为模板');
    emit('saved');
  } catch (failure: any) { msg.error(failure.message); }
  finally { saving.value = false; }
}

function apply() {
  if (busy.value || saving.value || !result.value.trim()) return;
  emit('apply', result.value, job.value ? submittedText.value : props.text, props.operation === 'reverse' && includeReference.value ? submittedImage.value || selectedImage.value || undefined : undefined);
  emit('update:show', false);
}
function close() { emit('update:show', false); }
function openSettings() { emit('update:show', false); router.push('/settings?section=llm'); }
onUnmounted(() => { alive = false; polling += 1; });
</script>

<style scoped>
.assistant-panel { display: flex; flex-direction: column; gap: 12px; }
.assistant-empty { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--pc-text-2); }
.assistant-controls { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
.assistant-controls .ctl { flex: 1 1 130px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.assistant-controls .ctl-model { flex: 2 1 220px; }
.assistant-controls .ctl > span { font-size: 11px; color: var(--pc-text-3); padding-left: 2px; }
.assistant-controls .ctl-collapse { margin-left: auto; align-self: center; }
.compact-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.compact-row .n-select { flex: 1; min-width: 200px; }
.assistant-tip { font-size: 12px; margin: 0; line-height: 1.5; }
.assistant-content { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; }
.assistant-col { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.field-label { font-size: 12px; color: var(--pc-text-3); }
.assistant-image { display: flex; align-items: center; justify-content: center; height: 170px; background: var(--pc-surface-2); border: 1px solid var(--pc-border); border-radius: 8px; overflow: hidden; }
.assistant-image img { max-width: 100%; max-height: 100%; object-fit: contain; }
.assistant-image-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.snapshot-info { font-size: 11px; }
.assistant-checks { display: flex; gap: 12px; flex-wrap: wrap; }
.generation-row { display: grid; grid-template-columns: 1fr 1fr 86px; gap: 8px; }
.assistant-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding-top: 2px; }
.assistant-buttons { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-left: auto; }
.assistant-status { font-size: 12px; color: var(--pc-text-3); }
.is-embedded .assistant-image { height: 140px; }
@media (max-width: 760px) {
  .assistant-content { grid-template-columns: 1fr; }
  .generation-row { grid-template-columns: 1fr 1fr; }
  .generation-row :last-child { grid-column: 1 / -1; width: 100% !important; }
}
</style>

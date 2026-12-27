<template>
  <n-modal :show="show" preset="card" :title="title" class="assistant-modal" style="width:min(940px,94vw)" @update:show="close">
    <n-alert v-if="error" type="error" closable @close="error = ''">{{ error }}</n-alert>
    <n-alert v-if="!models.length && !loading" type="info">{{ operation === 'reverse' ? '尚未配置可用视觉模型。' : '尚未配置可用文本模型。' }}<n-button text type="primary" @click="openSettings">前往设置</n-button></n-alert>
    <div class="assistant-controls">
      <label><span>{{ operation === 'reverse' ? '视觉模型' : 'LLM 模型' }}</span><n-select v-model:value="selectedModel" :options="models" filterable :loading="loading" placeholder="选择模型" /></label>
      <label v-if="operation !== 'translate'"><span>输出语言</span><n-select v-model:value="language" :options="languageOptions" /></label>
      <label v-if="operation === 'optimize'"><span>优化方式</span><n-select v-model:value="style" :options="styleOptions" /></label>
      <label v-if="operation === 'generate'"><span>生成方式</span><n-select v-model:value="generationMode" :options="generationOptions" /></label>
      <label v-if="operation === 'reverse'"><span>反推内容</span><n-select v-model:value="focus" :options="focusOptions" /></label>
    </div>
    <p v-if="selectedConnection" class="assistant-note muted-3">{{ selectedConnection.name }} / {{ selectedModelId }} · {{ locationName(selectedConnection.location) }}</p>
    <n-alert v-if="operation === 'reverse' && selectedConnection?.location !== 'local'" type="info" class="image-disclosure">{{ selectedConnection?.location === 'cloud' ? '所选云端服务会接收图片内容。' : '运行位置尚未确认；所选服务会接收图片内容，本地地址也可能转发云端。' }}服务失败不会自动切换其他模型。</n-alert>
    <div class="assistant-content">
      <div v-if="operation === 'reverse'" class="image-field">
        <span>单张图片</span>
        <div class="assistant-image"><img v-if="imagePreview" :src="imagePreview" :alt="selectedImage?.name || '反推输入图片'" /><span v-else class="muted-3">上传或选择要分析的图片</span></div>
        <div class="image-actions"><n-button size="small" secondary @click="imageInput?.click()">上传图片</n-button><n-button size="small" secondary @click="pickerShow = true">选择参考图 / 图库</n-button></div>
        <input ref="imageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="uploadImage" />
        <label class="text-field"><span>补充要求（可选）</span><n-input v-model:value="requirements" type="textarea" :rows="3" placeholder="例如：突出构图与自然光，保留画面文字" /></label>
        <p v-if="job?.input.imageSnapshot" class="assistant-note muted-3">实际输入 {{ job.input.imageSnapshot.width }} × {{ job.input.imageSnapshot.height }} · {{ Math.round(job.input.imageSnapshot.bytes / 1024) }} KB{{ job.input.imageSnapshot.resized ? '（已缩放）' : '' }}</p>
      </div>
      <label v-else-if="operation !== 'generate'" class="text-field"><span>{{ operation === 'translate' ? '英文原文（保留原文）' : '当前提示词' }}</span><n-input v-model:value="inputText" type="textarea" :rows="9" :readonly="operation === 'translate' && Boolean(promptId)" /></label>
      <div v-else class="generation-fields">
        <label class="text-field"><span>主题与要求</span><n-input v-model:value="requirements" type="textarea" :rows="5" placeholder="描述主体、场景或限制；随机模式可留空" /></label>
        <label class="text-field"><span>分类（可选）</span><n-input v-model:value="generationCategory" placeholder="例如：人像摄影、场景建筑" /></label>
        <label class="text-field"><span>风格（可选）</span><n-input v-model:value="generationStyle" placeholder="例如：胶片摄影、水彩插画" /></label>
        <label class="text-field"><span>候选数量</span><n-input-number v-model:value="count" :min="1" :max="5" /></label>
      </div>
      <label class="text-field"><span>{{ operation === 'translate' ? '中文译文' : '建议提示词' }}</span><n-input v-model:value="result" type="textarea" :rows="12" placeholder="结果是可编辑候选，应用前可以继续修改" /></label>
    </div>
    <label v-if="operation === 'optimize'" class="text-field supplementary"><span>补充要求（可选）</span><n-input v-model:value="requirements" placeholder="例如：保留主体，突出自然光和近景构图" /></label>
    <n-alert v-if="inputChanged" type="warning" class="image-disclosure">当前输入已在提交后修改。建议对应提交时的输入，请核对后再应用。</n-alert>
    <div v-if="operation === 'reverse' && result" class="image-actions supplementary"><n-checkbox v-model:checked="includeReference">应用时同时作为参考图</n-checkbox><n-checkbox v-model:checked="saveExample">保存到提示词中心时附带独立示例图</n-checkbox></div>
    <div class="assistant-actions">
      <span class="muted-3" role="status">{{ statusText }}</span>
      <n-button v-if="busy && job" size="small" @click="cancel">取消任务</n-button>
      <n-button v-if="job && ['failed','canceled'].includes(job.status)" size="small" :disabled="busy || saving" @click="retry">重试原输入</n-button>
      <n-button type="primary" size="small" :loading="busy" :disabled="!selectedModel || busy || saving || (['optimize','translate'].includes(operation) && !inputText.trim()) || (operation === 'reverse' && !selectedImage)" @click="run">{{ actionLabel }}</n-button>
      <n-button size="small" :disabled="!result.trim() || busy" @click="copy">复制</n-button>
      <n-button size="small" :loading="saving" :disabled="!result.trim() || saving || busy" @click="savePrompt">保存到提示词中心</n-button>
      <n-button v-if="result.trim()" size="small" secondary :disabled="busy || saving" @click="apply">{{ operation === 'translate' || operation === 'reverse' ? '带入创作' : '应用提示词' }}</n-button>
    </div>
    <p class="assistant-note muted-3">结果不会自动覆盖当前内容或触发生图。请求期间可以继续编辑；关闭面板后已提交任务继续运行，再次打开可查看。{{ operation === 'reverse' ? '反推是近似描述，不能保证还原原始提示词、模型、种子或 LoRA。' : '' }}</p>
    <ReferencePickerModal v-model:show="pickerShow" :max="1" @select="selectImage" />
  </n-modal>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import { get, post, copyToClipboard, fileToDataUrl } from '@/api';
import type { RefItem } from '@/types';
import type { LlmConnection, LlmDefaults, LlmImageInput, LlmJob, LlmOperation } from '@/llm-types';
import ReferencePickerModal from './ReferencePickerModal.vue';
const props = withDefaults(defineProps<{ show: boolean; operation?: LlmOperation; text?: string; promptId?: string | null; category?: string; image?: LlmImageInput | null }>(), { operation: 'optimize', text: '', promptId: null, category: '', image: null });
const emit = defineEmits<{ 'update:show': [value: boolean]; apply: [value: string, original: string, image?: LlmImageInput]; saved: []; completed: [job: LlmJob] }>();
const router = useRouter(), msg = useMessage();
const inputText = ref(''), result = ref(''), requirements = ref(''), selectedModel = ref<string | null>(null), connections = ref<LlmConnection[]>([]);
const language = ref('zh'), style = ref('保留原意，补充合理的构图与光影'), generationMode = ref('requirements'), generationCategory = ref(''), generationStyle = ref(''), count = ref<number | null>(1), focus = ref('完整图像提示词');
const loading = ref(false), submitting = ref(false), saving = ref(false), error = ref(''), job = ref<LlmJob | null>(null), selectedImage = ref<LlmImageInput | null>(null), submittedImage = ref<LlmImageInput | null>(null);
const imageInput = ref<HTMLInputElement | null>(null), pickerShow = ref(false), includeReference = ref(false), saveExample = ref(true), submittedText = ref('');
let polling = 0, alive = true, sessionKey = '', deliveredJob = '';
interface AssistantSession { text: string; result: string; requirements: string; job: LlmJob | null; image: LlmImageInput | null; submittedImage: LlmImageInput | null; submittedText: string; model: string | null; deliveredJob: string; includeReference: boolean; submitting: boolean; error: string }
const sessions = new Map<string, AssistantSession>();
function snapshotSession(): AssistantSession { return { text: inputText.value, result: result.value, requirements: requirements.value, job: job.value, image: selectedImage.value, submittedImage: submittedImage.value, submittedText: submittedText.value, model: selectedModel.value, deliveredJob, includeReference: includeReference.value, submitting: submitting.value, error: error.value }; }
function restoreSession(state: AssistantSession) { inputText.value = state.text; result.value = state.result; requirements.value = state.requirements; job.value = state.job; selectedImage.value = state.image; submittedImage.value = state.submittedImage; submittedText.value = state.submittedText; selectedModel.value = state.model; deliveredJob = state.deliveredJob; includeReference.value = state.includeReference; submitting.value = state.submitting; error.value = state.error; }
const title = computed(() => ({ optimize: '优化提示词', translate: '英文提示词翻译为中文', generate: 'AI 生成提示词', reverse: '图片反推提示词' }[props.operation]));
const actionLabel = computed(() => ({ optimize: '优化提示词', translate: '翻译为中文', generate: '生成提示词', reverse: '反推提示词' }[props.operation]));
const busy = computed(() => submitting.value || Boolean(job.value && ['queued', 'running'].includes(job.value.status)));
const statusText = computed(() => submitting.value ? '提交中…' : job.value?.status === 'queued' ? '排队中…' : job.value?.status === 'running' ? '正在请求模型…' : job.value?.status === 'succeeded' ? '已完成，可编辑后应用' : job.value?.error || '');
const inputChanged = computed(() => Boolean(job.value && ['optimize','translate'].includes(props.operation) && inputText.value !== submittedText.value));
const languageOptions = [{ label: '中文', value: 'zh' }, { label: '英文', value: 'en' }, { label: '中英双语', value: 'bilingual' }];
const generationOptions = [{ label: '按要求生成', value: 'requirements' }, { label: '随机生成', value: 'random' }];
const focusOptions = ['完整图像提示词', '主体与动作', '画面风格', '构图与光影'].map(value => ({ label: value, value }));
const styleOptions = [{ label: '保留原意', value: '保留原意，补充合理的构图与光影' }, { label: '丰富细节', value: '保留主体与要求，丰富合理的场景、构图和光影细节' }, { label: '精简表达', value: '保留所有关键要求，精简表达，避免重复' }];
const models = computed(() => connections.value.filter(connection => connection.enabled).flatMap(connection => connection.models.filter(model => (props.operation === 'reverse' ? model.vision : model.text) !== 'unsupported').map(model => ({ label: `${connection.name} / ${model.id}${(props.operation === 'reverse' ? model.vision : model.text) === 'unknown' ? '（能力未验证）' : ''}`, value: JSON.stringify({ connectionId: connection.id, modelId: model.id }) }))));
const selected = computed<{ connectionId: string; modelId: string } | null>(() => { try { return selectedModel.value ? JSON.parse(selectedModel.value) : null; } catch { return null; } });
const selectedConnection = computed(() => connections.value.find(connection => connection.id === selected.value?.connectionId));
const selectedModelId = computed(() => selected.value?.modelId || '');
const imagePreview = computed(() => selectedImage.value?.dataUrl || selectedImage.value?.url || (job.value?.input.imageSnapshot ? `/api/llm/jobs/${job.value.id}/image` : ''));
const locationName = (location: string) => ({ local: '本地运行', cloud: '云端运行', unknown: '运行位置未确认' }[location] || '运行位置未确认');
async function load(token: number) {
  loading.value = true;
  try { const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections'); if (!alive || token !== polling) return; connections.value = data.items;
    const preferred = props.operation === 'reverse' ? data.preferences.vision : data.preferences[props.operation] || data.preferences.text;
    if (!models.value.some(model => model.value === selectedModel.value)) { const candidate = preferred ? JSON.stringify(preferred) : null; selectedModel.value = models.value.some(model => model.value === candidate) ? candidate : models.value[0]?.value || null; }
  } catch (failure: any) { if (token === polling) error.value = failure.message; } finally { if (token === polling) loading.value = false; }
}
watch(() => [props.show, props.operation, props.promptId, props.image] as const, ([show]) => {
  const token = ++polling; if (!show) return;
  const nextKey = JSON.stringify([props.operation, props.promptId, props.text, props.image]);
  if (nextKey !== sessionKey) { if (sessionKey) sessions.set(sessionKey, snapshotSession()); sessionKey = nextKey; const cached = sessions.get(nextKey); if (cached) restoreSession(cached); else { inputText.value = props.text; selectedImage.value = props.image ? { ...props.image } : null; submittedImage.value = null; submittedText.value = ''; result.value = ''; requirements.value = ''; job.value = null; selectedModel.value = null; deliveredJob = ''; includeReference.value = false; error.value = ''; submitting.value = false; } generationCategory.value = props.category; }
  load(token); if (job.value) poll(job.value.id, token);
}, { immediate: true });
async function poll(id: string, token: number) {
  while (alive && props.show && token === polling) {
    try { const data = await get<{ item: LlmJob }>(`/api/llm/jobs/${id}`); if (!alive || token !== polling) return; job.value = data.item;
      if (!['queued', 'running'].includes(data.item.status)) { if (data.item.status === 'succeeded' && deliveredJob !== id) { result.value = data.item.result; deliveredJob = id; emit('completed', data.item); } else if (data.item.status !== 'succeeded') error.value = data.item.error; return; }
    } catch (failure: any) { if (token === polling) error.value = `暂时无法获取任务状态：${failure.message}。已提交任务仍在执行，将继续查询。`; }
    await new Promise(resolve => setTimeout(resolve, 800));
  }
}
async function run() {
  if (!selected.value || busy.value || saving.value) return; error.value = ''; result.value = ''; deliveredJob = ''; submittedText.value = inputText.value; submittedImage.value = selectedImage.value ? { ...selectedImage.value } : null; job.value = null; submitting.value = true; const key = sessionKey, pendingSession = snapshotSession(); const token = ++polling;
  try { const data = await post<{ item: LlmJob }>('/api/llm/jobs', { ...selected.value, operation: props.operation, text: submittedText.value, image: submittedImage.value, requirements: requirements.value, language: language.value, focus: focus.value, style: props.operation === 'generate' ? generationStyle.value : style.value, random: generationMode.value === 'random', count: count.value || 1, category: generationCategory.value || props.category, ...(props.operation === 'translate' && props.promptId ? { promptId: props.promptId } : {}) });
    if (!alive) return; if (key !== sessionKey) { sessions.set(key, { ...pendingSession, job: data.item, submittedText: data.item.input.text, submitting: false }); return; } submittedText.value = data.item.input.text; job.value = data.item; submitting.value = false; if (props.show) await poll(data.item.id, token === polling ? token : ++polling);
  } catch (failure: any) { if (key === sessionKey) error.value = failure.message; else sessions.set(key, { ...pendingSession, submitting: false, error: failure.message }); } finally { if (key === sessionKey) submitting.value = false; }
}
async function retry() { if (!job.value || busy.value || saving.value) return; error.value = ''; result.value = ''; deliveredJob = ''; submitting.value = true; const key = sessionKey, pendingSession = snapshotSession(); try { const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${job.value.id}/retry`); if (!alive) return; if (key !== sessionKey) { sessions.set(key, { ...pendingSession, job: data.item, submitting: false }); return; } job.value = data.item; submitting.value = false; if (props.show) await poll(data.item.id, ++polling); } catch (failure: any) { if (key === sessionKey) error.value = failure.message; else sessions.set(key, { ...pendingSession, submitting: false, error: failure.message }); } finally { if (key === sessionKey) submitting.value = false; } }
async function cancel() { if (!job.value) return; const key = sessionKey, id = job.value.id, pendingSession = snapshotSession(); try { const data = await post<{ item: LlmJob }>(`/api/llm/jobs/${id}/cancel`); if (!alive) return; if (key !== sessionKey) { const cached = sessions.get(key) || pendingSession; if (cached.job?.id === id) sessions.set(key, { ...cached, job: data.item }); return; } if (job.value?.id !== id) return; job.value = data.item; polling += 1; } catch (failure: any) { if (key === sessionKey && job.value?.id === id) msg.error(failure.message); } }
async function uploadImage(event: Event) { const input = event.target as HTMLInputElement; const file = input.files?.[0]; if (!file) return; try { if (!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type) || file.size > 20 * 1024 * 1024) return msg.warning('请选择 20 MB 以内的 PNG、JPEG、WebP 或 GIF 图片'); selectedImage.value = { dataUrl: await fileToDataUrl(file), name: file.name }; } catch (failure: any) { msg.error(failure.message); } finally { input.value = ''; } }
function selectImage(refs: RefItem[]) { const ref = refs[0]; if (ref) selectedImage.value = { ...ref }; }
async function copy() { try { await copyToClipboard(result.value); msg.success('已复制提示词'); } catch { msg.error('复制失败，请手动复制'); } }
async function savePrompt() {
  if (saving.value || busy.value || !result.value.trim()) return; saving.value = true;
  const content = result.value, operation = props.operation, resultJob = job.value, category = generationCategory.value || props.category || '创意综合';
  try { const images: string[] = []; if (operation === 'reverse' && saveExample.value && resultJob?.input.imageSnapshot) { const response = await fetch(`/api/llm/jobs/${resultJob.id}/image`); if (!response.ok) throw new Error('读取反推图片快照失败，请重试或取消附带示例图'); const blob = await response.blob(); const data = await fileToDataUrl(new File([blob], 'reverse.png', { type: blob.type || 'image/png' })); images.push((await post<{ url: string }>('/api/prompt-images', { data })).url); }
    await post('/api/prompts', { title: operation === 'translate' ? '中文翻译提示词' : operation === 'reverse' ? '图片反推提示词' : 'AI 创作提示词', content, category, images, note: `LLM ${operation} · ${resultJob?.modelId || ''}` }); msg.success('已保存到提示词中心'); emit('saved');
  } catch (failure: any) { msg.error(failure.message); } finally { saving.value = false; }
}
function apply() { if (busy.value || saving.value || !result.value.trim()) return; emit('apply', result.value, job.value ? submittedText.value : props.text, props.operation === 'reverse' && includeReference.value ? submittedImage.value || selectedImage.value || undefined : undefined); emit('update:show', false); }
function close(value: boolean) { emit('update:show', value); }
function openSettings() { emit('update:show', false); router.push('/settings?section=llm'); }
onUnmounted(() => { alive = false; polling += 1; });
</script>

<style scoped>
.assistant-controls { display:grid; grid-template-columns:2fr 1fr 1fr; gap:16px; margin:16px 0; }.assistant-controls label,.text-field,.image-field,.generation-fields { display:flex; flex-direction:column; gap:8px; font-size:12px; min-width:0; }.assistant-content { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:18px; }.supplementary { margin-top:16px; }.assistant-actions,.image-actions { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }.assistant-actions { margin-top:20px; }.assistant-actions > span { margin-right:auto; font-size:12px; }.assistant-note { font-size:12px; margin:12px 0; line-height:1.7; }.image-disclosure { margin:12px 0; }.assistant-image { display:flex; align-items:center; justify-content:center; min-height:170px; height:230px; background:var(--pc-surface-2); border-radius:8px; overflow:hidden; }.assistant-image img { max-width:100%; max-height:100%; object-fit:contain; }.generation-fields { gap:14px; }
@media(max-width:700px) { .assistant-content,.assistant-controls { grid-template-columns:1fr; }.assistant-image { height:190px; } }
</style>

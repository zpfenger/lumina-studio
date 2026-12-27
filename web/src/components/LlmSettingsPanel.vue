<template>
  <section class="llm-settings">
    <div class="section-head">
      <div><h3>LLM 服务</h3><p class="muted-3">用于提示词优化、翻译、创作和图片反推；文本与视觉模型分别选择。</p></div>
      <n-button size="small" type="primary" secondary @click="edit()">添加服务</n-button>
    </div>
    <n-alert v-if="error" type="error" closable @close="error = ''">{{ error }}</n-alert>
    <n-spin :show="loading">
      <div v-if="!connections.length && !loading" class="empty">尚未配置 LLM 服务。添加远程或本地服务，然后获取模型或手动填写模型 ID。</div>
      <div v-for="connection in connections" :key="connection.id" class="connection-row">
        <div class="connection-info">
          <strong>{{ connection.name }}</strong><n-tag size="tiny" :bordered="false">{{ protocolName(connection.protocol) }}</n-tag>
          <p class="muted-3">{{ connection.baseUrl }} · {{ connection.models.length }} 个模型 · {{ locationName(connection.location) }}</p>
          <p class="muted-3">{{ connection.hasKey ? `密钥 ${connection.keyMasked}` : '未设置密钥' }} · 已验证 {{ connection.models.filter(model => model.verifiedAt).length }} 个模型</p>
        </div>
        <div class="row-actions">
          <n-switch :value="connection.enabled" size="small" :aria-label="`启用${connection.name}`" @update:value="(value: boolean) => toggle(connection, value)" />
          <n-button size="small" text @click="edit(connection)">编辑</n-button>
          <n-popconfirm @positive-click="remove(connection)"><template #trigger><n-button size="small" text type="error">删除</n-button></template>删除此服务会取消其未结束的 LLM 任务并清除默认模型绑定，已保存提示词保留。</n-popconfirm>
        </div>
      </div>
    </n-spin>

    <form v-if="editorVisible" class="editor" @submit.prevent="save">
      <div class="section-head"><h3>{{ editingId ? '编辑服务' : '添加服务' }}</h3><n-button size="small" text @click="editorVisible = false">收起</n-button></div>
      <div class="form-grid">
        <label class="field"><span>服务名称</span><n-input v-model:value="form.name" placeholder="例如：本地视觉模型" /></label>
        <label class="field"><span>接口协议</span><n-select v-model:value="form.protocol" :options="protocolOptions" @update:value="applyPreset" /></label>
        <label class="field span-two"><span>服务地址</span><n-input v-model:value="form.baseUrl" placeholder="http://127.0.0.1:11434 或自定义兼容地址" /><small class="muted-3">地址以 Lumina 后端可访问的位置为准。</small></label>
        <label class="field"><span>API 前缀</span><n-input v-model:value="form.apiPrefix" placeholder="例如 /v1；本地 Ollama 留空" /></label>
        <label class="field"><span>API Key {{ current?.hasKey ? '（留空保留现有密钥）' : '（本地无鉴权服务可留空）' }}</span><n-input v-model:value="form.apiKey" type="password" show-password-on="click" autocomplete="off" /></label>
        <label v-if="current?.hasKey" class="field span-two"><n-checkbox v-model:checked="form.clearKey">清除现有密钥</n-checkbox></label>
      </div>
      <details class="advanced"><summary>高级连接设置</summary><div class="form-grid">
        <label class="field"><span>聊天接口路径</span><n-input v-model:value="form.chatPath" placeholder="留空使用协议默认路径" /></label>
        <label class="field"><span>模型列表路径</span><n-input v-model:value="form.modelsPath" placeholder="留空使用协议默认路径" /></label>
        <label class="field"><span>超时（秒）</span><n-input-number v-model:value="form.timeout" :min="10" :max="1800" /></label>
        <label class="field"><span>服务独立并发</span><n-input-number v-model:value="form.concurrency" :min="1" :max="16" /></label>
        <label class="field"><span>运行位置</span><n-select v-model:value="form.location" :options="locationOptions" /></label>
        <label class="field"><span>使用全局 HTTP 代理</span><n-switch :value="form.useProxy" @update:value="setProxyPolicy" /></label>
        <label class="field span-two"><n-checkbox :checked="form.allowNoKey" @update:checked="setKeyPolicy">此服务允许不配置 API Key</n-checkbox><small class="muted-3">仅用于明确无需鉴权的服务；本机服务默认开启。</small></label>
      </div><p class="muted-3">接口路径以 / 开头时从服务根路径开始，否则相对 API 前缀。本地地址可能转发云端模型；运行位置应按实际模型部署填写。本地服务默认关闭代理，失败不会自动切换云端。</p></details>
      <p class="endpoint-preview muted-3">最终聊天地址：{{ endpointPreview }}</p>
      <div class="form-actions"><n-button size="small" :disabled="saving" @click="editorVisible = false">收起并保留草稿</n-button><n-button size="small" type="primary" attr-type="submit" :loading="saving" :disabled="saving">保存服务</n-button><span class="muted-3" role="status">{{ saving ? '保存中…' : dirty ? '有未保存的更改' : editingId ? '已保存' : '' }}</span></div>
      <section v-if="editingId" class="model-editor">
        <div class="section-head"><h3>模型</h3><n-button size="small" secondary :loading="discovering" :disabled="discovering || dirty || saving" @click="discover">自动获取模型</n-button></div>
        <n-alert v-if="dirty" type="info">请先保存连接更改。模型发现与测试使用已保存的连接。</n-alert>
        <p class="muted-3">模型发现失败仍可手动添加。未验证的视觉能力可用实际图片测试。</p>
        <div class="manual-model">
          <n-input v-model:value="manualModel" placeholder="模型 ID，例如本地已安装的模型名称" />
          <n-select v-model:value="manualVision" :options="visionOptions" style="width: 160px" />
          <n-button size="small" secondary @click="addModel">手动添加</n-button>
        </div>
        <div v-for="model in current?.models || []" :key="model.id" class="model-row">
          <span>{{ model.id }}</span><small class="muted-3">文本：{{ capName(model.text) }} · 视觉：{{ capName(model.vision) }}{{ model.verifiedAt ? ' · 已测试' : '' }}</small>
          <n-button size="tiny" text @click="removeModel(model.id)">移除</n-button>
        </div>
        <div class="test-row">
          <n-select v-model:value="testModel" :options="(current?.models || []).map(model => ({ label: model.id, value: model.id }))" placeholder="选择要测试的模型" filterable />
          <n-button size="small" secondary :loading="testing" :disabled="!testModel || testing || dirty || saving" @click="test(false)">测试文本</n-button>
          <n-button size="small" secondary :disabled="testing" @click="imageInput?.click()">{{ testImageName || '选择测试图片' }}</n-button>
          <n-button size="small" secondary :loading="testing" :disabled="!testModel || !testImage || testing || dirty || saving" @click="test(true)">测试视觉</n-button>
          <input ref="imageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="selectTestImage" />
        </div>
        <p v-if="testStatus" class="test-status" role="status">{{ testStatus }}</p>
      </section>
    </form>

    <section class="defaults">
      <div class="section-head"><div><h3>默认模型</h3><p class="muted-3">服务须已启用；每次使用助手时也可以临时选择其他模型。</p></div></div>
      <div class="form-grid">
        <label class="field"><span>文本助手模型</span><n-select :value="defaultValue('text')" :options="modelOptions('text')" :disabled="defaultsSaving" clearable filterable placeholder="优化、翻译和生成提示词" @update:value="(value: string | null) => saveDefault('text', value)" /></label>
        <label class="field"><span>图片反推模型</span><n-select :value="defaultValue('vision')" :options="modelOptions('vision')" :disabled="defaultsSaving" clearable filterable placeholder="选择支持图片的模型" @update:value="(value: string | null) => saveDefault('vision', value)" /></label>
        <label v-if="!props.hideConcurrency" class="field"><span>LLM 全局最大并发</span><n-input-number v-model:value="globalConcurrency" :min="1" :max="16" /></label>
        <div v-if="!props.hideConcurrency" class="field"><span>LLM 独立队列</span><n-button size="small" secondary @click="saveConcurrency">保存并发</n-button><small class="muted-3">不占用生图并发额度。</small></div>
      </div>
      <details class="advanced"><summary>按用途覆盖文本模型</summary><div class="form-grid"><label v-for="purpose in textPurposes" :key="purpose.value" class="field"><span>{{ purpose.label }}</span><n-select :value="defaultValue(purpose.value)" :options="modelOptions('text')" :disabled="defaultsSaving" clearable filterable placeholder="跟随默认文本助手模型" @update:value="(value: string | null) => saveDefault(purpose.value, value)" /></label></div></details>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useMessage } from 'naive-ui';
import { get, post, patch, put, del, fileToDataUrl } from '@/api';
import type { LlmConnection, LlmDefaults, LlmJob, LlmCapability } from '@/llm-types';
const props = withDefaults(defineProps<{ hideConcurrency?: boolean }>(), { hideConcurrency: false });
const emit = defineEmits<{ 'preferences-changed': [] }>();
const msg = useMessage();
const connections = ref<LlmConnection[]>([]), preferences = ref<LlmDefaults>({ text: null, vision: null, concurrency: 2 });
const loading = ref(false), saving = ref(false), discovering = ref(false), testing = ref(false), error = ref('');
const defaultsSaving = ref(false);
const editorVisible = ref(false), editingId = ref<string | null>(null), testModel = ref<string | null>(null), testStatus = ref('');
const manualModel = ref(''), manualVision = ref<LlmCapability>('unknown'), globalConcurrency = ref<number | null>(2);
const imageInput = ref<HTMLInputElement | null>(null), testImage = ref(''), testImageName = ref('');
let active = true, editorSequence = 0, testSequence = 0, loadSequence = 0;
const defaults = () => ({ name: '', protocol: 'openai-compatible' as LlmConnection['protocol'], baseUrl: 'https://api.openai.com', apiPrefix: '/v1', apiKey: '', clearKey: false, chatPath: '', modelsPath: '', timeout: 120 as number | null, concurrency: 2 as number | null, location: 'unknown' as LlmConnection['location'], useProxy: true, allowNoKey: false });
const form = reactive(defaults()), savedForm = ref(JSON.stringify(defaults()));
const drafts = new Map<string, ReturnType<typeof defaults>>();
const policyDrafts = new Map<string, { proxy: boolean; key: boolean }>();
let explicitProxyPolicy = false, explicitKeyPolicy = false;
const localAddress = (address: string) => { try { return ['localhost','127.0.0.1','[::1]'].includes(new URL(address).hostname); } catch { return false; } };
function setProxyPolicy(value: boolean) { explicitProxyPolicy = true; form.useProxy = value; }
function setKeyPolicy(value: boolean) { explicitKeyPolicy = true; form.allowNoKey = value; }
const dirty = computed(() => JSON.stringify(form) !== savedForm.value);
const endpointPreview = computed(() => { try { const base = form.baseUrl.trim().replace(/\/+$/, ''); const prefix = form.apiPrefix.trim().replace(/^\/+|\/+$/g, ''); const root = prefix && !base.endsWith('/' + prefix) ? base + '/' + prefix : base; if (form.chatPath.startsWith('/')) return new URL(base).origin + form.chatPath; return root + '/' + (form.chatPath || (form.protocol === 'ollama' ? 'api/chat' : 'chat/completions')); } catch { return '请填写有效地址'; } });
const current = computed(() => connections.value.find(connection => connection.id === editingId.value));
const protocolOptions = [{ label: 'OpenAI / 自定义兼容接口', value: 'openai-compatible' }, { label: 'GLM', value: 'glm' }, { label: 'DeepSeek', value: 'deepseek' }, { label: '本地 Ollama 原生接口', value: 'ollama' }];
const locationOptions = [{ label: '运行位置未确认', value: 'unknown' }, { label: '本地运行', value: 'local' }, { label: '云端运行', value: 'cloud' }];
const visionOptions = [{ label: '视觉能力未确认', value: 'unknown' }, { label: '支持图片输入', value: 'supported' }, { label: '仅文本模型', value: 'unsupported' }];
type DefaultPurpose = 'text' | 'vision' | 'translate' | 'optimize' | 'generate';
const textPurposes: { label: string; value: DefaultPurpose }[] = [{ label: '英文翻译', value: 'translate' }, { label: '提示词优化', value: 'optimize' }, { label: '提示词生成', value: 'generate' }];
const capName = (value: LlmCapability) => ({ supported: '支持', unsupported: '不支持', unknown: '未验证' }[value]);
const protocolName = (value: string) => protocolOptions.find(option => option.value === value)?.label || value;
const locationName = (value: string) => locationOptions.find(option => option.value === value)?.label || value;
async function load() {
  const sequence = ++loadSequence; loading.value = true;
  try { const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections'); if (!active || sequence !== loadSequence) return; connections.value = data.items; preferences.value = data.preferences; globalConcurrency.value = data.preferences.concurrency; error.value = ''; }
  catch (failure: any) { if (sequence === loadSequence) error.value = failure.message; }
  finally { if (sequence === loadSequence) loading.value = false; }
}
function edit(connection?: LlmConnection) {
  if (!connection && editorVisible.value && !editingId.value) return;
  editorSequence += 1; testSequence += 1; testing.value = false;
  if (dirty.value) { drafts.set(editingId.value || 'new', { ...form }); policyDrafts.set(editingId.value || 'new', { proxy: explicitProxyPolicy, key: explicitKeyPolicy }); }
  editingId.value = connection?.id || null;
  const baseline = { ...defaults(), ...(connection ? { name: connection.name, protocol: connection.protocol, baseUrl: connection.baseUrl, apiPrefix: connection.apiPrefix, chatPath: connection.chatPath, modelsPath: connection.modelsPath, useProxy: connection.useProxy, allowNoKey: connection.allowNoKey, location: connection.location, timeout: connection.timeout, concurrency: connection.concurrency } : {}) };
  const policies = policyDrafts.get(editingId.value || 'new'); explicitProxyPolicy = policies?.proxy ?? Boolean(connection); explicitKeyPolicy = policies?.key ?? Boolean(connection);
  Object.assign(form, baseline, drafts.get(editingId.value || 'new') || {});
  savedForm.value = JSON.stringify(baseline); testModel.value = connection?.models[0]?.id || null; testStatus.value = ''; editorVisible.value = true;
}
function applyPreset(protocol: LlmConnection['protocol']) {
  const presets = { 'openai-compatible': ['https://api.openai.com', '/v1'], glm: ['https://open.bigmodel.cn', '/api/paas/v4'], deepseek: ['https://api.deepseek.com', ''], ollama: ['http://127.0.0.1:11434', ''] };
  [form.baseUrl, form.apiPrefix] = presets[protocol] as [string, string]; if (!explicitProxyPolicy) form.useProxy = protocol !== 'ollama'; if (!explicitKeyPolicy) form.allowNoKey = protocol === 'ollama'; form.chatPath = ''; form.modelsPath = '';
}
async function save() {
  if (saving.value) return; saving.value = true;
  const sequence = editorSequence, submittedId = editingId.value, snapshot = { ...form }, draftKey = submittedId || 'new';
  try { const result = submittedId ? await patch<{ item: LlmConnection }>(`/api/llm/connections/${submittedId}`, snapshot) : await post<{ item: LlmConnection }>('/api/llm/connections', snapshot); drafts.delete(draftKey); policyDrafts.delete(draftKey); if (sequence === editorSequence) { editingId.value = result.item.id; if (form.apiKey === snapshot.apiKey) form.apiKey = ''; if (form.clearKey === snapshot.clearKey) form.clearKey = false; savedForm.value = JSON.stringify({ ...snapshot, apiKey: '', clearKey: false }); } await load(); msg.success('LLM 服务已保存，可以获取或手动添加模型'); }
  catch (failure: any) { msg.error(failure.message); }
  finally { saving.value = false; }
}
async function toggle(connection: LlmConnection, enabled: boolean) { try { await patch(`/api/llm/connections/${connection.id}`, { enabled }); await load(); } catch (failure: any) { msg.error(failure.message); } }
async function remove(connection: LlmConnection) { try { await del(`/api/llm/connections/${connection.id}`); if (editingId.value === connection.id) editorVisible.value = false; await load(); } catch (failure: any) { msg.error(failure.message); } }
async function discover() { if (!editingId.value) return; discovering.value = true; try { await post(`/api/llm/connections/${editingId.value}/discover`); await load(); testModel.value ||= current.value?.models[0]?.id || null; msg.success('模型列表已更新'); } catch (failure: any) { msg.error(failure.message); } finally { discovering.value = false; } }
async function addModel() { if (!editingId.value || !manualModel.value.trim()) return msg.warning('请填写模型 ID'); try { await post(`/api/llm/connections/${editingId.value}/models`, { id: manualModel.value.trim(), text: 'supported', vision: manualVision.value }); testModel.value = manualModel.value.trim(); manualModel.value = ''; await load(); } catch (failure: any) { msg.error(failure.message); } }
async function removeModel(id: string) { try { await del(`/api/llm/connections/${editingId.value}/models/${encodeURIComponent(id)}`); if (testModel.value === id) testModel.value = null; await load(); } catch (failure: any) { msg.error(failure.message); } }
function modelOptions(purpose: 'text' | 'vision') { return connections.value.filter(connection => connection.enabled).flatMap(connection => connection.models.filter(model => model[purpose] !== 'unsupported').map(model => ({ label: `${connection.name} / ${model.id}${model[purpose] === 'unknown' ? '（能力未验证）' : ''}`, value: JSON.stringify({ connectionId: connection.id, modelId: model.id }) }))); }
function defaultValue(purpose: DefaultPurpose) { const value = preferences.value[purpose]; return value ? JSON.stringify(value) : null; }
async function saveDefault(purpose: DefaultPurpose, value: string | null) { if (defaultsSaving.value) return; defaultsSaving.value = true; try { const result = await put<{ item: LlmDefaults }>('/api/llm/preferences', { [purpose]: value ? JSON.parse(value) : null }); preferences.value = result.item; emit('preferences-changed'); msg.success('默认模型已保存'); } catch (failure: any) { msg.error(failure.message); } finally { defaultsSaving.value = false; } }
async function saveConcurrency() { try { const result = await put<{ item: LlmDefaults }>('/api/llm/preferences', { concurrency: globalConcurrency.value }); preferences.value = result.item; emit('preferences-changed'); msg.success('LLM 并发已保存'); } catch (failure: any) { msg.error(failure.message); } }
async function selectTestImage(event: Event) { const file = (event.target as HTMLInputElement).files?.[0]; if (!file) return; if (file.size > 20 * 1024 * 1024) return msg.warning('测试图片须在 20 MB 以内'); testImage.value = await fileToDataUrl(file); testImageName.value = file.name; }
async function test(vision: boolean) {
  if (!editingId.value || !testModel.value || testing.value || dirty.value) return;
  const sequence = ++testSequence, id = editingId.value, modelId = testModel.value;
  testing.value = true; testStatus.value = '正在提交测试…';
  try { let job = (await post<{ item: LlmJob }>(`/api/llm/connections/${id}/test`, { modelId, ...(vision ? { image: { dataUrl: testImage.value } } : {}) })).item;
    while (active && sequence === testSequence && ['queued', 'running'].includes(job.status)) { testStatus.value = job.status === 'queued' ? '测试排队中…' : '正在请求模型…'; await new Promise(resolve => setTimeout(resolve, 700)); if (active && sequence === testSequence) job = (await get<{ item: LlmJob }>(`/api/llm/jobs/${job.id}`)).item; }
    if (active && sequence === testSequence) { testStatus.value = job.status === 'succeeded' ? `测试通过：${modelId} · ${job.result}` : `测试失败：${modelId} · ${job.error || '测试未完成'}`; await load(); }
  } catch (failure: any) { if (sequence === testSequence) testStatus.value = `测试失败：${failure.message}`; }
  finally { if (sequence === testSequence) testing.value = false; }
}
watch(testModel, () => { testSequence += 1; testing.value = false; testStatus.value = ''; });
watch(() => form.baseUrl, address => { const local = localAddress(address); if (!explicitProxyPolicy) form.useProxy = !local && form.protocol !== 'ollama'; if (!explicitKeyPolicy) form.allowNoKey = local; }, { flush: 'sync' });
onMounted(load); onUnmounted(() => { active = false; loadSequence += 1; testSequence += 1; }); defineExpose({ refresh: load });
</script>

<style scoped>
.llm-settings { display: flex; flex-direction: column; gap: 30px; }
h3 { margin: 0; font-size: 20px; font-weight: 650; } p { margin: 9px 0 0; font-size: 14px; line-height: 1.8; }
.section-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.connection-row { display: flex; justify-content: space-between; align-items: center; gap: 24px; padding: 22px 0; border-bottom: 1px solid var(--pc-border); }
.connection-info { min-width: 0; }.connection-info strong { margin-right: 12px; font-size:16px; }.connection-info p { overflow-wrap: anywhere; }
.row-actions, .form-actions, .test-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.editor { border: 1px solid var(--pc-border); border-radius: 14px; background:var(--pc-surface-2); padding: 28px; display: flex; flex-direction: column; gap: 26px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
.field { display: flex; flex-direction: column; gap: 10px; font-size: 14px; min-width: 0; }.field > span { font-weight: 550; }.field small { font-size:12px; line-height:1.7; }.span-two { grid-column: 1 / -1; }
.advanced summary { cursor: pointer; font-size: 15px; padding:5px 0; }.advanced .form-grid { margin-top: 22px; }
.defaults, .model-editor { padding-top: 28px; border-top: 1px solid var(--pc-border); }.defaults .form-grid { margin-top: 24px; }
.manual-model { display: flex; gap: 12px; margin: 22px 0; }.model-row { display: flex; align-items: center; gap: 16px; padding: 16px 0; font-size: 14px; border-bottom: 1px solid var(--pc-border); }.model-row span { overflow-wrap: anywhere; }.model-row small { margin-left: auto; font-size:12px; }
.test-row { margin-top: 16px; }.test-row :deep(.n-select) { flex: 1; min-width: 160px; }.test-status { white-space: pre-wrap; }
.empty { padding: 28px 24px; border:1px dashed var(--pc-border); border-radius:12px; color: var(--pc-text-3); font-size: 14px; line-height:1.8; }
.llm-settings :deep(.n-input-wrapper) { min-height:42px; align-items:center; }.llm-settings :deep(.n-base-selection-label) { min-height:42px; }.llm-settings :deep(.n-button) { min-height:36px; font-size:14px; }.llm-settings :deep(.n-input-number) { width:100%; }.llm-settings :deep(.n-base-selection) { font-size:14px; }.endpoint-preview { overflow-wrap:anywhere; padding:12px 16px; background:var(--pc-surface); border-radius:8px; }.form-actions { padding-top:4px; }
@media (max-width: 700px) { .form-grid { grid-template-columns: 1fr; }.connection-row { align-items: flex-start; flex-direction: column; }.manual-model { flex-wrap: wrap; }.model-row { flex-wrap: wrap; }.model-row small { margin-left: 0; }.editor { padding: 16px; } }
</style>

<template>
  <section class="generation-channels" aria-label="生图渠道">
    <div class="gc-heading">
      <strong>生图渠道</strong>
      <span v-if="modelValue.length > 1">{{ modelValue.length }} 个渠道 · 预计 {{ totalImages }} 张</span>
      <span v-else-if="totalImages > 1">预计 {{ totalImages }} 张</span>
      <n-button size="tiny" secondary :disabled="disabled || modelValue.length >= 16 || !entryOptions.length" @click="addChannel">添加渠道</n-button>
    </div>
    <div v-for="(channel, index) in modelValue" :key="channel.id" class="gc-row">
      <div class="gc-main">
        <span v-if="modelValue.length > 1" class="gc-number">{{ index + 1 }}</span>
        <n-select
          :value="channelEntry(channel, models) || null"
          :options="entryOptions"
          filterable size="small" placeholder="选择供应商与模型" class="gc-model"
          :disabled="disabled" :consistent-menu-width="false"
          @update:value="(value: string) => changeEntry(channel, value)"
        />
        <label class="gc-count"><span>张数</span><n-input-number :value="channel.params.n ?? 1" :min="1" :max="modelFor(channel)?.caps.maxCount || 4" size="small" :disabled="disabled" @update:value="(value: number | null) => setParam(channel.id, 'n', value ?? 1)" /></label>
        <n-button v-if="modelValue.length > 1" size="tiny" quaternary :disabled="disabled" @click="removeChannel(channel.id)">移除</n-button>
      </div>
      <div v-if="modelFor(channel)" class="gc-parameters">
        <template v-if="isComfy(channel)">
          <label class="gc-field"><span>宽高比</span><n-select :value="channel.params.aspectRatio || null" :options="ratioOptions" size="small" :disabled="disabled" @update:value="(value: string) => setParam(channel.id, 'aspectRatio', value)" /></label>
          <label class="gc-field"><span>百万像素</span><n-input-number :value="channel.params.megapixels ?? null" :min="0.1" :max="16" :step="0.1" size="small" :disabled="disabled" @update:value="(value: number | null) => setParam(channel.id, 'megapixels', value ?? undefined)" /></label>
        </template>
        <label v-else class="gc-field gc-size"><span>尺寸</span><n-select :value="channel.params.size || null" :options="sizeOptions(channel)" :tag="Boolean(modelFor(channel)?.caps.customSize)" filterable size="small" :disabled="disabled" @update:value="(value: string) => setParam(channel.id, 'size', value)" /></label>
        <label v-if="modelFor(channel)?.caps.qualities?.length" class="gc-field"><span>质量</span><n-select :value="channel.params.quality || null" :options="stringOptions(modelFor(channel)?.caps.qualities)" size="small" :disabled="disabled" @update:value="(value: string) => setParam(channel.id, 'quality', value)" /></label>
        <label v-if="modelFor(channel)?.caps.formats?.length" class="gc-field"><span>格式</span><n-select :value="channel.params.format || null" :options="stringOptions(modelFor(channel)?.caps.formats)" size="small" :disabled="disabled" @update:value="(value: string) => setParam(channel.id, 'format', value)" /></label>
        <label v-if="modelFor(channel)?.caps.backgrounds?.length" class="gc-field"><span>背景</span><n-select :value="channel.params.background || null" :options="stringOptions(modelFor(channel)?.caps.backgrounds)" size="small" :disabled="disabled" @update:value="(value: string) => setParam(channel.id, 'background', value)" /></label>
      </div>
      <div v-if="refs.length || negativePrompt" class="gc-reference-info">
        <label v-if="refs.length && !modelFor(channel)?.caps.requireRefs" class="gc-check"><input type="checkbox" :checked="channel.promptOnly" :disabled="disabled" @change="(event: Event) => updateChannel(channel.id, { promptOnly: (event.target as HTMLInputElement).checked })" />此渠道仅使用提示词</label>
        <span v-if="refs.length && !channel.promptOnly">{{ refs.length }} 张参考图 · 最多 {{ modelFor(channel)?.caps.maxRefs || 6 }} 张</span>
        <span v-if="negativePrompt && !modelFor(channel)?.caps.negativePrompt">此渠道不接收负面提示词</span>
      </div>
      <details v-if="isComfy(channel) || modelFor(channel)?.caps.seed || modelFor(channel)?.caps.loras" class="gc-advanced">
        <summary>模型、采样、种子与 LoRA</summary>
        <div class="gc-parameters">
          <label v-if="isComfy(channel)" class="gc-field gc-asset"><span>模型（空为工作流默认）</span><n-select :value="channel.params.unet || null" :options="assetOptions(channel.providerId, 'models', channel.params.unet)" filterable clearable size="small" :disabled="disabled" placeholder="工作流默认模型" :consistent-menu-width="false" @update:value="(value: string | null) => setParam(channel.id, 'unet', value || undefined)" /></label>
          <label v-if="isComfy(channel)" class="gc-field gc-asset"><span>CLIP（空为工作流默认）</span><n-select :value="channel.params.clip || null" :options="assetOptions(channel.providerId, 'clips', channel.params.clip)" filterable clearable size="small" :disabled="disabled" placeholder="工作流默认 CLIP" :consistent-menu-width="false" @update:value="(value: string | null) => setParam(channel.id, 'clip', value || undefined)" /></label>
          <label v-if="modelFor(channel)?.caps.seed" class="gc-field"><span>种子（空为随机）</span><n-input-number :value="channel.params.seed ?? null" :min="0" :precision="0" size="small" :disabled="disabled" @update:value="(value: number | null) => setParam(channel.id, 'seed', value ?? undefined)" /></label>
        </div>
        <template v-if="isComfy(channel)">
          <div class="gc-sampling-heading">
            <span>采样参数（留空使用工作流默认）</span>
            <n-button size="tiny" text :disabled="disabled || !hasSamplingOverrides(channel)" @click="resetSampling(channel)">恢复默认</n-button>
          </div>
          <div class="gc-parameters">
            <label class="gc-field"><span>步数</span><n-input-number :value="channel.params.steps ?? null" :min="1" :max="100" :precision="0" size="small" :disabled="disabled" :placeholder="samplingPlaceholder(channel, 'steps')" @update:value="(value: number | null) => setParam(channel.id, 'steps', value ?? undefined)" /></label>
            <label class="gc-field"><span>CFG</span><n-input-number :value="channel.params.cfg ?? null" :min="0" :max="30" :step="0.1" size="small" :disabled="disabled" :placeholder="samplingPlaceholder(channel, 'cfg')" @update:value="(value: number | null) => setParam(channel.id, 'cfg', value ?? undefined)" /></label>
            <label class="gc-field"><span>采样器</span><n-select :value="channel.params.sampler || null" :options="comfySelectOptions(channel, 'samplers', channel.params.sampler)" filterable tag clearable size="small" :disabled="disabled" :placeholder="samplingPlaceholder(channel, 'sampler')" :consistent-menu-width="false" @update:value="(value: string | null) => setParam(channel.id, 'sampler', value || undefined)" /></label>
            <label class="gc-field"><span>调度器</span><n-select :value="channel.params.scheduler || null" :options="comfySelectOptions(channel, 'schedulers', channel.params.scheduler)" filterable tag clearable size="small" :disabled="disabled" :placeholder="samplingPlaceholder(channel, 'scheduler')" :consistent-menu-width="false" @update:value="(value: string | null) => setParam(channel.id, 'scheduler', value || undefined)" /></label>
            <label class="gc-field"><span>降噪</span><n-input-number :value="channel.params.denoise ?? null" :min="0.01" :max="1" :step="0.05" :precision="2" size="small" :disabled="disabled" :placeholder="samplingPlaceholder(channel, 'denoise')" @update:value="(value: number | null) => setParam(channel.id, 'denoise', value ?? undefined)" /></label>
          </div>
        </template>
        <template v-if="modelFor(channel)?.caps.loras">
          <div v-for="(lora, loraIndex) in channel.params.loras || []" :key="loraIndex" class="gc-lora">
            <n-select :value="lora.name || null" :options="loraOptions(channel)" tag filterable size="small" placeholder="选择或输入 LoRA 文件" :disabled="disabled" @update:value="(value: string) => updateLora(channel, loraIndex, { name: value })" />
            <n-input-number :value="lora.strength" :step="0.1" size="small" :disabled="disabled" @update:value="(value: number | null) => updateLora(channel, loraIndex, { strength: value ?? 1 })" />
            <n-button size="tiny" quaternary :disabled="disabled" @click="removeLora(channel, loraIndex)">移除</n-button>
          </div>
          <n-button size="tiny" secondary :disabled="disabled || (channel.params.loras?.length || 0) >= 3" @click="addLora(channel)">添加 LoRA</n-button>
          <span v-if="loraErrors[channel.providerId]" class="gc-help">{{ loraErrors[channel.providerId] }}，可输入文件名。</span>
        </template>
      </details>
      <p v-for="error in errorsFor(channel)" :key="error" class="gc-error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import { get } from '@/api';
import type { Model, Provider, RefItem, GenParams } from '@/types';
import { channelEntry, channelEntryOptions, channelFromEntry, plannedChannelImages, validateGenerationChannel, type GenerationChannel } from '@/generation-channels';
import { COMFY_SAMPLING_FIELDS, type ComfySamplingDefaults } from '@/comfy-sampling';

const props = withDefaults(defineProps<{ modelValue: GenerationChannel[]; models: Model[]; providers: Provider[]; refs?: RefItem[]; negativePrompt?: string; disabled?: boolean }>(), { refs: () => [], negativePrompt: '', disabled: false });
const emit = defineEmits<{ 'update:modelValue': [channels: GenerationChannel[]]; validity: [valid: boolean] }>();
const entryOptions = computed(() => channelEntryOptions(props.models, props.providers));
const totalImages = computed(() => plannedChannelImages(props.modelValue));
const ratioOptions = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'].map(value => ({ label: value, value }));
const loraFiles = reactive<Record<string, string[]>>({});
const comfyModels = reactive<Record<string, string[]>>({});
const comfyClips = reactive<Record<string, string[]>>({});
const comfySamplers = reactive<Record<string, string[]>>({});
const comfySchedulers = reactive<Record<string, string[]>>({});
const comfySamplingDefaults = reactive<Record<string, Record<string, ComfySamplingDefaults>>>({});
const loraErrors = reactive<Record<string, string>>({});
const loraLoading = new Set<string>();
function assetOptions(providerId: string, kind: 'models' | 'clips', current?: unknown) {
  const list = (kind === 'models' ? comfyModels[providerId] : comfyClips[providerId]) || [];
  const selected = typeof current === 'string' && current ? [current] : [];
  return stringOptions([...new Set([...list, ...selected])]);
}
function modelFor(channel: GenerationChannel) { return props.models.find(model => model.id === channel.modelId); }
function isComfy(channel: GenerationChannel) { return props.providers.find(provider => provider.id === channel.providerId)?.options.type === 'comfyui'; }
function errorsFor(channel: GenerationChannel) { return validateGenerationChannel(channel, props.models, props.providers, props.refs); }
function stringOptions(values?: string[]) { return (values || []).map(value => ({ label: value, value })); }
function sizeOptions(channel: GenerationChannel) { return (modelFor(channel)?.caps.sizes || []).map(size => ({ label: size.label && size.label !== size.value ? `${size.label} (${size.value})` : size.value, value: size.value })); }
function updateChannel(id: string, patch: Partial<GenerationChannel>) { emit('update:modelValue', props.modelValue.map(channel => channel.id === id ? { ...channel, ...patch } : channel)); }
function setParam(id: string, key: keyof GenParams, value: unknown) {
  const channel = props.modelValue.find(item => item.id === id); if (!channel) return;
  const params = { ...channel.params }; if (value === undefined) delete params[key]; else params[key] = value;
  updateChannel(id, { params });
}
function changeEntry(channel: GenerationChannel, entry: string) {
  const next = channelFromEntry(entry, props.models, props.providers, channel.params, channel.id);
  next.promptOnly = channel.promptOnly && !modelFor(next)?.caps.requireRefs;
  updateChannel(channel.id, next);
}
function addChannel() {
  const choices = entryOptions.value.flatMap(group => group.children).filter(entry => !entry.disabled);
  const occupied = new Set(props.modelValue.map(channel => channelEntry(channel, props.models)));
  const selected = choices.find(entry => !occupied.has(entry.value)) || choices[0]; if (!selected) return;
  emit('update:modelValue', [...props.modelValue, channelFromEntry(selected.value, props.models, props.providers, props.modelValue[0]?.params)]);
}
function removeChannel(id: string) { if (props.modelValue.length > 1) emit('update:modelValue', props.modelValue.filter(channel => channel.id !== id)); }
function loraOptions(channel: GenerationChannel) { return stringOptions([...new Set([...(loraFiles[channel.providerId] || []), ...(channel.params.loras || []).map(lora => lora.name).filter(Boolean)])]); }
function upstreamFor(channel: GenerationChannel) {
  const model = modelFor(channel);
  const endpoint = model?.endpoints.find(item => item.id === channel.endpointId) || model?.endpoints.find(item => item.enabled && item.providerId === channel.providerId);
  return endpoint?.upstreamModel || '';
}
function samplingDefaultFor(channel: GenerationChannel) {
  return comfySamplingDefaults[channel.providerId]?.[upstreamFor(channel)];
}
function samplingPlaceholder(channel: GenerationChannel, field: keyof ComfySamplingDefaults) {
  const defaults = samplingDefaultFor(channel);
  return defaults ? `默认 ${defaults[field]}` : '默认';
}
function comfySelectOptions(channel: GenerationChannel, kind: 'samplers' | 'schedulers', current?: string) {
  const defaults = samplingDefaultFor(channel);
  const values = (kind === 'samplers' ? comfySamplers[channel.providerId] : comfySchedulers[channel.providerId]) || [];
  const field = kind === 'samplers' ? 'sampler' : 'scheduler';
  return stringOptions([...new Set([...(defaults ? [defaults[field]] : []), ...values, ...(current ? [current] : [])])]);
}
function hasSamplingOverrides(channel: GenerationChannel) {
  return COMFY_SAMPLING_FIELDS.some(field => channel.params[field] !== undefined && channel.params[field] !== null && channel.params[field] !== '');
}
function resetSampling(channel: GenerationChannel) {
  const params = { ...channel.params };
  for (const field of COMFY_SAMPLING_FIELDS) delete params[field];
  updateChannel(channel.id, { params });
}
function updateLora(channel: GenerationChannel, index: number, patch: Partial<{ name: string; strength: number }>) { setParam(channel.id, 'loras', (channel.params.loras || []).map((lora, i) => i === index ? { ...lora, ...patch } : lora)); }
function addLora(channel: GenerationChannel) { setParam(channel.id, 'loras', [...(channel.params.loras || []), { name: '', strength: 1 }]); }
function removeLora(channel: GenerationChannel, index: number) { setParam(channel.id, 'loras', (channel.params.loras || []).filter((_lora, i) => i !== index)); }
watch(() => props.modelValue.map(channel => ({ providerId: channel.providerId, isComfy: isComfy(channel) })), channels => {
  for (const channel of channels) {
    if (!channel.isComfy || loraFiles[channel.providerId] || loraLoading.has(channel.providerId)) continue;
    loraLoading.add(channel.providerId);
    get<{ loras: string[]; models?: string[]; clips?: string[]; samplers?: string[]; schedulers?: string[]; samplingDefaults?: Record<string, ComfySamplingDefaults>; error?: string }>(`/api/providers/${encodeURIComponent(channel.providerId)}/comfyui-resources`)
      .then(result => {
        loraFiles[channel.providerId] = result.loras || [];
        comfyModels[channel.providerId] = result.models || [];
        comfyClips[channel.providerId] = result.clips || [];
        comfySamplers[channel.providerId] = result.samplers || [];
        comfySchedulers[channel.providerId] = result.schedulers || [];
        comfySamplingDefaults[channel.providerId] = result.samplingDefaults || {};
        loraErrors[channel.providerId] = result.error || '';
      })
      .catch(error => { loraErrors[channel.providerId] = error.message || '模型与 LoRA 列表未能加载'; loraFiles[channel.providerId] = []; comfyModels[channel.providerId] = []; comfyClips[channel.providerId] = []; comfySamplers[channel.providerId] = []; comfySchedulers[channel.providerId] = []; comfySamplingDefaults[channel.providerId] = {}; })
      .finally(() => loraLoading.delete(channel.providerId));
  }
}, { immediate: true, deep: true });
watch(() => props.modelValue.every(channel => errorsFor(channel).length === 0), valid => emit('validity', valid), { immediate: true });
</script>

<style scoped>
.generation-channels { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.gc-heading { display: flex; align-items: center; gap: 10px; font-size: 12px; }
.gc-heading strong { color: var(--pc-text); font-size: 13px; }
.gc-heading span { color: var(--pc-text-3); flex: 1; }
.gc-row { padding: 12px; border: 1px solid var(--pc-border); background: var(--pc-surface); border-radius: 10px; }
.gc-main { display: flex; align-items: center; gap: 8px; }
.gc-number { color: var(--pc-text-3); font-size: 11px; min-width: 12px; }
.gc-model { flex: 1; min-width: 120px; }
.gc-count { display: flex; gap: 6px; align-items: center; font-size: 11px; color: var(--pc-text-3); }
.gc-count :deep(.n-input-number) { width: 80px; }
.gc-parameters { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.gc-field { width: 136px; display: flex; flex-direction: column; gap: 5px; font-size: 11px; color: var(--pc-text-3); }
.gc-size { width: 180px; }
.gc-asset { width: 220px; }
.gc-reference-info { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 12px; font-size: 11px; color: var(--pc-text-3); }
.gc-check { display: flex; align-items: center; gap: 5px; }
.gc-check input { accent-color: var(--pc-primary); }
.gc-advanced { font-size: 12px; margin-top: 12px; color: var(--pc-text-3); }
.gc-advanced summary { cursor: pointer; }
.gc-sampling-heading { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.gc-lora { display: grid; grid-template-columns: minmax(0, 1fr) 94px auto; gap: 8px; margin: 10px 0; }
.gc-error { color: var(--pc-danger, #d64e5a); font-size: 11px; margin: 8px 0 0; }
.gc-help { font-size: 11px; color: var(--pc-text-3); line-height: 1.6; margin: 0; }
@media (max-width: 600px) { .gc-main { flex-wrap: wrap; } .gc-model { flex-basis: calc(100% - 24px); } .gc-count { margin-left: 20px; } .gc-field { flex: 1 1 120px; } }
</style>

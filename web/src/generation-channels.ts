import type { GenParams, Model, Provider, RefItem, TaskItem } from './types.ts';
import { COMFY_SAMPLING_FIELDS, comfySamplingErrors, restoreComfySampling } from './comfy-sampling.ts';

export interface GenerationChannel {
  id: string;
  modelId: string;
  providerId: string;
  endpointId?: string;
  params: GenParams;
  promptOnly: boolean;
}
export interface BatchChannelSnapshot {
  channelId: string;
  modelId: string;
  providerId: string;
  endpointId: string;
  upstreamModel: string;
  modelName: string;
  providerName: string;
  prompt: string;
  negativePrompt: string;
  params: GenParams;
  refs: RefItem[];
  promptOnly: boolean;
  source: string;
  meta: Record<string, unknown>;
}
export interface GenerationBatchItem {
  id: string;
  channelId: string;
  position: number;
  taskId: string;
  attempt: number;
  input: BatchChannelSnapshot;
  task: TaskItem | null;
  history: { taskId: string; attempt: number; task: TaskItem | null }[];
}
export interface GenerationBatch {
  id: string;
  submissionKey: string;
  createdAt: string;
  status: string;
  counts: Record<string, number>;
  total: number;
  finished: number;
  plannedImages: number;
  input: {
    prompt: string;
    negativePrompt?: string;
    refs?: RefItem[];
    source?: string;
    projectId?: string | null;
    meta?: Record<string, unknown>;
    channels: GenerationChannel[];
  };
  items: GenerationBatchItem[];
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function randomId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
}
export const newChannelId = () => `ch_${randomId().replaceAll('-', '')}`;
export const newSubmissionKey = () => `submit_${randomId()}`;
export function channelEntry(channel: GenerationChannel, models: Model[]) {
  const model = models.find(item => item.id === channel.modelId);
  const endpoint = model?.endpoints.filter(item => item.enabled && item.providerId === channel.providerId && (!channel.endpointId || item.id === channel.endpointId)).sort((a, b) => a.priority - b.priority)[0];
  return endpoint ? `${channel.modelId}::${channel.providerId}::${endpoint.id}` : '';
}
export function channelEntryOptions(models: Model[], providers: Provider[]) {
  return providers.filter(provider => provider.enabled).map(provider => {
    const children = models.filter(model => model.enabled).flatMap(model => {
      const endpoints = model.endpoints.filter(endpoint => endpoint.enabled && endpoint.providerId === provider.id);
      return endpoints.map(endpoint => ({ label: `${model.name}${endpoints.length > 1 ? ` · ${endpoint.upstreamModel || '默认入口'} (#${endpoint.priority})` : ''}`, value: `${model.id}::${provider.id}::${endpoint.id}`, disabled: !provider.hasKey && provider.options.type !== 'comfyui' }));
    });
    return { type: 'group' as const, label: `${provider.name}${provider.hasKey || provider.options.type === 'comfyui' ? '' : '（未配密钥）'}`, key: provider.id, children };
  }).filter(group => group.children.length);
}
export function channelDefaults(model: Model, provider: Provider, original: GenParams = {}, endpointId?: string): GenParams {
  const params: GenParams = { n: original.n ?? 1 };
  const caps = model.caps;
  if (provider.options.type === 'comfyui') {
    const endpoint = model.endpoints.find(item => item.id === endpointId);
    const qwen = endpoint?.upstreamModel === 'qwen-image-2.1-edit' || model.id === 'm_comfyui_qwen_image_2_1_edit';
    const defaults = caps.comfyResolution || { defaultAspectRatio: qwen ? '16:9' : '9:16', defaultMegapixels: qwen ? 4 : 2 };
    params.aspectRatio = original.aspectRatio || defaults.defaultAspectRatio;
    params.megapixels = original.megapixels ?? defaults.defaultMegapixels;
  } else {
    const size = caps.sizes.find(item => item.value === original.size);
    params.size = size?.value || (caps.customSize && original.size && /^\d+[xX×*]\d+$/.test(original.size) ? original.size : caps.sizes[0]?.value);
  }
  for (const [field, values] of [['quality', caps.qualities], ['format', caps.formats], ['background', caps.backgrounds]] as const) {
    if (values?.length) params[field] = values.includes(original[field] || '') ? original[field] : values[0];
  }
  if (caps.seed && original.seed !== undefined) params.seed = original.seed;
  if (caps.loras && original.loras) params.loras = copy(original.loras);
  if (provider.options.type === 'comfyui') {
    if (typeof original.unet === 'string' && original.unet) params.unet = original.unet;
    if (typeof original.clip === 'string' && original.clip) params.clip = original.clip;
    const sampling = restoreComfySampling(original as Record<string, unknown>);
    for (const field of COMFY_SAMPLING_FIELDS) {
      if (sampling[field] !== null) (params as Record<string, unknown>)[field] = sampling[field];
    }
  }
  return params;
}
export function channelFromEntry(entry: string, models: Model[], providers: Provider[], params: GenParams = {}, existingId = newChannelId()): GenerationChannel {
  const [modelId, providerId, selectedEndpoint] = entry.split('::');
  const model = models.find(item => item.id === modelId);
  const provider = providers.find(item => item.id === providerId);
  const endpoint = model?.endpoints.filter(item => item.enabled && item.providerId === providerId && (!selectedEndpoint || item.id === selectedEndpoint)).sort((a, b) => a.priority - b.priority)[0];
  return { id: existingId, modelId: modelId || '', providerId: providerId || '', endpointId: endpoint?.id, params: model && provider ? channelDefaults(model, provider, params, endpoint?.id) : copy(params), promptOnly: false };
}
export function validateGenerationChannel(channel: GenerationChannel, models: Model[], providers: Provider[], refs: RefItem[] = []) {
  const errors: string[] = [];
  const model = models.find(item => item.id === channel.modelId);
  const provider = providers.find(item => item.id === channel.providerId);
  if (!model?.enabled) return ['请选择已启用的模型'];
  if (!provider?.enabled || (!provider.hasKey && provider.options.type !== 'comfyui')) return ['供应商不可用，请检查配置'];
  if (!channelEntry(channel, models)) errors.push('模型入口不可用，请重新选择');
  const selectedRefs = channel.promptOnly ? [] : refs;
  if (selectedRefs.length && !model.caps.edit) errors.push('此模型不支持参考图，可明确选择仅使用提示词');
  if (model.caps.requireRefs && !selectedRefs.length) errors.push('此模型至少需要一张参考图');
  if (selectedRefs.length > (model.caps.maxRefs || 6)) errors.push(`此模型最多支持 ${model.caps.maxRefs || 6} 张参考图`);
  const params = channel.params;
  const n = params.n ?? 1;
  if (!Number.isInteger(n) || n < 1 || n > (model.caps.maxCount || 4)) errors.push(`张数须在 1 至 ${model.caps.maxCount || 4} 之间`);
  if (provider.options.type === 'comfyui') {
    if (!params.aspectRatio || !['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'].includes(params.aspectRatio)) errors.push('请选择受支持的宽高比');
    if (typeof params.megapixels !== 'number' || !Number.isFinite(params.megapixels) || params.megapixels < 0.1 || params.megapixels > 16) errors.push('百万像素须为 0.1 至 16 MP');
  } else {
    if (params.size && !model.caps.sizes.some(size => size.value === params.size) && !(model.caps.customSize && /^\d+[xX×*]\d+$/.test(params.size))) errors.push('该模型不支持所选尺寸');
    if (COMFY_SAMPLING_FIELDS.some(field => params[field] !== undefined)) errors.push('该模型不支持 ComfyUI 采样参数');
  }
  for (const [field, values] of [['quality', model.caps.qualities], ['format', model.caps.formats], ['background', model.caps.backgrounds]] as const) {
    if (params[field] && !values?.includes(params[field]!)) errors.push(`请检查${{ quality: '质量', format: '格式', background: '背景' }[field]}设置`);
  }
  if (params.seed !== undefined && (!model.caps.seed || !Number.isSafeInteger(params.seed) || params.seed < 0)) errors.push('种子须为当前模型支持的非负整数');
  if (params.loras && (!model.caps.loras || params.loras.length > 3 || params.loras.some(item => !item.name || !Number.isFinite(item.strength)))) errors.push('请检查 LoRA 文件及强度');
  if (provider.options.type === 'comfyui') {
    if (params.unet !== undefined && (typeof params.unet !== 'string' || !params.unet.trim())) errors.push('请检查模型选择');
    if (params.clip !== undefined && (typeof params.clip !== 'string' || !params.clip.trim())) errors.push('请检查 CLIP 选择');
    errors.push(...comfySamplingErrors(params));
  }
  return errors;
}
export function plannedChannelImages(channels: GenerationChannel[]) {
  return channels.reduce((sum, channel) => sum + (Number.isInteger(channel.params.n ?? 1) && (channel.params.n ?? 1) > 0 ? channel.params.n ?? 1 : 0), 0);
}
export function batchTaskIds(batch: GenerationBatch) {
  return batch.items.flatMap(item => [item.taskId, ...item.history.map(history => history.taskId)]);
}
export function syncBatchTasks(batch: GenerationBatch, tasks: TaskItem[]): GenerationBatch {
  const byId = new Map(tasks.map(task => [task.id, task]));
  return { ...batch, items: batch.items.map(item => {
    const incoming = byId.get(item.taskId); const previous = item.task;
    if (!incoming) return item;
    if (previous && incoming.createdAt && previous.createdAt && incoming.createdAt < previous.createdAt) return item;
    if (previous?.status === 'succeeded' && incoming.status !== 'succeeded' && incoming.createdAt === previous.createdAt) return item;
    return { ...item, task: incoming };
  }) };
}
/** Geometry is reserved at submit time; arrivals do not determine placement. */
export function canvasBatchSlot(origin: { x: number; y: number }, channelPosition: number, imagePosition: number) {
  return { x: Math.round(origin.x + channelPosition * 290), y: Math.round(origin.y + imagePosition * 440) };
}

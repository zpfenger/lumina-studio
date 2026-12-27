import { get, post } from '@/api';
import type { LlmConnection, LlmDefaults, LlmJob, LlmOperation } from '@/llm-types';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 选择指定用途的默认模型，未配置用途时回退到默认文本模型。 */
export async function llmBindingFor(operation: LlmOperation) {
  const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections');
  const wantsVision = operation === 'reverse';
  const models = data.items
    .filter(connection => connection.enabled)
    .flatMap(connection => connection.models
      .filter(model => (wantsVision ? model.vision : model.text) !== 'unsupported')
      .map(model => ({ connectionId: connection.id, modelId: model.id })));
  const preferred = wantsVision
    ? data.preferences.vision
    : data.preferences[operation] || data.preferences.text;
  const selected = models.find(model => preferred && model.connectionId === preferred.connectionId && model.modelId === preferred.modelId) || models[0] || null;
  if (!selected) throw new Error(wantsVision ? '尚未配置可用视觉模型，请到设置 → LLM 服务添加' : '尚未配置可用文本模型，请到设置 → LLM 服务添加');
  return selected;
}

/** 直接创建并等待一个 LLM 任务完成，失败时抛出可读错误。 */
export async function runLlmJob(operation: LlmOperation, input: Record<string, unknown>) {
  const binding = await llmBindingFor(operation);
  const created = await post<{ item: LlmJob }>('/api/llm/jobs', { ...binding, operation, ...input });
  let job = created.item;
  while (['queued', 'running'].includes(job.status)) {
    await wait(700);
    job = (await get<{ item: LlmJob }>(`/api/llm/jobs/${job.id}`)).item;
  }
  if (job.status !== 'succeeded') throw new Error(job.error || (job.status === 'canceled' ? '任务已取消' : '模型请求失败'));
  return job;
}

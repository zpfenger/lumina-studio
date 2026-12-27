import { get, post } from '@/api';
import type { LlmConnection, LlmDefaults, LlmJob, LlmOperation } from '@/llm-types';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export interface LlmJobObserver {
  onUpdate?: (job: LlmJob) => void;
  onQueryError?: (message: string) => void;
  isActive?: () => boolean;
}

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
  const selected = preferred ? models.find(model => model.connectionId === preferred.connectionId && model.modelId === preferred.modelId) || null : models[0] || null;
  if (preferred && !selected) throw new Error('默认模型已停用、移除或不支持此输入，请到设置 → LLM 服务重新选择');
  if (!selected) throw new Error(wantsVision ? '尚未配置可用视觉模型，请到设置 → LLM 服务添加' : '尚未配置可用文本模型，请到设置 → LLM 服务添加');
  return selected;
}

/** 直接创建并等待一个 LLM 任务完成，失败时抛出可读错误。 */
export async function runLlmJob(operation: LlmOperation, input: Record<string, unknown>, observer: LlmJobObserver = {}) {
  const binding = await llmBindingFor(operation);
  const created = await post<{ item: LlmJob }>('/api/llm/jobs', { ...binding, operation, ...input });
  return waitForLlmJob(created.item, observer);
}

/** 跟踪已提交任务；状态查询暂时失败时可继续查询，避免重新创建收费请求。 */
export async function waitForLlmJob(initial: LlmJob, observer: LlmJobObserver = {}) {
  let job = initial;
  observer.onUpdate?.(job);
  while (['queued', 'running'].includes(job.status)) {
    await wait(700);
    if (observer.isActive && !observer.isActive()) throw new Error('已停止查询；已提交任务仍在服务器执行');
    try { job = (await get<{ item: LlmJob }>(`/api/llm/jobs/${job.id}`)).item; observer.onUpdate?.(job); }
    catch (failure: any) { if (!observer.onQueryError) throw failure; observer.onQueryError(failure.message || '暂时无法获取任务状态'); }
  }
  if (job.status !== 'succeeded') throw new Error(job.error || (job.status === 'canceled' ? '任务已取消' : '模型请求失败'));
  return job;
}

import type { GenParams, Model, Provider, RefItem, TaskItem } from './types.ts';
import type { GenerationBatch, GenerationChannel } from './generation-channels.ts';

export interface CreationBatchRequest {
  submissionKey: string;
  prompt: string;
  negativePrompt: string;
  refs: RefItem[];
  projectId: string | null;
  channels: GenerationChannel[];
  source: 'create';
}
export interface PendingCreationSubmission {
  submissionKey: string;
  fingerprint: string;
  body: CreationBatchRequest;
  createdAt: string;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export function resolveCreationEntry(entries: string[], modelId: string, providerId?: string | null, endpointId?: string | null) {
  const exact = endpointId && providerId ? `${modelId}::${providerId}::${endpointId}` : '';
  if (exact && entries.includes(exact)) return exact;
  const provider = providerId ? entries.find(entry => entry === `${modelId}::${providerId}` || entry.startsWith(`${modelId}::${providerId}::`)) : undefined;
  return provider || entries.find(entry => entry.startsWith(`${modelId}::`)) || '';
}
export function validateCreationRetryEntry(entry: string, models: Model[], providers: Provider[]) {
  const [modelId, providerId, endpointId] = entry.split('::');
  const model = models.find(item => item.id === modelId);
  const provider = providers.find(item => item.id === providerId);
  const endpoint = model?.endpoints.find(item => item.id === endpointId && item.providerId === providerId && item.enabled);
  if (!model?.enabled || !provider?.enabled || !endpointId || !endpoint || (!provider.hasKey && provider.options.type !== 'comfyui')) throw new Error('所选重试入口不可用，请明确选择另一个已启用的渠道');
  return entry;
}
/** Poll responses can arrive after a retry or cancellation action; retain newer channel attempts and terminal results. */
export function mergeCreationBatchRecords(current: GenerationBatch[], incoming: GenerationBatch[], removedIds: ReadonlySet<string> = new Set()) {
  const records = new Map(current.filter(batch => !removedIds.has(batch.id)).map(batch => [batch.id, batch]));
  for (const batch of incoming) {
    if (removedIds.has(batch.id)) continue;
    const previous = records.get(batch.id);
    if (!previous) { records.set(batch.id, batch); continue; }
    const byChannel = new Map(previous.items.map(item => [item.channelId, item]));
    const items = batch.items.map(item => {
      const old = byChannel.get(item.channelId); if (!old) return item;
      if (old.attempt > item.attempt) return old;
      if (old.attempt === item.attempt && old.taskId === item.taskId && old.task) {
        if (old.task.status === 'succeeded' && item.task?.status !== 'succeeded') return old;
        if (['failed', 'canceled'].includes(old.task.status) && item.task && ['queued', 'running', 'paused'].includes(item.task.status)) return old;
      }
      return item;
    });
    for (const item of previous.items) if (!items.some(next => next.channelId === item.channelId)) items.push(item);
    records.set(batch.id, { ...batch, items, plannedImages: items.reduce((sum, item) => sum + (item.input.params.n || 1), 0) });
  }
  return [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  return value;
}

/** Resolve the precise entry while keeping every live primary control value for validation. */
export function primaryCreationChannel(entry: string, params: GenParams, promptOnly: boolean, models: Model[], providers: Provider[], id = 'primary'): GenerationChannel {
  const [modelId = '', providerId = '', selectedEndpoint] = entry.split('::');
  const model = models.find(item => item.id === modelId);
  const provider = providers.find(item => item.id === providerId);
  const endpoint = model?.endpoints.filter(item => item.enabled && item.providerId === provider?.id && (!selectedEndpoint || item.id === selectedEndpoint)).sort((a, b) => a.priority - b.priority)[0];
  return { id, modelId, providerId, endpointId: endpoint?.id, params: clone(params), promptOnly };
}
export function creationReferenceCapabilities(channels: GenerationChannel[], models: Model[]) {
  const selectedModels = channels.map(channel => models.find(model => model.id === channel.modelId)).filter((model): model is Model => Boolean(model));
  const editors = selectedModels.filter(model => model.caps.edit);
  return { canUseRefs: editors.length > 0, maxRefs: Math.max(1, ...editors.map(model => model.caps.maxRefs || 6)),
    canUseNegative: selectedModels.some(model => model.caps.negativePrompt), requiresRefs: selectedModels.some(model => model.caps.requireRefs) };
}
/** The default Generate button recovers an uncertain identical request; Repeat always uses a new key. */
export function prepareCreationSubmission(request: Omit<CreationBatchRequest, 'submissionKey'>, pending: PendingCreationSubmission[], fresh: boolean, createKey: () => string): PendingCreationSubmission {
  const snapshot = clone(request);
  const fingerprint = JSON.stringify(canonical(snapshot));
  if (!fresh) { const previous = pending.find(item => item.fingerprint === fingerprint); if (previous) return clone(previous); }
  const submissionKey = createKey();
  return { submissionKey, fingerprint, body: { ...snapshot, submissionKey }, createdAt: new Date().toISOString() };
}
export function resolveCreationSubmission(pending: PendingCreationSubmission[], batch: GenerationBatch) { return pending.filter(item => item.submissionKey !== batch.submissionKey); }
export function ungroupedCreationTasks(tasks: TaskItem[], batches: GenerationBatch[], removedIds: ReadonlySet<string> = new Set()) {
  const grouped = new Set(batches.flatMap(batch => batch.items.flatMap(item => [item.taskId, ...item.history.map(history => history.taskId)])));
  return tasks.filter(task => !grouped.has(task.id) && !removedIds.has(task.id));
}
export function creationBatchImages(batches: GenerationBatch[], tasks: TaskItem[]) {
  const images = [...batches.flatMap(batch => batch.items.flatMap(item => [...(item.task?.images || []), ...item.history.flatMap(history => history.task?.images || [])])), ...tasks.flatMap(task => task.images || [])];
  return [...new Map(images.map(image => [image.id, image])).values()];
}
export interface CreationPromptUndo { before: string; after: string }
/** Completed edits replace the original draft only while that exact input is still current. */
export function completeCreationPromptEdit(current: string, original: string, result: string, editedSinceSubmission = false) {
  const applied = !editedSinceSubmission && current === original;
  return { applied, prompt: applied ? result : current, undo: applied ? { before: original, after: result } : null,
    candidate: applied ? null : { original, result } };
}
export function undoCreationPromptEdit(current: string, undo: CreationPromptUndo | null) {
  return undo && current === undo.after ? undo.before : current;
}

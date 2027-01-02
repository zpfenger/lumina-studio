import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request, Response, NextFunction } from 'express';
import type { GenParams, RefItem, Model, Provider, ModelCaps } from './providers.ts';
import { COMFY_SAMPLING_FIELDS, parseComfySamplingParams } from './comfy-sampling.ts';

export type BatchTaskStatus = 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'canceled' | 'missing';
export interface BatchTask {
  id: string;
  status: BatchTaskStatus;
  meta?: Record<string, unknown>;
  images?: unknown[];
  imageIds?: number[];
  error?: string;
  [key: string]: unknown;
}
export interface BatchChannelInput {
  id: string;
  modelId: string;
  providerId: string;
  endpointId?: string;
  params?: GenParams;
  promptOnly?: boolean;
}
export interface CreateBatchInput {
  submissionKey: string;
  prompt: string;
  negativePrompt?: string;
  refs?: RefItem[];
  projectId?: string | null;
  source?: string;
  meta?: Record<string, unknown>;
  channels: BatchChannelInput[];
}
export interface BatchTaskInput {
  modelId: string;
  providerId: string;
  prompt: string;
  negativePrompt: string;
  params: GenParams;
  refs: RefItem[];
  projectId: string | null;
  source: string;
  meta: Record<string, unknown>;
}
export interface ChannelSnapshot extends BatchTaskInput {
  channelId: string;
  endpointId: string;
  upstreamModel: string;
  modelName: string;
  providerName: string;
  promptOnly: boolean;
  modelCaps: ModelCaps;
}
export interface BatchServiceOptions {
  db: DatabaseSync;
  getModel: (id: string) => Model | null;
  getProvider: (id: string) => Provider | null;
  /** Must insert synchronously using the same db, without emitting events or starting work. */
  insertTask: (input: BatchTaskInput) => BatchTask;
  getTask: (id: string) => BatchTask | null;
  /** Called only after the transaction is committed. */
  publishTasks: (tasks: BatchTask[]) => void;
  cancelTask?: (id: string) => unknown;
  /** Remove the underlying task record (after cancelling it if still active); generated images stay untouched. */
  deleteTask?: (id: string) => unknown;
  /** Preserve the existing ComfyUI recovery rules rather than submitting an uncertain job twice. */
  resumeComfyTask?: (id: string, providerId: string) => BatchTask;
}
export class BatchInputError extends Error {
  status: number;
  details: { channelId: string; index: number; message: string }[];
  constructor(message: string, details: { channelId: string; index: number; message: string }[] = [], status = 400) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const id = (prefix: string) => prefix + crypto.randomUUID().replaceAll('-', '');
const stamp = () => new Date().toISOString();
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  return value;
}
function digest(input: unknown) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
}
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** A standalone repeat keeps the selected endpoint but does not join its previous batch. */
export function detachTaskBatchMeta(value: Record<string, unknown>) {
  const meta = clone(value);
  delete meta.batchId; delete meta.generationBatchId; delete meta.comfyui;
  const generation = asRecord(meta.generation);
  const precise: Record<string, unknown> = {};
  for (const field of ['endpointId', 'upstreamModel', 'modelCaps']) if (generation[field] !== undefined) precise[field] = generation[field];
  if (Object.keys(precise).length) meta.generation = precise; else delete meta.generation;
  return meta;
}

export function validateChannel(input: BatchChannelInput, shared: Pick<CreateBatchInput, 'prompt' | 'negativePrompt' | 'refs' | 'projectId' | 'source' | 'meta'>, model: Model | null, provider: Provider | null): ChannelSnapshot {
  if (!model?.enabled) throw new Error('请选择已启用的生图模型');
  if (!provider?.enabled || (!provider.apiKey && provider.options.type !== 'comfyui')) throw new Error('供应商未启用或缺少所需密钥');
  const endpoint = model.endpoints.filter(entry => entry.enabled && entry.providerId === provider.id && (!input.endpointId || input.endpointId === entry.id)).sort((a, b) => a.priority - b.priority)[0];
  if (!endpoint) throw new Error('该模型没有所选供应商的可用入口');
  const prompt = String(shared.prompt || '').trim();
  if (!prompt) throw new Error('请先填写提示词');
  if (!Array.isArray(shared.refs ?? [])) throw new Error('参考图格式无效');
  const refs = input.promptOnly ? [] : clone(shared.refs || []);
  if (refs.some(ref => !ref || !['ref', 'image', 'url'].includes(ref.kind) || (!ref.file && !ref.url))) throw new Error('参考图格式无效');
  if (refs.length && !model.caps.edit) throw new Error('该模型不支持参考图，请移除参考图或明确设置此渠道仅使用提示词');
  if (model.caps.requireRefs && !refs.length) throw new Error('该模型至少需要一张参考图');
  if (refs.length > (model.caps.maxRefs || 6)) throw new Error(`该模型最多支持 ${model.caps.maxRefs || 6} 张参考图`);
  const raw = asRecord(input.params);
  const count = raw.n ?? 1;
  if (!Number.isInteger(count) || Number(count) < 1 || Number(count) > (model.caps.maxCount || 4)) throw new Error(`张数须为 1 至 ${model.caps.maxCount || 4} 之间的整数`);
  const params = { ...clone(raw), n: Number(count) } as GenParams;
  for (const [field, available] of [['quality', model.caps.qualities], ['format', model.caps.formats], ['background', model.caps.backgrounds]] as const) {
    const value = params[field];
    if (value && (!available?.length || !available.includes(value))) throw new Error(`该模型不支持所选${{ quality: '质量', format: '格式', background: '背景' }[field]}`);
  }
  if (params.seed !== undefined && (!model.caps.seed || !Number.isSafeInteger(params.seed) || params.seed < 0)) throw new Error('该模型不支持此种子参数，种子须为非负安全整数');
  if (params.loras !== undefined && (!model.caps.loras || !Array.isArray(params.loras) || params.loras.length > 3 || params.loras.some(lora => !lora || typeof lora.name !== 'string' || !lora.name.trim() || !Number.isFinite(lora.strength)))) throw new Error('请检查 LoRA 文件和强度，最多配置三个');
  if (provider.options.type === 'comfyui') {
    if (params.size) throw new Error('本地 ComfyUI 请使用宽高比与百万像素设置');
    if (typeof params.aspectRatio !== 'string' || !['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'].includes(params.aspectRatio)) throw new Error('请选择受支持的 ComfyUI 宽高比');
    if (typeof params.megapixels !== 'number' || !Number.isFinite(params.megapixels) || params.megapixels < 0.1 || params.megapixels > 16) throw new Error('百万像素须在 0.1 至 16 MP 之间');
    parseComfySamplingParams(params as Record<string, unknown>);
  } else {
    if (params.aspectRatio !== undefined || params.megapixels !== undefined) throw new Error('该渠道不支持 ComfyUI 分辨率参数');
    if (COMFY_SAMPLING_FIELDS.some(field => params[field] !== undefined)) throw new Error('该渠道不支持 ComfyUI 采样参数');
    if (params.size && !model.caps.sizes.some(size => size.value === params.size) && !(model.caps.customSize && /^\d+[xX×*]\d+$/.test(params.size))) throw new Error('该模型不支持所选尺寸');
  }
  const meta = clone(asRecord(shared.meta));
  delete meta.comfyui;
  delete meta.generation;
  delete meta.batchId;
  return {
    channelId: String(input.id), modelId: model.id, providerId: provider.id,
    endpointId: endpoint.id, upstreamModel: endpoint.upstreamModel || model.name,
    modelName: model.name, providerName: provider.name, promptOnly: Boolean(input.promptOnly),
    prompt, negativePrompt: model.caps.negativePrompt ? String(shared.negativePrompt || '').trim() : '',
    refs, params, projectId: shared.projectId || null, source: shared.source || 'create', meta, modelCaps: clone(model.caps),
  };
}

export function summarizeBatch(tasks: (BatchTask | null)[]) {
  const counts: Record<BatchTaskStatus, number> = { queued: 0, running: 0, paused: 0, succeeded: 0, failed: 0, canceled: 0, missing: 0 };
  for (const task of tasks) counts[task?.status || 'missing'] += 1;
  let status = 'ended';
  if (counts.running) status = 'running';
  else if (counts.queued) status = 'queued';
  else if (counts.paused) status = 'paused';
  else if (counts.succeeded === tasks.length && tasks.length) status = 'succeeded';
  else if (counts.succeeded) status = 'partial';
  else if (counts.failed === tasks.length && tasks.length) status = 'failed';
  else if (counts.canceled === tasks.length && tasks.length) status = 'canceled';
  return { status, counts, total: tasks.length, finished: counts.succeeded + counts.failed + counts.canceled + counts.missing };
}

interface BatchRow { id: string; submission_key: string; content_hash: string; input_json: string; created_at: string }
interface ItemRow { id: string; batch_id: string; channel_id: string; position: number; task_id: string; attempt: number; input_json: string; task_snapshot: string | null; created_at: string }

/** Persistent batch coordination layered over the existing independent task queue. */
export class TaskBatchService {
  private options: BatchServiceOptions;
  constructor(options: BatchServiceOptions) {
    this.options = options;
    options.db.exec(`
      CREATE TABLE IF NOT EXISTS generation_batches (
        id TEXT PRIMARY KEY, submission_key TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL,
        input_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS generation_batch_items (
        id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES generation_batches(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL, position INTEGER NOT NULL, task_id TEXT NOT NULL,
        attempt INTEGER NOT NULL, input_json TEXT NOT NULL, task_snapshot TEXT, created_at TEXT NOT NULL,
        UNIQUE(batch_id,channel_id,attempt)
      );
      CREATE INDEX IF NOT EXISTS idx_generation_items_batch ON generation_batch_items(batch_id, position, attempt);
    `);
  }
  private atomic<T>(fn: () => T): T {
    const db = this.options.db;
    db.exec('SAVEPOINT generation_batch');
    try { const result = fn(); db.exec('RELEASE SAVEPOINT generation_batch'); return result; }
    catch (error) { db.exec('ROLLBACK TO SAVEPOINT generation_batch'); db.exec('RELEASE SAVEPOINT generation_batch'); throw error; }
  }
  private inputFor(snapshot: ChannelSnapshot, batchId: string, attempt: number): BatchTaskInput {
    const { channelId, endpointId, upstreamModel, modelCaps, modelName: _modelName, providerName: _providerName, promptOnly: _promptOnly, ...task } = clone(snapshot);
    return { ...task, meta: { ...task.meta, batchId, generation: { batchId, channelId, endpointId, upstreamModel, modelCaps, attempt } } };
  }
  reuse(rawInput: CreateBatchInput) {
    if (typeof rawInput?.submissionKey !== 'string' || !rawInput.submissionKey.trim() || rawInput.submissionKey.length > 160) throw new BatchInputError('缺少有效的提交标识');
    if (!Array.isArray(rawInput.channels) || !rawInput.channels.length || rawInput.channels.length > 16) throw new BatchInputError('每次请选择 1 至 16 个渠道');
    const key = rawInput.submissionKey.trim();
    const hash = digest({ ...rawInput, submissionKey: undefined });
    const existing = this.options.db.prepare('SELECT * FROM generation_batches WHERE submission_key = ?').get(key) as BatchRow | undefined;
    if (existing) {
      if (existing.content_hash !== hash) throw new BatchInputError('提交标识已用于不同内容，请重新提交', [], 409);
      return { item: this.get(existing.id)!, reused: true };
    }
    return null;
  }
  create(rawInput: CreateBatchInput, options: { preparedRefs?: RefItem[] } = {}) {
    const reused = this.reuse(rawInput);
    if (reused) return reused;
    const input = clone(rawInput);
    const key = input.submissionKey.trim();
    const hash = digest({ ...input, submissionKey: undefined });
    if (options.preparedRefs) input.refs = clone(options.preparedRefs);
    const seen = new Set<string>();
    const errors: BatchInputError['details'] = [];
    const snapshots: ChannelSnapshot[] = [];
    input.channels.forEach((channel, index) => {
      try {
        if (!channel || typeof channel.id !== 'string' || !channel.id.trim() || channel.id.length > 160 || seen.has(channel.id)) throw new Error('渠道标识为空或重复');
        seen.add(channel.id);
        snapshots.push(validateChannel(channel, input, this.options.getModel(channel.modelId), this.options.getProvider(channel.providerId)));
      } catch (error) { errors.push({ channelId: String(channel?.id || ''), index, message: error instanceof Error ? error.message : '渠道配置无效' }); }
    });
    if (errors.length) throw new BatchInputError('请修正渠道配置后再提交', errors);
    const batchId = id('b_');
    const createdAt = stamp();
    const tasks = this.atomic(() => {
      this.options.db.prepare('INSERT INTO generation_batches (id,submission_key,content_hash,input_json,created_at) VALUES (?,?,?,?,?)').run(batchId, key, hash, JSON.stringify(input), createdAt);
      return snapshots.map((snapshot, position) => this.insertItem(batchId, snapshot, position, 1));
    });
    this.options.publishTasks(tasks);
    return { item: this.get(batchId)!, reused: false };
  }
  private insertItem(batchId: string, snapshot: ChannelSnapshot, position: number, attempt: number, reusedTask?: BatchTask) {
    const task = reusedTask || this.options.insertTask(this.inputFor(snapshot, batchId, attempt));
    this.options.db.prepare('INSERT INTO generation_batch_items (id,batch_id,channel_id,position,task_id,attempt,input_json,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id('bi_'), batchId, snapshot.channelId, position, task.id, attempt, JSON.stringify(snapshot), stamp());
    return task;
  }
  get(batchId: string) {
    const row = this.options.db.prepare('SELECT * FROM generation_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
    if (!row) return null;
    const rows = this.options.db.prepare('SELECT * FROM generation_batch_items WHERE batch_id = ? ORDER BY position,attempt').all(batchId) as unknown as ItemRow[];
    const byChannel = new Map<string, ItemRow[]>();
    for (const item of rows) byChannel.set(item.channel_id, [...(byChannel.get(item.channel_id) || []), item]);
    const items = [...byChannel.values()].map(history => {
      const latest = history[history.length - 1];
      return { id: latest.id, channelId: latest.channel_id, position: latest.position, taskId: latest.task_id, attempt: latest.attempt,
        input: JSON.parse(latest.input_json) as ChannelSnapshot, task: this.options.getTask(latest.task_id),
        history: history.slice(0, -1).map(item => ({ taskId: item.task_id, attempt: item.attempt, task: item.task_snapshot ? JSON.parse(item.task_snapshot) as BatchTask : this.options.getTask(item.task_id) })),
      };
    });
    return { id: row.id, submissionKey: row.submission_key, createdAt: row.created_at, input: JSON.parse(row.input_json) as CreateBatchInput,
      ...summarizeBatch(items.map(item => item.task)), plannedImages: items.reduce((sum, item) => sum + (item.input.params.n || 1), 0), items };
  }
  list(query: { canvasId?: string; promptNodeId?: string; source?: string; limit?: number } = {}) {
    const limit = Math.max(1, Math.min(500, Number(query.limit) || 50));
    const rows = this.options.db.prepare('SELECT id,input_json FROM generation_batches ORDER BY created_at DESC,id DESC').all() as { id: string; input_json: string }[];
    return rows.filter(row => {
      const input = JSON.parse(row.input_json) as CreateBatchInput;
      return (!query.canvasId || input.meta?.canvasId === query.canvasId) && (!query.promptNodeId || input.meta?.promptNodeId === query.promptNodeId) && (!query.source || input.source === query.source);
    }).slice(0, limit).map(row => this.get(row.id)!);
  }
  cancel(batchId: string) {
    const batch = this.get(batchId);
    if (!batch) throw new BatchInputError('批次不存在', [], 404);
    if (!this.options.cancelTask) throw new BatchInputError('当前未配置任务取消');
    for (const item of batch.items) if (item.task && ['queued', 'running', 'paused'].includes(item.task.status)) this.options.cancelTask(item.taskId);
    return this.get(batchId)!;
  }
  delete(batchId: string) {
    const batch = this.get(batchId);
    if (!batch) throw new BatchInputError('批次不存在', [], 404);
    const rows = this.options.db.prepare('SELECT task_id FROM generation_batch_items WHERE batch_id = ?').all(batchId) as { task_id: string }[];
    const taskIds = [...new Set(rows.map(row => row.task_id))];
    for (const taskId of taskIds) {
      const task = this.options.getTask(taskId);
      if (!task) continue;
      if (this.options.deleteTask) this.options.deleteTask(taskId);
      else {
        if (['queued', 'running', 'paused'].includes(task.status)) this.options.cancelTask?.(taskId);
        this.options.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      }
    }
    this.atomic(() => {
      this.options.db.prepare('DELETE FROM generation_batch_items WHERE batch_id = ?').run(batchId);
      this.options.db.prepare('DELETE FROM generation_batches WHERE id = ?').run(batchId);
    });
    return { id: batchId, deletedTasks: taskIds.length };
  }
  retry(batchId: string, channelId: string, override: Partial<BatchChannelInput> = {}) {
    const batch = this.get(batchId);
    const item = batch?.items.find(entry => entry.channelId === channelId);
    if (!batch || !item) throw new BatchInputError('批次或渠道不存在', [], 404);
    if (item.task && !['failed', 'canceled'].includes(item.task.status)) throw new BatchInputError('只有失败或取消的渠道可以重试');
    const old = item.input;
    const incoming: BatchChannelInput = { id: channelId, modelId: old.modelId, providerId: old.providerId, endpointId: old.endpointId, params: old.params, promptOnly: old.promptOnly, ...override };
    incoming.id = channelId;
    if ((incoming.modelId !== old.modelId || incoming.providerId !== old.providerId) && !override.endpointId) incoming.endpointId = undefined;
    const snapshot = validateChannel(incoming, { ...old, refs: batch.input.refs }, this.options.getModel(incoming.modelId), this.options.getProvider(incoming.providerId));
    const comfy = item.task?.status === 'failed' && Boolean(asRecord(item.task.meta).comfyui);
    if (comfy && (incoming.modelId !== old.modelId || incoming.endpointId !== old.endpointId || digest(incoming.params) !== digest(old.params))) throw new BatchInputError('原 ComfyUI 任务尚需确认，请先用原模型与参数恢复查询');
    if (comfy && !this.options.resumeComfyTask) throw new BatchInputError('请使用原 ComfyUI 任务恢复查询，避免重复提交');
    const task = this.atomic(() => {
      this.options.db.prepare('UPDATE generation_batch_items SET task_snapshot = ? WHERE id = ?').run(JSON.stringify(item.task), item.id);
      const resumed = comfy ? this.options.resumeComfyTask!(item.taskId, incoming.providerId) : undefined;
      return this.insertItem(batchId, snapshot, item.position, item.attempt + 1, resumed);
    });
    this.options.publishTasks([task]);
    return this.get(batchId)!;
  }
}

export function registerTaskBatchRoutes(app: Express, service: TaskBatchService, options: { prepareReferences?: (refs: RefItem[]) => Promise<RefItem[]> } = {}) {
  const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    const fail = (error: unknown) => { if (error instanceof BatchInputError) res.status(error.status).json({ error: { message: error.message, details: error.details } }); else next(error); };
    try { Promise.resolve(fn(req, res)).catch(fail); } catch (error) { fail(error); }
  };
  app.get('/api/task-batches', wrap((req, res) => res.json({ items: service.list({ canvasId: String(req.query.canvasId || ''), promptNodeId: String(req.query.promptNodeId || ''), source: String(req.query.source || ''), limit: Number(req.query.limit) || 50 }) })));
  app.post('/api/task-batches', wrap(async (req, res) => {
    const reused = service.reuse(req.body); if (reused) return res.json(reused);
    const refs = req.body.refs ?? [];
    if (!Array.isArray(refs)) throw new BatchInputError('参考图格式无效');
    const preparedRefs = options.prepareReferences ? await options.prepareReferences(refs) : undefined;
    return res.json(service.create(req.body, { preparedRefs }));
  }));
  app.get('/api/task-batches/:id', wrap((req, res) => { const item = service.get(String(req.params.id)); if (!item) throw new BatchInputError('批次不存在', [], 404); res.json({ item }); }));
  app.post('/api/task-batches/:id/cancel', wrap((req, res) => res.json({ item: service.cancel(String(req.params.id)) })));
  app.delete('/api/task-batches/:id', wrap((req, res) => res.json({ ok: true, ...service.delete(String(req.params.id)) })));
  app.post('/api/task-batches/:id/channels/:channelId/retry', wrap((req, res) => res.json({ item: service.retry(String(req.params.id), String(req.params.channelId), req.body || {}) })));
  return service;
}

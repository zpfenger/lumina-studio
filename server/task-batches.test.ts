import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import express from 'express';
import { BatchInputError, TaskBatchService, summarizeBatch, validateChannel, registerTaskBatchRoutes, type BatchTask, type BatchTaskInput, type CreateBatchInput } from './task-batches.ts';
import type { Model, Provider } from './providers.ts';

const provider = (id: string): Provider => ({ id, name: id, baseUrl: 'https://example.test', apiPath: '/v1', apiKey: 'test-key', enabled: true, concurrency: 1, useProxy: false, options: {}, note: '', sort: 0, createdAt: '', updatedAt: '' });
const model = (): Model => ({ id: 'model', name: 'Test Model', description: '', group: '', tag: '', enabled: true, sort: 0, createdAt: '', caps: { sizes: [{ value: '1024x1024', label: 'Square' }], edit: true, maxRefs: 2, maxCount: 3, negativePrompt: true, qualities: ['high'] }, endpoints: [
  { id: 'ep-a', modelId: 'model', providerId: 'a', upstreamModel: 'image-v1', priority: 2, enabled: true },
  { id: 'ep-a-second', modelId: 'model', providerId: 'a', upstreamModel: 'image-v2', priority: 1, enabled: true },
  { id: 'ep-b', modelId: 'model', providerId: 'b', upstreamModel: 'image-b', priority: 1, enabled: true },
] });
function setup(t: any) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, input_json TEXT NOT NULL)');
  const providers = new Map(['a', 'b'].map(id => [id, provider(id)]));
  const models = new Map([['model', model()]]);
  let failAt = 0; let inserted = 0;
  const published: string[][] = [];
  const canceled: string[] = [];
  const getTask = (id: string): BatchTask | null => {
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as { id: string; status: BatchTask['status']; input_json: string } | undefined;
    return row ? { ...JSON.parse(row.input_json), id: row.id, status: row.status, images: [], imageIds: [] } : null;
  };
  const insertTask = (input: BatchTaskInput) => {
    inserted += 1;
    if (failAt === inserted) throw new Error('task insertion failed');
    const id = `task-${inserted}`;
    db.prepare('INSERT INTO tasks VALUES (?,?,?)').run(id, 'queued', JSON.stringify(input));
    return getTask(id)!;
  };
  const service = new TaskBatchService({ db, getModel: id => models.get(id) || null, getProvider: id => providers.get(id) || null, getTask, insertTask,
    publishTasks: tasks => { for (const task of tasks) assert.ok(db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id)); published.push(tasks.map(task => task.id)); },
    cancelTask: id => { canceled.push(id); db.prepare("UPDATE tasks SET status='canceled' WHERE id=?").run(id); },
    resumeComfyTask: (id, pid) => { const task = getTask(id)!; if (pid !== task.providerId) throw new Error('Original ComfyUI provider required'); db.prepare("UPDATE tasks SET status='queued' WHERE id=?").run(id); return getTask(id)!; },
  });
  t.after(() => db.close());
  const input = (key = 'request-one'): CreateBatchInput => ({ submissionKey: key, prompt: 'A quiet garden', negativePrompt: 'blurred', source: 'canvas', meta: { canvasId: 'canvas-1', promptNodeId: 'node-1' }, refs: [{ kind: 'ref', file: 'sample.png', url: '/files/refs/sample.png' }], channels: [
    { id: 'channel-a', modelId: 'model', providerId: 'a', endpointId: 'ep-a', params: { n: 1, size: '1024x1024' } },
    { id: 'channel-b', modelId: 'model', providerId: 'b', params: { n: 2, size: '1024x1024' } },
  ] });
  const status = (id: string, value: string) => db.prepare('UPDATE tasks SET status=? WHERE id=?').run(value, id);
  return { db, service, input, models, providers, published, canceled, getTask, status, failOn: (value: number) => { failAt = value; } };
}

test('a batch pins exact endpoints and snapshots all inputs before publishing independent tasks', t => {
  const { service, input, published } = setup(t);
  const raw = input();
  const result = service.create(raw);
  assert.equal(result.reused, false);
  assert.equal(result.item.items.length, 2);
  assert.equal(result.item.plannedImages, 3);
  assert.equal(result.item.status, 'queued');
  assert.equal(result.item.items[0].input.endpointId, 'ep-a');
  assert.equal(result.item.items[0].input.upstreamModel, 'image-v1');
  assert.equal(result.item.items[1].input.endpointId, 'ep-b');
  assert.equal(result.item.items[0].task!.meta!.batchId, result.item.id);
  assert.deepEqual(result.item.items[0].task!.meta!.generation, { batchId: result.item.id, channelId: 'channel-a', endpointId: 'ep-a', upstreamModel: 'image-v1', modelCaps: model().caps, attempt: 1 });
  assert.equal(published.length, 1);
  raw.prompt = 'Edited afterwards'; raw.refs![0].file = 'changed.png'; raw.channels[0].params!.n = 3;
  const restored = service.get(result.item.id)!;
  assert.equal(restored.items[0].input.prompt, 'A quiet garden');
  assert.equal(restored.items[0].input.refs[0].file, 'sample.png');
  assert.equal(restored.items[0].input.params.n, 1);
});

test('deleting a batch cancels/removes its tasks and clears batch records', t => {
  const { service, input, db, canceled } = setup(t);
  const created = service.create(input());
  const result = service.delete(created.item.id);
  assert.deepEqual(result, { id: created.item.id, deletedTasks: 2 });
  assert.equal(service.get(created.item.id), null);
  assert.deepEqual(canceled, ['task-1', 'task-2']);
  for (const table of ['tasks', 'generation_batches', 'generation_batch_items']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n, 0);
  assert.throws(() => service.delete(created.item.id), (error: unknown) => error instanceof BatchInputError && error.status === 404);
});

test('same submission key returns original batch after provider becomes unavailable; changed content conflicts', t => {
  const { service, input, providers, published, db } = setup(t);
  const first = service.create(input());
  providers.get('a')!.enabled = false;
  const reused = service.create(input());
  assert.equal(reused.reused, true); assert.equal(reused.item.id, first.item.id);
  assert.equal(published.length, 1); assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 2);
  assert.throws(() => service.create({ ...input(), prompt: 'Different input' }), (error: unknown) => error instanceof BatchInputError && error.status === 409);
});

test('object key order does not break submission idempotency; intentional new key creates new batch', t => {
  const { service, input } = setup(t);
  const first = service.create(input());
  const reordered = input(); reordered.channels[0].params = { size: '1024x1024', n: 1 };
  assert.equal(service.create(reordered).item.id, first.item.id);
  assert.notEqual(service.create(input('request-two')).item.id, first.item.id);
});

test('all channels validate before any task is inserted, with errors attached to channel rows', t => {
  const { service, input, db, published } = setup(t);
  const raw = input(); raw.channels[1].params!.n = 9;
  assert.throws(() => service.create(raw), (error: unknown) => error instanceof BatchInputError && error.details[0].channelId === 'channel-b');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM generation_batches').get()!.n, 0);
  assert.equal(published.length, 0);
});

test('insert failure rolls back parent and every child and publishes no phantom task', t => {
  const { service, input, failOn, db, published } = setup(t);
  failOn(2);
  assert.throws(() => service.create(input()), /insertion failed/);
  for (const table of ['tasks', 'generation_batches', 'generation_batch_items']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n, 0);
  assert.equal(published.length, 0);
});

test('reference and parameter incompatibilities are rejected without silently removing values', t => {
  const { service, input, models } = setup(t);
  models.get('model')!.caps.edit = false;
  assert.throws(() => service.create(input()), /渠道配置/);
  const raw = input(); raw.channels.forEach(channel => { channel.promptOnly = true; });
  assert.equal(service.create(raw).item.items[0].input.refs.length, 0);
  const unsupported = input('unsupported'); unsupported.refs = []; unsupported.channels[0].params!.quality = 'ultra';
  assert.throws(() => service.create(unsupported), (error: unknown) => error instanceof BatchInputError && /质量/.test(error.details[0].message));
});

test('one failed channel leaves other results independent; cancellation touches only active tasks', t => {
  const { service, input, status, canceled } = setup(t);
  const batch = service.create(input()).item;
  status(batch.items[0].taskId, 'succeeded'); status(batch.items[1].taskId, 'running');
  assert.equal(service.get(batch.id)!.status, 'running');
  service.cancel(batch.id);
  assert.deepEqual(canceled, [batch.items[1].taskId]);
  assert.equal(service.get(batch.id)!.status, 'partial');
  assert.equal(service.get(batch.id)!.items[0].task!.status, 'succeeded');
});

test('retry creates a new attempt preserving original failure snapshot and can switch provider', t => {
  const { service, input, status, db } = setup(t);
  const batch = service.create(input()).item;
  status(batch.items[0].taskId, 'failed'); status(batch.items[1].taskId, 'succeeded');
  const retried = service.retry(batch.id, 'channel-a', { providerId: 'b' });
  assert.equal(retried.items[0].attempt, 2);
  assert.notEqual(retried.items[0].taskId, batch.items[0].taskId);
  assert.equal(retried.items[0].input.endpointId, 'ep-b');
  assert.equal(retried.items[0].history[0].task!.status, 'failed');
  assert.equal(retried.items[1].task!.status, 'succeeded');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM generation_batch_items').get()!.n, 3);
  assert.throws(() => service.retry(batch.id, 'channel-b'), /只有失败或取消/);
});

test('uncertain ComfyUI failure resumes original task and archives failure instead of submitting twice', t => {
  const { service, input, models, providers, db, status, getTask } = setup(t);
  providers.get('a')!.options.type = 'comfyui'; models.get('model')!.caps.comfyResolution = { defaultAspectRatio: '1:1', defaultMegapixels: 2 };
  const raw = input(); raw.channels = [raw.channels[0]]; raw.channels[0].params = { n: 1, aspectRatio: '1:1', megapixels: 2 };
  const batch = service.create(raw).item; const tid = batch.items[0].taskId;
  const task = getTask(tid)!; task.meta!.comfyui = { promptId: 'upstream-id', providerId: 'a' };
  db.prepare('UPDATE tasks SET input_json=? WHERE id=?').run(JSON.stringify(task), tid); status(tid, 'failed');
  const resumed = service.retry(batch.id, 'channel-a');
  assert.equal(resumed.items[0].taskId, tid); assert.equal(resumed.items[0].attempt, 2);
  assert.equal(resumed.items[0].history[0].task!.status, 'failed'); assert.equal(resumed.items[0].task!.status, 'queued');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 1);
});

test('batch retrieval filters by canvas and node and survives reconstructing coordinator', t => {
  const state = setup(t);
  state.service.create(state.input());
  state.service.create({ ...state.input('other'), meta: { canvasId: 'canvas-2', promptNodeId: 'node-1' } });
  assert.equal(state.service.list({ canvasId: 'canvas-1', promptNodeId: 'node-1' }).length, 1);
  const restored = new TaskBatchService({ db: state.db, getModel: id => state.models.get(id) || null, getProvider: id => state.providers.get(id) || null, getTask: state.getTask, insertTask: () => { throw new Error('unused'); }, publishTasks: () => {} });
  assert.equal(restored.list({ canvasId: 'canvas-2' })[0].items.length, 2);
});

test('mixed failure and cancellation is ended, and missing cleared records are not counted as successful', () => {
  assert.equal(summarizeBatch([{ id: 'a', status: 'failed' }, { id: 'b', status: 'canceled' }]).status, 'ended');
  assert.equal(summarizeBatch([null]).counts.missing, 1);
  assert.equal(summarizeBatch([null]).status, 'ended');
});

test('required refs and explicit endpoints are enforced, including model capability-specific local resolution', () => {
  const m = model(); const p = provider('a');
  assert.throws(() => validateChannel({ id: 'x', modelId: 'model', providerId: 'a', endpointId: 'ep-b' }, { prompt: 'Test' }, m, p), /可用入口/);
  m.caps.requireRefs = true;
  assert.throws(() => validateChannel({ id: 'x', modelId: 'model', providerId: 'a', promptOnly: true }, { prompt: 'Test', refs: [{ kind: 'ref', file: 'a.png' }] }, m, p), /至少需要/);
});

test('HTTP routes cache references before atomic insertion and retry raw requests without downloading again', async t => {
  const { service, input, db, published } = setup(t);
  const app = express(); app.use(express.json());
  let downloads = 0;
  registerTaskBatchRoutes(app, service, { prepareReferences: async refs => { downloads += 1; assert.equal(refs[0].kind, 'url'); return [{ kind: 'ref', file: 'cached.png', url: '/files/refs/cached.png' }]; } });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const raw = input(); raw.refs = [{ kind: 'url', url: 'https://example.test/reference.png' }];
  const post = (body: unknown) => fetch(`${base}/api/task-batches`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const response = await post(raw); assert.equal(response.status, 200);
  const first = await response.json() as any;
  assert.equal(first.item.items[0].input.refs[0].file, 'cached.png'); assert.equal(downloads, 1);
  const repeated = await post(raw); assert.equal(repeated.status, 200);
  assert.equal((await repeated.json() as any).item.id, first.item.id); assert.equal(downloads, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 2); assert.equal(published.length, 1);
  const conflict = await post({ ...raw, prompt: 'Changed' }); assert.equal(conflict.status, 409);
  const list = await fetch(`${base}/api/task-batches?canvasId=canvas-1`); assert.equal((await list.json() as any).items.length, 1);
  const invalid = input('bad'); invalid.channels[1].params!.n = 20; invalid.refs = [{ kind: 'url', url: 'https://example.test/reference.png' }];
  const bad = await post(invalid); assert.equal(bad.status, 400); assert.equal((await bad.json() as any).error.details[0].channelId, 'channel-b');
  const unknown = await fetch(`${base}/api/task-batches/not-found`); assert.equal(unknown.status, 404);
  const deleted = await fetch(`${base}/api/task-batches/${first.item.id}`, { method: 'DELETE' }); assert.equal(deleted.status, 200);
  assert.equal((await deleted.json() as any).deletedTasks, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 0);
  assert.equal((await fetch(`${base}/api/task-batches/${first.item.id}`)).status, 404);
  assert.equal((await (await fetch(`${base}/api/task-batches?canvasId=canvas-1`)).json() as any).items.length, 0);
});

test('ComfyUI channels validate batch count and sampling parameters', () => {
  const comfyProvider: Provider = { ...provider('c'), apiKey: '', options: { type: 'comfyui' } };
  const comfyModel: Model = {
    ...model(), caps: { sizes: [], comfyResolution: { defaultAspectRatio: '9:16', defaultMegapixels: 2 }, maxCount: 4, edit: true, maxRefs: 4, negativePrompt: true, seed: true, loras: true },
    endpoints: [{ id: 'ep-c', modelId: 'model', providerId: 'c', upstreamModel: 'moss-image', priority: 1, enabled: true }],
  };
  const shared = { prompt: 'A quiet garden', negativePrompt: '', refs: [], projectId: null, source: 'create', meta: {} };
  const params = { n: 4, aspectRatio: '9:16', megapixels: 2, seed: 42, steps: 30, cfg: 3.5, sampler: 'er_sde', scheduler: 'karras', denoise: 0.85 };
  const snapshot = validateChannel({ id: 'channel-c', modelId: 'model', providerId: 'c', params }, shared, comfyModel, comfyProvider);
  assert.equal(snapshot.params.n, 4);
  assert.equal(snapshot.params.steps, 30);
  assert.equal(snapshot.params.cfg, 3.5);
  assert.equal(snapshot.params.sampler, 'er_sde');
  assert.equal(snapshot.params.scheduler, 'karras');
  assert.equal(snapshot.params.denoise, 0.85);
  for (const [field, value, pattern] of [
    ['n', 5, /张数/], ['steps', 0, /生成步数/], ['steps', 2.5, /生成步数/], ['cfg', 31, /CFG/],
    ['sampler', '', /采样器/], ['scheduler', 'x'.repeat(65), /调度器/], ['denoise', 0, /降噪/], ['denoise', 1.2, /降噪/],
  ] as const) {
    assert.throws(() => validateChannel({ id: 'channel-c', modelId: 'model', providerId: 'c', params: { ...params, [field]: value } }, shared, comfyModel, comfyProvider), pattern);
  }
  assert.throws(() => validateChannel({ id: 'channel-a', modelId: 'model', providerId: 'a', params: { n: 1, size: '1024x1024', steps: 30 } }, shared, model(), provider('a')), /不支持 ComfyUI 采样参数/);
});

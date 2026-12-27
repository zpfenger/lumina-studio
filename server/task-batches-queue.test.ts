import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TaskBatchService } from './task-batches.ts';

test('real queue runs exact batch endpoints with global/provider limits and failure isolation in temporary storage', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-batch-queue-'));
  const oldData = process.env.LUMINA_DATA_DIR; const oldOut = process.env.LUMINA_OUT_DIR;
  process.env.LUMINA_DATA_DIR = path.join(root, 'data'); process.env.LUMINA_OUT_DIR = path.join(root, 'out');
  const { db } = await import('./db.ts');
  const queue = await import('./queue.ts');
  const providers = await import('./providers.ts');
  const events = await import('./events.ts');
  let closeSse: (() => void) | undefined;
  let active = 0; let maxActive = 0; let activeA = 0; let maxActiveA = 0;
  const requests: string[] = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VioAAAAASUVORK5CYII=';
  const upstream = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text); requests.push(body.model);
    const isA = body.model !== 'provider-b';
    active += 1; if (isA) activeA += 1;
    maxActive = Math.max(maxActive, active); maxActiveA = Math.max(maxActiveA, activeA);
    await new Promise(resolve => setTimeout(resolve, isA ? 45 : 20));
    active -= 1; if (isA) activeA -= 1;
    res.setHeader('Content-Type', 'application/json');
    if (!isA) { res.statusCode = 503; res.end(JSON.stringify({ error: { message: 'Mock channel unavailable' } })); }
    else res.end(JSON.stringify({ data: [{ b64_json: png }] }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    closeSse?.(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    await new Promise(resolve => setTimeout(resolve, 20)); db.close();
    if (oldData === undefined) delete process.env.LUMINA_DATA_DIR; else process.env.LUMINA_DATA_DIR = oldData;
    if (oldOut === undefined) delete process.env.LUMINA_OUT_DIR; else process.env.LUMINA_OUT_DIR = oldOut;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const address = upstream.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const stamp = new Date().toISOString();
  for (const id of ['a', 'b']) db.prepare('INSERT INTO providers(id,name,base_url,api_key,concurrency,use_proxy,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, id, base, 'test-only-key', 1, 0, stamp, stamp);
  db.prepare('INSERT INTO models(id,name,caps,created_at) VALUES (?,?,?,?)').run('model', 'Image', JSON.stringify({ sizes: [{ value: '1024x1024' }], maxCount: 1, edit: true }), stamp);
  for (const [id, providerId, upstreamModel, priority] of [['a-first', 'a', 'provider-a-first', 1], ['a-selected', 'a', 'provider-a-selected', 5], ['b-selected', 'b', 'provider-b', 1]] as const) db.prepare('INSERT INTO model_endpoints(id,model_id,provider_id,upstream_model,priority) VALUES (?,?,?,?,?)').run(id, 'model', providerId, upstreamModel, priority);
  db.prepare('INSERT INTO settings(key,value) VALUES (?,?)').run('queue', JSON.stringify({ maxConcurrency: 2, autoRetry: 0 }));
  let published = 0;
  const service = new TaskBatchService({ db, getModel: providers.getModel, getProvider: providers.getProvider, getTask: queue.getTask,
    insertTask: input => queue.createTask(input, { deferEvents: true }), publishTasks: tasks => { published += 1; queue.publishTaskUpdates(tasks.map(task => task.id)); }, cancelTask: queue.cancelTask, deleteTask: queue.deleteTask,
  });
  const messages: any[] = [];
  events.addClient({ writeHead() {}, on(_event: string, callback: () => void) { closeSse = callback; }, write(text: string) {
    if (text.startsWith('event: task\n')) { const task = JSON.parse(text.split('\ndata: ')[1]); if (task.meta.batchId) assert.ok(db.prepare('SELECT id FROM generation_batches WHERE id=?').get(task.meta.batchId)); messages.push(task); }
  } } as any);
  const channels = [
    { id: 'a-selected-channel', modelId: 'model', providerId: 'a', endpointId: 'a-selected', params: { n: 1, size: '1024x1024' } },
    { id: 'b-channel', modelId: 'model', providerId: 'b', endpointId: 'b-selected', params: { n: 1, size: '1024x1024' } },
    { id: 'a-first-channel', modelId: 'model', providerId: 'a', endpointId: 'a-first', params: { n: 1, size: '1024x1024' } },
  ];
  assert.throws(() => service.create({ submissionKey: 'invalid-ref', prompt: 'Test', channels, refs: [{ kind: 'ref', file: 'missing.png' }] }));
  assert.equal(published, 0); assert.equal(messages.length, 0); assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n, 0);
  const result = service.create({ submissionKey: 'batch-valid', prompt: 'Test', channels, source: 'canvas', meta: { canvasId: 'canvas', promptNodeId: 'prompt' } }).item;
  // A configuration edit after submit cannot change the pinned upstream model name.
  db.prepare('UPDATE model_endpoints SET upstream_model=? WHERE id=?').run('changed-after-submit', 'a-selected');
  const deadline = Date.now() + 5000;
  while (service.get(result.id)!.finished < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  const final = service.get(result.id)!;
  assert.equal(final.finished, 3); assert.equal(final.status, 'partial'); assert.equal(final.counts.succeeded, 2); assert.equal(final.counts.failed, 1);
  assert.deepEqual(requests.filter(value => value.startsWith('provider-a')), ['provider-a-selected', 'provider-a-first']);
  assert.ok(maxActive <= 2); assert.equal(maxActiveA, 1);
  assert.equal(final.items[0].task!.imageIds!.length, 1); assert.equal(final.items[2].task!.imageIds!.length, 1);
  assert.ok(messages.some(task => task.status === 'running')); assert.ok(messages.some(task => task.status === 'failed')); assert.ok(messages.some(task => task.status === 'succeeded'));
  const repeated = queue.retryTask(final.items[0].taskId)!;
  assert.notEqual(repeated.id, final.items[0].taskId); assert.equal(repeated.meta.batchId, undefined);
  assert.deepEqual(Object.keys(repeated.meta.generation as Record<string, unknown>).sort(), ['endpointId', 'modelCaps', 'upstreamModel']);
  while (queue.getTask(repeated.id)!.status !== 'succeeded' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(queue.getTask(repeated.id)!.status, 'succeeded'); assert.equal(requests[requests.length - 1], 'provider-a-selected');
  assert.equal(service.get(result.id)!.items[0].taskId, final.items[0].taskId);
  const storedImages = db.prepare('SELECT id,file FROM images ORDER BY id').all() as { id: number; file: string }[];
  assert.ok(storedImages.length >= 3);
  service.delete(result.id);
  assert.equal(service.get(result.id), null);
  assert.ok(final.items.every(item => queue.getTask(item.taskId) === null));
  assert.equal(queue.getTask(repeated.id)!.status, 'succeeded');
  assert.deepEqual(db.prepare('SELECT id,file FROM images ORDER BY id').all(), storedImages);
  for (const image of storedImages) assert.ok(fs.existsSync(path.join(root, 'out', image.file)));

  const requestsBeforeDeletion = requests.length;
  const activeBatch = service.create({ submissionKey: 'delete-active', prompt: 'Delete while running', channels: [channels[2]], source: 'create' }).item;
  const activeTaskId = activeBatch.items[0].taskId;
  const activeDeadline = Date.now() + 1000;
  while ((queue.getTask(activeTaskId)?.status !== 'running' || requests.length === requestsBeforeDeletion) && Date.now() < activeDeadline) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(queue.getTask(activeTaskId)?.status, 'running');
  assert.equal(requests.length, requestsBeforeDeletion + 1);
  service.delete(activeBatch.id);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(service.get(activeBatch.id), null);
  assert.equal(queue.getTask(activeTaskId), null);
  assert.equal(queue.taskStats().running, 0);
  assert.deepEqual(db.prepare('SELECT id,file FROM images ORDER BY id').all(), storedImages);
});

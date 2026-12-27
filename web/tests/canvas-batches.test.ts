import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasBatchSummary, legacyCanvasBatch, recoverCanvasBatch, reserveCanvasBatchLayout } from '../src/canvas-batches.ts';
import type { CanvasData, CanvasNode, ImageItem, TaskItem } from '../src/types.ts';
import type { GenerationBatch, GenerationChannel } from '../src/generation-channels.ts';

const image = (id: number) => ({ id, file: `${id}.png`, url: `/files/out/${id}.png`, thumb: `/files/thumb/${id}.png`, prompt: `Image ${id}`, model: 'Image Model', width: 1024, height: 1024 } as ImageItem);
const task = (id: string, images: ImageItem[], status = 'succeeded') => ({ id, images, imageIds: images.map(img => img.id), status, params: { n: 1 }, refs: [], prompt: 'Test', negativePrompt: '', modelId: 'm', modelName: 'Model', providerId: 'p', createdAt: '' } as TaskItem);
const channel = (id: string): GenerationChannel => ({ id, modelId: 'm', providerId: 'p', params: { n: 1 }, promptOnly: false });
const prompt = (): CanvasNode => ({ id: 'prompt', type: 'prompt', x: 100, y: 100, w: 350, h: 300, z: 1 });
const data = (): CanvasData => ({ viewport: { x: 0, y: 0, zoom: 1 }, nodes: [prompt()], groups: [], edges: [] });
function batch(id = 'batch'): GenerationBatch {
  return { id, submissionKey: id, status: 'succeeded', createdAt: '', counts: {}, total: 2, finished: 2, plannedImages: 2,
    input: { prompt: 'Test', source: 'canvas', meta: { canvasId: 'canvas', promptNodeId: 'prompt', canvasBatchLayout: { x: 540, y: 100, height: 520 } }, channels: [channel('a'), channel('b')] },
    items: ['a', 'b'].map((channelId, position) => ({ id: channelId, channelId, position, taskId: `task-${channelId}`, attempt: 1, input: { channelId, modelId: 'm', providerId: 'p', endpointId: '', upstreamModel: '', modelName: 'Model', providerName: 'Provider', prompt: 'Test', negativePrompt: '', params: { n: 1 }, refs: [], promptOnly: false, source: 'canvas', meta: {} }, task: task(`task-${channelId}`, [image(position + 1)]), history: [] })) };
}

test('reverse-order arrivals fill their reserved channel slots, not arrival-order positions', () => {
  const pending = batch(); pending.items[0].task = task('task-a', [], 'running');
  const first = recoverCanvasBatch('canvas', data(), pending);
  assert.equal(first.added, 1); assert.equal(first.data.nodes[1].imageId, 2); assert.equal(first.data.nodes[1].x, 830);
  const completed = recoverCanvasBatch('canvas', first.data, batch());
  assert.equal(completed.added, 1); assert.equal(completed.data.nodes.find(node => node.imageId === 1)!.x, 540);
  assert.equal(completed.data.nodes.find(node => node.imageId === 2)!.x, 830);
});
test('repeated recovery is idempotent and preserves user-moved nodes', () => {
  const first = recoverCanvasBatch('canvas', data(), batch());
  first.data.nodes[1].x = 999;
  const repeated = recoverCanvasBatch('canvas', first.data, batch());
  assert.equal(repeated.changed, false); assert.equal(repeated.added, 0);
  assert.equal(repeated.data.nodes[1].x, 999); assert.equal(repeated.data.edges!.length, 2);
});
test('wrong canvas and deleted source nodes never receive restored results', () => {
  assert.equal(recoverCanvasBatch('other-canvas', data(), batch()).changed, false);
  const empty = { ...data(), nodes: [] };
  assert.equal(recoverCanvasBatch('canvas', empty, batch()).changed, false);
});
test('recovery reads persisted submission geometry when the prompt moved or batch ids were not saved', () => {
  const d = data(); d.nodes[0].x = 2000;
  const recovered = recoverCanvasBatch('canvas', d, batch());
  assert.equal(recovered.data.nodes[1].x, 540);
  assert.deepEqual(recovered.data.nodes[0].generationBatchIds, ['batch']);
});
test('later batch reserves space after the prior batch and dismissed results stay deleted', () => {
  const first = recoverCanvasBatch('canvas', data(), batch());
  const p = first.data.nodes[0];
  const next = reserveCanvasBatchLayout(p, [channel('c')]);
  assert.equal(next.y, 620);
  const second = batch('second'); second.input.meta!.canvasBatchLayout = next;
  second.items[0].task = task('second-a', [image(3)]); second.items[1].task = task('second-b', [image(4)]);
  const combined = recoverCanvasBatch('canvas', first.data, second);
  assert.equal(combined.data.nodes.find(node => node.imageId === 3)!.y, 620);
  const removed = { ...combined.data, nodes: combined.data.nodes.filter(node => node.imageId !== 3) };
  removed.nodes[0].generationDismissedImageIds = [3];
  assert.equal(recoverCanvasBatch('canvas', removed, second).added, 0);
});
test('unexpected extra images use overflow columns rather than overlap the next batch rows', () => {
  const b = batch(); b.items[0].task = task('task-a', [image(1), image(3)]);
  const recovered = recoverCanvasBatch('canvas', data(), b);
  assert.equal(recovered.data.nodes.find(node => node.imageId === 3)!.x, 1120);
  assert.equal(recovered.data.nodes.find(node => node.imageId === 3)!.y, 100);
});
test('legacy single task remains restorable and summary separates active, failed and canceled channels', () => {
  const old = legacyCanvasBatch('canvas', prompt(), task('old', [image(9)]));
  assert.equal(recoverCanvasBatch('canvas', data(), old).added, 1);
  const b = batch(); b.items[0].task = task('task-a', [], 'failed'); b.items[1].task = task('task-b', [], 'running');
  const summary = canvasBatchSummary(b);
  assert.equal(summary.active, 1); assert.equal(summary.counts.failed, 1); assert.match(summary.message, /生成中/);
});

test('lost submission response followed by another batch preserves both slots when recovered later', () => {
  const d = data(); const first = batch('first');
  const firstLayout = reserveCanvasBatchLayout(d.nodes[0], first.input.channels);
  d.nodes[0].pendingGenerationSubmissions = [{ submissionKey: first.submissionKey, fingerprint: 'first-input', layout: firstLayout, createdAt: '' }];
  first.input.meta!.canvasBatchLayout = firstLayout;
  // The first request was accepted, but its HTTP response and SSE are both unavailable.
  const second = batch('second'); second.items[0].task = task('second-a', [image(3)]); second.items[1].task = task('second-b', [image(4)]);
  const secondLayout = reserveCanvasBatchLayout(d.nodes[0], second.input.channels);
  assert.equal(secondLayout.y, firstLayout.y + firstLayout.height);
  second.input.meta!.canvasBatchLayout = secondLayout;
  let recovered = recoverCanvasBatch('canvas', d, second).data;
  assert.equal(recovered.nodes[0].pendingGenerationSubmissions!.length, 1);
  recovered = recoverCanvasBatch('canvas', recovered, first).data;
  assert.equal(recovered.nodes.find(node => node.imageId === 1)!.y, 100);
  assert.equal(recovered.nodes.find(node => node.imageId === 3)!.y, 620);
  assert.equal(recovered.nodes[0].pendingGenerationSubmissions!.length, 0);
});

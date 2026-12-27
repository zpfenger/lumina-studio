import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelFromEntry, channelEntryOptions, channelEntry, validateGenerationChannel, canvasBatchSlot, plannedChannelImages, newChannelId, newSubmissionKey, syncBatchTasks, type GenerationBatch } from '../src/generation-channels.ts';
import type { Model, Provider } from '../src/types.ts';

const model: Model = { id: 'm', name: 'Image', description: '', tag: '', group: '', enabled: true, sort: 0, createdAt: '', caps: { sizes: [{ value: '1024x1024', label: 'Square' }], maxCount: 2, edit: true, maxRefs: 2, formats: ['png'] }, endpoints: [
  { id: 'e1', modelId: 'm', providerId: 'p', upstreamModel: 'first', priority: 2, enabled: true },
  { id: 'e2', modelId: 'm', providerId: 'p', upstreamModel: 'second', priority: 1, enabled: true },
] };
const provider: Provider = { id: 'p', name: 'Provider', baseUrl: '', apiPath: '', keyMasked: '', hasKey: true, enabled: true, concurrency: 1, useProxy: false, options: {}, note: '', sort: 0, createdAt: '', updatedAt: '' };

test('channel selector represents each exact endpoint and preserves explicitly selected lower priority endpoint', () => {
  const options = channelEntryOptions([model], [provider]);
  assert.equal(options[0].children.length, 2);
  const channel = channelFromEntry('m::p::e1', [model], [provider], {}, 'channel-one');
  assert.equal(channel.endpointId, 'e1'); assert.equal(channelEntry(channel, [model]), 'm::p::e1');
  assert.equal(channelFromEntry('m::p', [model], [provider]).endpointId, 'e2');
});
test('copying a channel creates separate params and does not silently clamp an unsupported image count', () => {
  const original = { n: 7, format: 'png' };
  const channel = channelFromEntry('m::p::e1', [model], [provider], original);
  assert.equal(channel.params.n, 7);
  assert.ok(validateGenerationChannel(channel, [model], [provider]).some(error => error.includes('张数')));
  channel.params.n = 2; assert.equal(original.n, 7);
});
test('references require explicit prompt-only opt out and required-reference models cannot opt out', () => {
  const textModel = { ...model, caps: { ...model.caps, edit: false } };
  const channel = channelFromEntry('m::p::e1', [textModel], [provider]);
  const refs = [{ kind: 'ref' as const, file: 'a.png', url: '/files/refs/a.png' }];
  assert.ok(validateGenerationChannel(channel, [textModel], [provider], refs).length);
  channel.promptOnly = true; assert.equal(validateGenerationChannel(channel, [textModel], [provider], refs).length, 0);
  const editModel = { ...model, caps: { ...model.caps, requireRefs: true } };
  assert.ok(validateGenerationChannel(channel, [editModel], [provider], refs).some(error => error.includes('至少')));
});
test('Comfy channels use capability defaults and normal channels exclude local-only resolution fields', () => {
  const local = { ...provider, hasKey: false, options: { type: 'comfyui' as const } };
  const m = { ...model, caps: { ...model.caps, comfyResolution: { defaultAspectRatio: '16:9', defaultMegapixels: 4 } } };
  const channel = channelFromEntry('m::p::e1', [m], [local], { n: 1, size: '1024x1024' });
  assert.equal(channel.params.size, undefined); assert.equal(channel.params.aspectRatio, '16:9');
  assert.equal(validateGenerationChannel(channel, [m], [local]).length, 0);
  channel.params.megapixels = 20; assert.ok(validateGenerationChannel(channel, [m], [local]).length);
  const normal = channelFromEntry('m::p::e1', [model], [provider], channel.params);
  assert.equal(normal.params.aspectRatio, undefined); assert.equal(normal.params.megapixels, undefined);
});
test('result slots do not depend on order of arrival and total count sums channels', () => {
  assert.deepEqual(canvasBatchSlot({ x: 400, y: 100 }, 2, 1), { x: 980, y: 540 });
  const a = channelFromEntry('m::p::e1', [model], [provider], { n: 1 });
  const b = channelFromEntry('m::p::e2', [model], [provider], { n: 2 });
  assert.equal(plannedChannelImages([a, b]), 3);
});
test('channel and submission IDs work on LAN browsers without randomUUID or crypto', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (bytes: Uint8Array) => { bytes.set(Array.from({ length: bytes.length }, (_value, i) => i + 1)); return bytes; } } });
    assert.match(newChannelId(), /^ch_010203/); assert.match(newSubmissionKey(), /^submit_010203/);
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    assert.match(newChannelId(), /^ch_/); assert.notEqual(newSubmissionKey(), newSubmissionKey());
  } finally { if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor); else delete (globalThis as any).crypto; }
});
test('stale task lists cannot regress completed results or a newer retry returned by the batch API', () => {
  const finished = { id: 't', status: 'succeeded', createdAt: '2026-01-01', images: [] } as any;
  const batch = { items: [{ taskId: 't', task: finished }] } as GenerationBatch;
  assert.equal(syncBatchTasks(batch, [{ ...finished, status: 'running' }]).items[0].task!.status, 'succeeded');
  const retry = { ...finished, status: 'queued', createdAt: '2026-01-02' };
  assert.equal(syncBatchTasks({ ...batch, items: [{ ...batch.items[0], task: retry }] }, [{ ...finished, status: 'failed' }]).items[0].task!.status, 'queued');
});

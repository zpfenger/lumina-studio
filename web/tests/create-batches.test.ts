import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeCreationPromptEdit, creationBatchImages, creationReferenceCapabilities, validateCreationRetryEntry, mergeCreationBatchRecords, prepareCreationSubmission, primaryCreationChannel, resolveCreationEntry, resolveCreationSubmission, undoCreationPromptEdit, ungroupedCreationTasks } from '../src/create-batches.ts';
import { validateGenerationChannel, type GenerationBatch, type GenerationChannel } from '../src/generation-channels.ts';
import type { Model, Provider, TaskItem } from '../src/types.ts';

const model = (id: string, edit: boolean, maxRefs = 1): Model => ({ id, name: id, description: '', tag: '', group: '', enabled: true, sort: 0, createdAt: '', caps: { sizes: [{ value: '1024x1024', label: 'Square' }], maxCount: 1, edit, maxRefs }, endpoints: [{ id: `${id}-endpoint`, modelId: id, providerId: 'p', enabled: true, upstreamModel: id, priority: 1 }] });
const provider: Provider = { id: 'p', name: 'Provider', baseUrl: '', apiPath: '', keyMasked: '', hasKey: true, enabled: true, concurrency: 1, useProxy: false, options: {}, note: '', sort: 0, createdAt: '', updatedAt: '' };
const channel = (id: string): GenerationChannel => ({ id, modelId: id, providerId: 'p', endpointId: `${id}-endpoint`, params: { n: 1, size: '1024x1024' }, promptOnly: false });
test('an editing secondary channel enables reference input even when primary is text-only', () => {
  const models = [model('text', false), model('edit', true, 4)]; const channels = [channel('text'), channel('edit')];
  const capabilities = creationReferenceCapabilities(channels, models);
  assert.equal(capabilities.canUseRefs, true); assert.equal(capabilities.maxRefs, 4);
  const refs = [{ kind: 'ref' as const, file: 'a.png', url: '/files/refs/a.png' }];
  assert.ok(validateGenerationChannel(channels[0], models, [provider], refs).length);
  channels[0].promptOnly = true;
  assert.equal(validateGenerationChannel(channels[0], models, [provider], refs).length, 0);
  assert.equal(validateGenerationChannel(channels[1], models, [provider], refs).length, 0);
});
test('live primary controls remain exact and invalid counts are validated rather than clamped', () => {
  const m = model('text', false); const params = { n: 4, size: '1024x1024', seed: 42 };
  const primary = primaryCreationChannel('text::p::text-endpoint', params, true, [m], [provider]);
  assert.equal(primary.params.n, 4); assert.equal(primary.params.seed, 42); assert.equal(primary.endpointId, 'text-endpoint');
  assert.ok(validateGenerationChannel(primary, [m], [provider]).some(error => error.includes('张数')));
  primary.params.n = 1; assert.equal(params.n, 4);
});
test('uncertain network requests recover the same key after reload; edited input and explicit repeat use new keys', () => {
  const request = { prompt: 'First', negativePrompt: '', refs: [], projectId: null, channels: [channel('text')], source: 'create' as const };
  let keys = 0; const next = () => `key-${++keys}`;
  const first = prepareCreationSubmission(request, [], false, next);
  const saved = JSON.parse(JSON.stringify([first]));
  assert.equal(prepareCreationSubmission({ ...request }, saved, false, next).submissionKey, first.submissionKey);
  assert.notEqual(prepareCreationSubmission({ ...request, prompt: 'Edited' }, saved, false, next).submissionKey, first.submissionKey);
  assert.notEqual(prepareCreationSubmission(request, saved, true, next).submissionKey, first.submissionKey);
  request.channels[0].params.n = 7; assert.equal(first.body.channels[0].params.n, 1);
});
test('resolved submissions clear only their key and grouped attempts leave old standalone tasks visible', () => {
  const pending = [{ submissionKey: 'one' }, { submissionKey: 'two' }] as any;
  const batch = { submissionKey: 'one', items: [{ taskId: 'latest', history: [{ taskId: 'previous' }] }] } as GenerationBatch;
  assert.deepEqual(resolveCreationSubmission(pending, batch).map(item => item.submissionKey), ['two']);
  const tasks = ['latest', 'previous', 'old-standalone', 'canvas-task'].map(id => ({ id })) as TaskItem[];
  assert.deepEqual(ungroupedCreationTasks(tasks, [batch]).map(task => task.id), ['old-standalone', 'canvas-task']);
});
test('images keep successful earlier attempts while deduplicating live task results', () => {
  const first = { id: 1 }, second = { id: 2 }, standalone = { id: 3 };
  const batch = { items: [{ task: { images: [second] }, history: [{ task: { images: [first] } }] }] } as unknown as GenerationBatch;
  const tasks = [{ images: [second, standalone] }] as TaskItem[];
  assert.deepEqual(creationBatchImages([batch], tasks).map(image => image.id), [2, 1, 3]);
});
test('request fingerprint is stable when object key insertion order differs', () => {
  const request = { prompt: 'same', negativePrompt: '', refs: [], projectId: null, channels: [channel('text')], source: 'create' as const };
  const first = prepareCreationSubmission(request, [], false, () => 'first');
  const reordered = { ...request, channels: [{ ...request.channels[0], params: { size: '1024x1024', n: 1 } }] };
  assert.equal(prepareCreationSubmission(reordered, [first], false, () => 'second').submissionKey, 'first');
});
test('legacy model/provider handoffs preserve the requested provider and exact endpoints remain selectable', () => {
  const entries = ['m::other::first', 'm::wanted::primary', 'm::wanted::secondary'];
  assert.equal(resolveCreationEntry(entries, 'm', 'wanted'), 'm::wanted::primary');
  assert.equal(resolveCreationEntry(entries, 'm', 'wanted', 'secondary'), 'm::wanted::secondary');
  assert.equal(resolveCreationEntry(entries, 'm', 'removed'), 'm::other::first');
});
test('late batch polls cannot regress retries, cancellations or successful channel results', () => {
  const item = (attempt: number, status: string) => ({ channelId: 'channel', taskId: `task-${attempt}`, attempt, input: { params: { n: 1 } }, task: { id: `task-${attempt}`, status }, history: attempt === 2 ? [{ taskId: 'task-1', attempt: 1 }] : [] });
  const batch = (attempt: number, status: string) => ({ id: 'batch', createdAt: '2026-12-27', items: [item(attempt, status)] }) as unknown as GenerationBatch;
  assert.equal(mergeCreationBatchRecords([batch(2, 'queued')], [batch(1, 'failed')])[0].items[0].attempt, 2);
  assert.equal(mergeCreationBatchRecords([batch(2, 'canceled')], [batch(2, 'running')])[0].items[0].task!.status, 'canceled');
  assert.equal(mergeCreationBatchRecords([batch(2, 'succeeded')], [batch(2, 'failed')])[0].items[0].task!.status, 'succeeded');
  assert.equal(mergeCreationBatchRecords([batch(1, 'failed')], [batch(2, 'queued')])[0].items[0].attempt, 2);
});
test('retry requires the explicit enabled endpoint and never falls back from a disabled or removed entry', () => {
  const m = model('text', false);
  m.endpoints.push({ ...m.endpoints[0], id: 'disabled', enabled: false });
  assert.throws(() => validateCreationRetryEntry('text::p::disabled', [m], [provider]), /入口不可用/);
  assert.throws(() => validateCreationRetryEntry('text::p::removed', [m], [provider]), /入口不可用/);
  assert.equal(validateCreationRetryEntry('text::p::text-endpoint', [m], [provider]), 'text::p::text-endpoint');
});
test('one-click prompt edits replace unchanged input and undo restores the exact original text', () => {
  const original = '  subject\nwith details  ';
  const completed = completeCreationPromptEdit(original, original, 'optimized subject');
  assert.equal(completed.prompt, 'optimized subject');
  assert.equal(completed.applied, true); assert.equal(completed.candidate, null);
  assert.equal(undoCreationPromptEdit(completed.prompt, completed.undo), original);
  assert.equal(undoCreationPromptEdit('new user edits', completed.undo), 'new user edits');
});
test('late optimization or template results preserve edited input and remain available for explicit application', () => {
  const completed = completeCreationPromptEdit('user added new details', 'original subject', 'optimized original');
  assert.equal(completed.applied, false); assert.equal(completed.prompt, 'user added new details');
  assert.deepEqual(completed.candidate, { original: 'original subject', result: 'optimized original' });
  assert.equal(completed.undo, null);
  assert.equal(completeCreationPromptEdit('original', 'original', 'result', true).applied, false);
});
test('deleting batch records does not let an older poll or stale task list resurrect those records', () => {
  const batch = { id: 'deleted', createdAt: '', items: [{ channelId: 'ch', taskId: 'task', attempt: 1, history: [] }] } as unknown as GenerationBatch;
  assert.deepEqual(mergeCreationBatchRecords([batch], [batch], new Set(['deleted'])), []);
  assert.deepEqual(ungroupedCreationTasks([{ id: 'task' }] as TaskItem[], [], new Set(['task'])), []);
});

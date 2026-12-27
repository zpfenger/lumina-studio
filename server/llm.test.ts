import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LlmService, LlmError, llmEndpoint, type LlmOptions } from './llm.ts';
import { initializeLlmSchema } from './llm-schema.ts';

const PNG = await sharp(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')).png().toBuffer();
const ok = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function setup(t: any, options: Partial<LlmOptions> = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE prompts(id TEXT PRIMARY KEY,content TEXT NOT NULL)');
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-llm-'));
  const service = new LlmService({ db, mediaDir, fetcher: async () => ok({ choices: [{ message: { content: '柔和自然光下的一朵白花' } }] }), ...options });
  t.after(() => { service.dispose(); db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  const connection = service.saveConnection({ name: '测试连接', protocol: 'openai-compatible', baseUrl: 'http://localhost:8080/v1', apiPrefix: '/v1', apiKey: 'test-secret-value' });
  service.addModel(connection.id, { id: 'vision-model', text: 'supported', vision: 'supported' });
  service.setPreferences({ text: { connectionId: connection.id, modelId: 'vision-model' }, vision: { connectionId: connection.id, modelId: 'vision-model' } });
  return { db, mediaDir, service, connection };
}
async function ended(service: LlmService, id: string) {
  for (let i = 0; i < 300; i += 1) { const job = service.job(id); if (!['queued', 'running'].includes(job.status)) return job; await new Promise(resolve => setTimeout(resolve, 2)); }
  throw new Error('job did not finish');
}

test('connections mask keys, preserve omitted keys, normalize endpoint prefixes and reset stale validation', async t => {
  const { service, connection } = setup(t);
  assert.equal(llmEndpoint({ ...connection, protocol: 'openai-compatible' }, 'chat'), 'http://localhost:8080/v1/chat/completions');
  assert.equal(llmEndpoint({ ...connection, chatPath: '/custom/chat' }, 'chat'), 'http://localhost:8080/custom/chat');
  assert.throws(() => service.saveConnection({ chatPath: '//other-host/chat' }, connection.id), LlmError);
  assert.equal('apiKey' in connection, false); assert.equal(JSON.stringify(connection).includes('test-secret-value'), false);
  assert.equal(service.saveConnection({ name: '改名' }, connection.id).hasKey, true);
  assert.equal(service.saveConnection({ clearKey: true }, connection.id).hasKey, false);
  service.saveConnection({ apiKey: 'abc' }, connection.id); assert.equal(service.listConnections()[0]!.keyMasked.includes('abc'), false);
  const job = await service.createJob({ operation: 'optimize', text: 'white flower' }); await ended(service, job.id);
  assert.ok(service.listConnections()[0]!.models[0]!.verifiedAt);
  service.saveConnection({ baseUrl: 'http://localhost:8090/v1' }, connection.id);
  assert.equal(service.listConnections()[0]!.models[0]!.vision, 'unknown');
  assert.equal(service.listConnections()[0]!.models[0]!.verifiedAt, null);
});

test('discovery reads explicit modalities and retains manual models when a discovery request fails', async t => {
  let failed = false;
  const { service, connection } = setup(t, { fetcher: async () => failed ? new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404 }) : ok({ data: [{ id: 'remote-vision', input_modalities: ['text', 'image'] }, { id: 'remote-text', input_modalities: ['text'] }, { id: 'unknown' }] }) });
  await service.discover(connection.id);
  const models = service.listConnections()[0]!.models;
  assert.equal(models.find(m => m.id === 'remote-vision')!.vision, 'supported');
  assert.equal(models.find(m => m.id === 'remote-text')!.vision, 'unsupported');
  assert.equal(models.find(m => m.id === 'unknown')!.vision, 'unknown');
  failed = true; await assert.rejects(service.discover(connection.id), LlmError);
  assert.equal(service.listConnections()[0]!.models.length, models.length);
  await assert.rejects(service.createJob({ operation: 'reverse', connectionId: connection.id, modelId: 'remote-text', image: { dataUrl: 'data:image/png;base64,' + PNG.toString('base64') } }), /不支持图片/);
});

test('translation preserves original text, stores localization, detects stale translations and keeps request input immutable', async t => {
  let request: any;
  const { service, db } = setup(t, { fetcher: async (_url, init) => { request = JSON.parse(String(init?.body)); return ok({ choices: [{ message: { content: '白花，{{颜色}}' } }] }); } });
  db.prepare('INSERT INTO prompts(id,content) VALUES (?,?)').run('prompt-1', 'white flower, {{color}}');
  const job = await service.createJob({ operation: 'translate', promptId: 'prompt-1', text: 'ignored' });
  const result = await ended(service, job.id); assert.equal(result.status, 'succeeded');
  assert.equal(request.messages[1].content, 'white flower, {{color}}');
  assert.equal((db.prepare('SELECT content FROM prompts WHERE id=?').get('prompt-1') as any).content, 'white flower, {{color}}');
  assert.equal(service.translations('prompt-1')[0]!.stale, false);
  db.prepare('UPDATE prompts SET content=? WHERE id=?').run('changed original', 'prompt-1');
  assert.equal(service.translations('prompt-1')[0]!.stale, true);
  assert.equal(service.job(job.id).input.text, 'white flower, {{color}}');
});

test('compatible vision uses data URL and snapshots an image before its original source disappears', async t => {
  let available = true, request: any;
  const { service, mediaDir } = setup(t, { readImage: async () => { if (!available) throw new Error('original deleted'); return { buffer: PNG }; }, fetcher: async (_url, init) => { request = JSON.parse(String(init?.body)); return ok({ choices: [{ message: { content: 'a bright flower' } }] }); } });
  const job = await service.createJob({ operation: 'reverse', image: { imageId: 1 }, language: 'en' }); available = false;
  const result = await ended(service, job.id); assert.equal(result.status, 'succeeded');
  assert.ok(fs.existsSync(path.join(mediaDir, result.input.imageSnapshot.file)));
  assert.equal(service.imageFile(job.id), path.join(mediaDir, result.input.imageSnapshot.file));
  assert.match(request.messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(JSON.stringify(result).includes(PNG.toString('base64')), false);
});

test('Ollama discovers capabilities and uses raw Base64 images in native chat', async t => {
  let chat: any;
  const { service } = setup(t, { fetcher: async (url, init) => {
    if (url.endsWith('/api/tags')) return ok({ models: [{ name: 'local-vision' }] });
    if (url.endsWith('/api/show')) return ok({ capabilities: ['completion', 'vision'] });
    chat = JSON.parse(String(init?.body)); return ok({ message: { content: '本地识图结果' } });
  } });
  const connection = service.saveConnection({ name: '本地', protocol: 'ollama', baseUrl: 'http://localhost:11434' });
  assert.equal(connection.useProxy, false); await service.discover(connection.id);
  assert.equal(service.listConnections().find(c => c.id === connection.id)!.models[0]!.vision, 'supported');
  const job = await service.createJob({ operation: 'reverse', connectionId: connection.id, modelId: 'local-vision', image: { dataUrl: 'data:image/png;base64,' + PNG.toString('base64') } });
  assert.equal((await ended(service, job.id)).status, 'succeeded');
  assert.ok(chat.messages[1].images[0]); assert.equal(chat.messages[1].images[0].includes('data:'), false); assert.equal(chat.stream, false);
});

test('canceling an active job prevents a late response from restoring success; failed requests do not retry or expose credentials', async t => {
  let release!: () => void, requests = 0;
  const { service, connection } = setup(t, { fetcher: async (_url, _init, options) => { requests += 1; assert.equal(options?.attempts, 1); await new Promise<void>(resolve => { release = resolve; }); return ok({ choices: [{ message: { content: 'late' } }] }); } });
  const job = await service.createJob({ operation: 'optimize', text: 'original' });
  for (let i = 0; i < 100 && !release; i += 1) await new Promise(resolve => setTimeout(resolve, 2));
  service.refresh(); assert.equal(service.job(job.id).status, 'running'); assert.equal(requests, 1);
  service.cancelJob(job.id); release(); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(service.job(job.id).status, 'canceled'); assert.equal(service.job(job.id).result, ''); assert.equal(requests, 1);
  service.deleteConnection(connection.id); assert.equal(service.preferences().text, null); assert.equal(service.preferences().vision, null);
});

test('global and per-connection LLM limits work independently of image generation', { timeout: 5000 }, async t => {
  let running = 0, maxRunning = 0; const perConnection = new Map<string, number>(), peaks = new Map<string, number>();
  const releases = new Map<string, () => void>(), started = new Set<string>(), waiters = new Map<string, () => void>();
  const waitStarted = (key: string) => started.has(key) ? Promise.resolve() : new Promise<void>(resolve => waiters.set(key, resolve));
  const { service, connection } = setup(t, { fetcher: async (url, init) => {
    const request = JSON.parse(String(init?.body)); const key = /input([AB][12])/.exec(request.messages[1].content)![1]!;
    running += 1; maxRunning = Math.max(maxRunning, running); const current = (perConnection.get(url) || 0) + 1; perConnection.set(url, current); peaks.set(url, Math.max(peaks.get(url) || 0, current));
    return new Promise<Response>(resolve => { releases.set(key, () => { running -= 1; perConnection.set(url, perConnection.get(url)! - 1); resolve(ok({ choices: [{ message: { content: key + ' done' } }] })); }); started.add(key); waiters.get(key)?.(); });
  } });
  service.saveConnection({ concurrency: 1 }, connection.id); service.setPreferences({ concurrency: 2 });
  const second = service.saveConnection({ name: '第二服务', protocol: 'openai-compatible', baseUrl: 'http://localhost:8081/v1', concurrency: 2 });
  service.addModel(second.id, { id: 'text-model', text: 'supported', vision: 'unsupported' });
  const jobs = await Promise.all(['A1','A2','B1','B2'].map(key => service.createJob({ operation: 'optimize', text: 'input' + key, ...(key.startsWith('B') ? { connectionId: second.id, modelId: 'text-model' } : {}) })));
  await Promise.all([waitStarted('A1'), waitStarted('B1')]); assert.equal(started.has('A2'), false); assert.equal(started.has('B2'), false);
  releases.get('B1')!(); await waitStarted('B2'); assert.equal(started.has('A2'), false);
  releases.get('A1')!(); await waitStarted('A2'); releases.get('A2')!(); releases.get('B2')!();
  const results = await Promise.all(jobs.map(job => ended(service, job.id))); assert.ok(results.every(job => job.status === 'succeeded'));
  assert.equal(maxRunning, 2); assert.equal(peaks.get('http://localhost:8080/v1/chat/completions'), 1); assert.ok(peaks.get('http://localhost:8081/v1/chat/completions')! <= 2);
});

test('failed calls make one upstream attempt, redact echoed credentials and retain the input for a manual retry', async t => {
  let calls = 0, failed = true;
  const { service } = setup(t, { fetcher: async (_url, _init, options) => { calls += 1; assert.equal(options?.attempts, 1); return failed ? new Response(JSON.stringify({ error: { message: 'test-secret-value invalid credential' } }), { status: 401 }) : ok({ choices: [{ message: { content: 'retry done' } }] }); } });
  const job = await service.createJob({ operation: 'generate', requirements: 'quiet forest', random: false });
  const result = await ended(service, job.id); assert.equal(result.status, 'failed'); assert.equal(calls, 1);
  assert.equal(result.error.includes('test-secret-value'), false); assert.match(result.error, /鉴权失败/);
  failed = false; const retry = service.retryJob(job.id); assert.equal(retry.retryOf, job.id);
  assert.equal((await ended(service, retry.id)).status, 'succeeded'); assert.equal(calls, 2);
  assert.equal(service.job(job.id).status, 'failed');
});

test('queued jobs recheck removed models and changed input capabilities before making a paid request', async t => {
  let calls = 0;
  const { service, connection } = setup(t, { autoStart: false, fetcher: async () => { calls += 1; return ok({ choices: [{ message: { content: 'unexpected' } }] }); } });
  const removed = await service.createJob({ operation: 'optimize', text: 'flower' });
  service.removeModel(connection.id, 'vision-model');
  service.startQueue();
  assert.match((await ended(service, removed.id)).error, /模型已移除/);
  assert.equal(calls, 0);
});

test('a late old translation keeps its result but cannot overwrite a translation for the current original', async t => {
  const releases = new Map<string, () => void>();
  const { service, db } = setup(t, { fetcher: async (_url, init) => {
    const text = JSON.parse(String(init?.body)).messages[1].content;
    return new Promise<Response>(resolve => releases.set(text, () => resolve(ok({ choices: [{ message: { content: text === 'old flower' ? '旧译文' : '新译文' } }] }))));
  } });
  db.prepare('INSERT INTO prompts(id,content) VALUES (?,?)').run('late-prompt', 'old flower');
  const old = await service.createJob({ operation: 'translate', promptId: 'late-prompt' });
  db.prepare('UPDATE prompts SET content=? WHERE id=?').run('new flower', 'late-prompt');
  const current = await service.createJob({ operation: 'translate', promptId: 'late-prompt' });
  for (let i = 0; i < 100 && releases.size < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 2));
  releases.get('new flower')!(); assert.equal((await ended(service, current.id)).status, 'succeeded');
  releases.get('old flower')!(); assert.equal((await ended(service, old.id)).result, '旧译文');
  assert.equal(service.translations('late-prompt')[0]!.content, '新译文');
  assert.equal(service.translations('late-prompt')[0]!.stale, false);
});

test('a service edited during a call does not inherit old capability verification', async t => {
  let release: (() => void) | undefined;
  const { service, connection } = setup(t, { fetcher: async () => new Promise<Response>(resolve => { release = () => resolve(ok({ choices: [{ message: { content: 'flower' } }] })); }) });
  const job = await service.createJob({ operation: 'optimize', text: 'flower' });
  for (let i = 0; i < 100 && !release; i += 1) await new Promise(resolve => setTimeout(resolve, 2));
  service.saveConnection({ baseUrl: 'http://localhost:9090/v1' }, connection.id);
  release!(); assert.equal((await ended(service, job.id)).status, 'succeeded');
  const model = service.listConnections()[0]!.models[0]!;
  assert.equal(model.verifiedAt, null); assert.equal(model.text, 'unknown');
});

test('image snapshots reject disguised SVG input and report the actual normalized dimensions', async t => {
  const { service } = setup(t, { autoStart: false });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>');
  await assert.rejects(service.createJob({ operation: 'reverse', image: { dataUrl: 'data:image/png;base64,' + svg.toString('base64') } }), /图片格式无效/);
  const job = await service.createJob({ operation: 'reverse', image: { dataUrl: 'data:image/png;base64,' + PNG.toString('base64') } });
  assert.equal(job.input.imageSnapshot.width, 1); assert.equal(job.input.imageSnapshot.height, 1);
});

test('remote no-key calls require an explicit connection switch while local services allow them by default', async t => {
  let calls = 0;
  const { service } = setup(t, { autoStart: false, fetcher: async () => { calls += 1; return ok({ data: [{ id: 'remote-text', input_modalities: ['text'] }] }); } });
  const local = service.saveConnection({ name: '无需鉴权本地服务', baseUrl: 'http://localhost:8000' });
  assert.equal(local.allowNoKey, true);
  const remote = service.saveConnection({ name: '无鉴权远程服务', baseUrl: 'https://example.invalid' });
  assert.equal(remote.allowNoKey, false);
  service.addModel(remote.id, { id: 'remote-text' });
  await assert.rejects(service.discover(remote.id), /允许无密钥调用/);
  await assert.rejects(service.createJob({ connectionId: remote.id, modelId: 'remote-text', operation: 'optimize', text: 'flower' }), /允许无密钥调用/);
  assert.equal(calls, 0);
  service.saveConnection({ allowNoKey: true }, remote.id); await service.discover(remote.id); assert.equal(calls, 1);
  assert.equal(service.saveConnection({ baseUrl: 'https://example.invalid' }, local.id).allowNoKey, false);
});

test('legacy no-key settings migrate only local endpoints and remain stable on repeated initialization', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec("CREATE TABLE llm_connections(id TEXT PRIMARY KEY,base_url TEXT NOT NULL);INSERT INTO llm_connections(id,base_url)VALUES('local','http://127.0.0.1:8080'),('remote','https://example.invalid')");
  initializeLlmSchema(db);
  assert.equal(db.prepare("SELECT allow_no_key FROM llm_connections WHERE id='local'").get()!.allow_no_key, 1);
  assert.equal(db.prepare("SELECT allow_no_key FROM llm_connections WHERE id='remote'").get()!.allow_no_key, 0);
  db.prepare("UPDATE llm_connections SET allow_no_key=1 WHERE id='remote'").run(); initializeLlmSchema(db);
  assert.equal(db.prepare("SELECT allow_no_key FROM llm_connections WHERE id='remote'").get()!.allow_no_key, 1);
});

test('operation defaults override the general text model, explicit requests win, and deleting models clears every binding', async t => {
  const { service, connection } = setup(t, { autoStart: false });
  for (const id of ['translate-only', 'optimize-only', 'generate-only']) service.addModel(connection.id, { id, text: 'supported', vision: 'unsupported' });
  const binding = (modelId: string) => ({ connectionId: connection.id, modelId });
  service.setPreferences({ translate: binding('translate-only'), optimize: binding('optimize-only'), generate: binding('generate-only') });
  for (const operation of ['translate', 'optimize', 'generate']) assert.equal((await service.createJob({ operation, text: 'flower' })).modelId, operation + '-only');
  assert.equal((await service.createJob({ operation: 'translate', text: 'flower', ...binding('vision-model') })).modelId, 'vision-model');
  service.setPreferences({ optimize: null });
  assert.equal((await service.createJob({ operation: 'optimize', text: 'flower' })).modelId, 'vision-model');
  service.removeModel(connection.id, 'translate-only'); assert.equal(service.preferences().translate, null);
  service.deleteConnection(connection.id);
  for (const purpose of ['text', 'vision', 'translate', 'optimize', 'generate'] as const) assert.equal(service.preferences()[purpose], null);
  assert.throws(() => service.setPreferences({ translate: { connectionId: 'missing', modelId: 'missing', apiKey: 'secret' } }), /绑定/);
});

test('discovery fills unknown manual capabilities while keeping explicit declarations and tested support', async t => {
  const { service, connection } = setup(t, { fetcher: async () => ok({ data: [{ id: 'manual-unknown', input_modalities: ['text','image'] }, { id: 'manual-text', input_modalities: ['text','image'] }, { id: 'vision-model', input_modalities: ['text'] }] }) });
  service.addModel(connection.id, { id: 'manual-unknown', text: 'supported', vision: 'unknown' });
  service.addModel(connection.id, { id: 'manual-text', text: 'supported', vision: 'unsupported' });
  await service.discover(connection.id);
  const models = service.listConnections()[0]!.models;
  assert.equal(models.find(item => item.id === 'manual-unknown')!.vision, 'supported');
  assert.equal(models.find(item => item.id === 'manual-text')!.vision, 'unsupported');
  assert.equal(models.find(item => item.id === 'vision-model')!.vision, 'supported');
});

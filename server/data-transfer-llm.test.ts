import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, unzipSync } from 'fflate';
import { DataTransfer } from './data-transfer.ts';
import { PromptCenter } from './prompt-center.ts';

const stamp = '2026-12-27T00:00:00.000Z';
function setup(t: any) {
  const db = new DatabaseSync(':memory:');
  const schema = /db\.exec\(`([\s\S]+?)`\);/.exec(fs.readFileSync(new URL('./db.ts', import.meta.url), 'utf8'))![1]!; db.exec(schema);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-transfer-llm-'));
  const dirs = { out: path.join(root, 'out'), refs: path.join(root, 'refs'), backgrounds: path.join(root, 'backgrounds'), 'prompt-images': path.join(root, 'prompt-images') };
  Object.values(dirs).forEach(directory => fs.mkdirSync(directory));
  const center = new PromptCenter({ db, mediaDir: dirs['prompt-images'], fetcher: async () => new Response(null, { status: 404 }) });
  // No LlmService is constructed: DataTransfer must initialize the optional schema itself.
  const transfer = new DataTransfer({ db, dirs });
  t.after(() => { db.close(); assert.ok(root.startsWith(path.join(os.tmpdir(), 'lumina-transfer-llm-'))); fs.rmSync(root, { recursive: true, force: true }); });
  return { db, root, dirs, center, transfer };
}
function insert(db: DatabaseSync, table: string, row: Record<string, any>) { const keys = Object.keys(row); db.prepare(`INSERT INTO ${table}(${keys.join(',')})VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key])); }
function connection(db: DatabaseSync, id = 'source-connection', key = 'source-api-secret') { insert(db, 'llm_connections', { id, name: '本地连接', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:4190', api_prefix: '/v1', api_key: key, created_at: stamp, updated_at: stamp }); }
function model(db: DatabaseSync, connectionId = 'source-connection', modelId = 'mock-vision') { insert(db, 'llm_models', { connection_id: connectionId, model_id: modelId, text_capability: 'supported', vision_capability: 'supported', capability_source: 'manual', updated_at: stamp }); }
function preference(db: DatabaseSync, connectionId = 'source-connection', modelId = 'mock-vision') { insert(db, 'llm_preferences', { key: 'defaults', value: JSON.stringify({ text: { connectionId, modelId }, vision: { connectionId, modelId }, concurrency: 3 }) }); }
function localization(db: DatabaseSync, promptId: string, original: string, content = '柔和自然光下的白花', language = 'zh') { insert(db, 'prompt_localizations', { prompt_id: promptId, language, original_hash: createHash('sha256').update(original).digest('hex'), content, connection_id: 'source-connection', model_id: 'mock-vision', updated_at: stamp }); }
function manifest(archive: Uint8Array) { return JSON.parse(Buffer.from(unzipSync(archive)['manifest.json']!).toString()); }
function patch(archive: Uint8Array, change: (data: any) => void) { const files = unzipSync(archive), data = JSON.parse(Buffer.from(files['manifest.json']!).toString()); change(data); files['manifest.json'] = Buffer.from(JSON.stringify(data)); return zipSync(files); }

test('LLM config roundtrip initializes its schema, retains all composite-key models and excludes secrets and jobs by default', t => {
  const source = setup(t), target = setup(t);
  connection(source.db); model(source.db); model(source.db, 'source-connection', 'mock-text'); preference(source.db);
  insert(source.db, 'llm_jobs', { id: 'private-job', status: 'succeeded', operation: 'optimize', connection_id: 'source-connection', model_id: 'mock-text', input: '{"text":"private prompt"}', created_at: stamp });
  const archive = source.transfer.export('config'), data = manifest(archive);
  assert.equal(data.tables.llm_connections[0].api_key, undefined); assert.equal(data.tables.llm_models.length, 2); assert.equal(data.tables.llm_jobs, undefined);
  assert.equal(Buffer.from(unzipSync(archive)['manifest.json']!).toString().includes('source-api-secret'), false);
  target.transfer.import('config', archive, 'overwrite');
  assert.equal(target.db.prepare('SELECT api_key FROM llm_connections').get()!.api_key, '');
  assert.equal(target.db.prepare('SELECT COUNT(*) n FROM llm_models').get()!.n, 2);
  assert.equal(JSON.parse(String(target.db.prepare('SELECT value FROM llm_preferences').get()!.value)).vision.modelId, 'mock-vision');
  assert.equal(target.db.prepare('SELECT COUNT(*) n FROM llm_jobs').get()!.n, 0);
});

test('LLM config remaps semantic connection identities and defaults, preserves local keys on no-secret overwrite and supports explicit credential migration', t => {
  const source = setup(t), target = setup(t);
  connection(source.db); model(source.db); preference(source.db);
  connection(target.db, 'local-connection', 'local-api-secret'); model(target.db, 'local-connection'); preference(target.db, 'local-connection');
  const archive = source.transfer.export('config'); target.transfer.import('config', archive, 'overwrite');
  const row = target.db.prepare('SELECT * FROM llm_connections').get()!;
  assert.equal(row.id, 'local-connection'); assert.equal(row.api_key, 'local-api-secret');
  assert.equal(target.db.prepare('SELECT connection_id FROM llm_models').get()!.connection_id, 'local-connection');
  const defaults = JSON.parse(String(target.db.prepare('SELECT value FROM llm_preferences').get()!.value));
  assert.equal(defaults.text.connectionId, 'local-connection'); assert.equal(defaults.vision.connectionId, 'local-connection'); assert.equal(defaults.concurrency, 3);
  target.transfer.import('config', source.transfer.export('config', true), 'overwrite');
  assert.equal(target.db.prepare('SELECT api_key FROM llm_connections').get()!.api_key, 'source-api-secret');
});

test('LLM config skip retains local default preferences while new composite-key models remain distinct', t => {
  const source = setup(t), target = setup(t);
  connection(source.db); model(source.db); model(source.db, 'source-connection', 'mock-extra'); preference(source.db);
  connection(target.db, 'local-connection', 'local-api-secret'); model(target.db, 'local-connection'); preference(target.db, 'local-connection');
  target.db.prepare('UPDATE llm_preferences SET value=?').run(JSON.stringify({ text: null, vision: null, concurrency: 1 }));
  const result = target.transfer.import('config', source.transfer.export('config'), 'skip');
  assert.ok(result.inserted >= 1); assert.equal(target.db.prepare('SELECT COUNT(*) n FROM llm_models').get()!.n, 2);
  assert.equal(JSON.parse(String(target.db.prepare('SELECT value FROM llm_preferences').get()!.value)).concurrency, 1);
  assert.equal(target.db.prepare('SELECT api_key FROM llm_connections').get()!.api_key, 'local-api-secret');
});

test('old config and prompt packages without optional LLM tables import without removing existing LLM configuration or localization', async t => {
  const source = setup(t), target = setup(t);
  connection(target.db, 'local-connection'); model(target.db, 'local-connection'); preference(target.db, 'local-connection');
  const oldConfig = patch(source.transfer.export('config'), data => { delete data.tables.llm_connections; delete data.tables.llm_models; delete data.tables.llm_preferences; });
  target.transfer.import('config', oldConfig, 'overwrite'); assert.equal(target.db.prepare('SELECT COUNT(*) n FROM llm_connections').get()!.n, 1);
  const prompt = await source.center.createPrompt({ title: 'white flower', content: 'white flower' });
  const local = await target.center.createPrompt({ title: 'local flower', content: 'white flower' }); localization(target.db, local.id, 'white flower', '本地译文');
  const oldPrompts = patch(source.transfer.export('prompts'), data => { delete data.tables.prompt_localizations; });
  target.transfer.import('prompts', oldPrompts, 'overwrite');
  assert.equal(target.db.prepare('SELECT content FROM prompt_localizations WHERE prompt_id=?').get(local.id)!.content, '本地译文');
  assert.notEqual(prompt.id, local.id);
});

test('prompt localization roundtrip maps prompt IDs and preserves independent language keys and original hashes', async t => {
  const source = setup(t), target = setup(t);
  const original = 'white flower, {{color}}'; const prompt = await source.center.createPrompt({ title: 'flower', content: original });
  localization(source.db, prompt.id, original, '白花，{{color}}'); localization(source.db, prompt.id, original, 'white flower', 'en');
  const local = await target.center.createPrompt({ title: 'local flower', content: original });
  const archive = source.transfer.export('prompts'); assert.equal(manifest(archive).tables.prompt_localizations.length, 2);
  target.transfer.import('prompts', archive, 'skip');
  const rows = target.db.prepare('SELECT * FROM prompt_localizations ORDER BY language').all(); assert.equal(rows.length, 2); assert.ok(rows.every(row => row.prompt_id === local.id));
  assert.equal(target.center.getPrompt(local.id).content, original); assert.equal(rows[1]!.content, '白花，{{color}}');
  assert.equal(rows[1]!.original_hash, createHash('sha256').update(original).digest('hex'));
  target.db.prepare("UPDATE prompt_localizations SET content='保留的本地译文' WHERE language='zh'").run();
  target.transfer.import('prompts', archive, 'skip'); assert.equal(target.db.prepare("SELECT content FROM prompt_localizations WHERE language='zh'").get()!.content, '保留的本地译文');
  target.transfer.import('prompts', archive, 'overwrite'); assert.equal(target.db.prepare("SELECT content FROM prompt_localizations WHERE language='zh'").get()!.content, '白花，{{color}}');
  assert.equal(target.db.prepare("SELECT content FROM prompt_localizations WHERE language='en'").get()!.content, 'white flower');
});

test('LLM package validation rejects missing connection/model references and unsafe defaults without mutating SQLite', t => {
  const source = setup(t), target = setup(t); connection(source.db); model(source.db); preference(source.db);
  const archive = source.transfer.export('config');
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { data.tables.llm_models[0].connection_id = 'missing'; })), /不存在的服务/);
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { const value = JSON.parse(data.tables.llm_preferences[0].value); value.vision.modelId = 'missing'; data.tables.llm_preferences[0].value = JSON.stringify(value); })), /不存在的服务或模型/);
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { data.tables.llm_connections[0].base_url = 'https://user:secret@example.com'; })), /地址/);
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { const value = JSON.parse(data.tables.llm_preferences[0].value); value.apiKey = 'unexpected-secret'; data.tables.llm_preferences[0].value = JSON.stringify(value); })), /默认模型配置不合法/);
  assert.equal(target.db.prepare('SELECT COUNT(*) n FROM llm_connections').get()!.n, 0);
});

test('localization packages reject orphan records and malformed hashes before import', async t => {
  const source = setup(t), target = setup(t); const prompt = await source.center.createPrompt({ title: 'flower', content: 'white flower' }); localization(source.db, prompt.id, 'white flower');
  const archive = source.transfer.export('prompts');
  assert.throws(() => target.transfer.preview('prompts', patch(archive, data => { data.tables.prompt_localizations[0].prompt_id = 'missing'; })), /译文引用了不存在/);
  assert.throws(() => target.transfer.preview('prompts', patch(archive, data => { data.tables.prompt_localizations[0].original_hash = 'wrong'; })), /原文哈希/);
  assert.equal(target.db.prepare('SELECT COUNT(*) n FROM prompts').get()!.n, 0);
});

test('no-key policy and operation-specific defaults survive export, semantic remapping and validation', t => {
  const source = setup(t), target = setup(t);
  connection(source.db); connection(target.db, 'local-connection', 'local-api-secret');
  source.db.prepare('UPDATE llm_connections SET allow_no_key=1').run();
  for (const id of ['text', 'translate', 'optimize', 'generate']) model(source.db, 'source-connection', id);
  const binding = (modelId: string) => ({ connectionId: 'source-connection', modelId });
  const preferences = { text: binding('text'), vision: null, translate: binding('translate'), optimize: binding('optimize'), generate: binding('generate'), concurrency: 2 };
  insert(source.db, 'llm_preferences', { key: 'defaults', value: JSON.stringify(preferences) });
  const archive = source.transfer.export('config'); assert.equal(manifest(archive).tables.llm_connections[0].allow_no_key, 1);
  target.transfer.import('config', archive, 'overwrite');
  assert.equal(target.db.prepare('SELECT allow_no_key FROM llm_connections').get()!.allow_no_key, 1);
  assert.equal(target.db.prepare('SELECT api_key FROM llm_connections').get()!.api_key, 'local-api-secret');
  const imported = JSON.parse(String(target.db.prepare('SELECT value FROM llm_preferences').get()!.value));
  for (const purpose of ['text', 'translate', 'optimize', 'generate']) { assert.equal(imported[purpose].connectionId, 'local-connection'); assert.equal(imported[purpose].modelId, purpose); }
  assert.equal(imported.vision, null);
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { data.tables.llm_connections[0].allow_no_key = 2; })), /服务配置不合法/);
  assert.throws(() => target.transfer.preview('config', patch(archive, data => { const value = JSON.parse(data.tables.llm_preferences[0].value); value.generate.modelId = 'absent'; data.tables.llm_preferences[0].value = JSON.stringify(value); })), /不存在的服务或模型/);
});

test('legacy connection packages infer local no-key defaults and preserve an existing explicit policy', t => {
  const source = setup(t), target = setup(t), existing = setup(t);
  connection(source.db, 'source-connection', '');
  const legacy = patch(source.transfer.export('config'), data => { delete data.tables.llm_connections[0].allow_no_key; });
  target.transfer.import('config', legacy, 'overwrite');
  assert.equal(target.db.prepare('SELECT allow_no_key FROM llm_connections').get()!.allow_no_key, 1);
  connection(existing.db, 'local-connection', 'existing-secret');
  existing.transfer.import('config', legacy, 'overwrite');
  assert.equal(existing.db.prepare('SELECT allow_no_key FROM llm_connections').get()!.allow_no_key, 0);
  assert.equal(existing.db.prepare('SELECT api_key FROM llm_connections').get()!.api_key, 'existing-secret');
});

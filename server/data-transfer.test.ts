import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { zipSync, unzipSync } from 'fflate';
import { DataTransfer, TransferError } from './data-transfer.ts';
import { PromptCenter } from './prompt-center.ts';
import { acquireExportSlot } from './stream-export.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VioAAAAASUVORK5CYII=', 'base64');
const stamp = '2026-12-25T00:00:00.000Z';
function setup(t: any) {
  const db = new DatabaseSync(':memory:');
  const schema = /db\.exec\(`([\s\S]+?)`\);/.exec(fs.readFileSync(new URL('./db.ts', import.meta.url), 'utf8'))![1]!;
  db.exec(schema);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-transfer-'));
  const dirs = { out: path.join(root, 'out'), refs: path.join(root, 'refs'), backgrounds: path.join(root, 'backgrounds'), 'prompt-images': path.join(root, 'prompt-images') };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const center = new PromptCenter({ db, mediaDir: dirs['prompt-images'], fetcher: async () => new Response(PNG) });
  const transfer = new DataTransfer({ db, dirs });
  t.after(() => { db.close(); assert.ok(root.startsWith(path.join(os.tmpdir(), 'lumina-transfer-'))); fs.rmSync(root, { recursive: true, force: true }); });
  return { db, dirs, transfer, center, root };
}
function insert(db: DatabaseSync, table: string, row: Record<string, any>) {
  const keys = Object.keys(row); db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map((key) => row[key]));
}
function image(db: DatabaseSync, file = 'one.png', id = 1, prompt = '第一张') { insert(db, 'images', { id, file, prompt, created_at: stamp }); }
function patchZip(zip: Uint8Array, fn: (manifest: any, files: Record<string, Uint8Array>) => void) {
  const files = unzipSync(zip); const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString());
  fn(manifest, files); files['manifest.json'] = Buffer.from(JSON.stringify(manifest)); return zipSync(files);
}

test('config package roundtrip preserves routes and excludes credentials by default', (t) => {
  const source = setup(t); const target = setup(t);
  insert(source.db, 'providers', { id: 'p1', name: '供应商', base_url: 'http://localhost:8188', api_key: 'secret', created_at: stamp, updated_at: stamp });
  insert(source.db, 'models', { id: 'm1', name: '模型', created_at: stamp });
  insert(source.db, 'model_endpoints', { id: 'e1', model_id: 'm1', provider_id: 'p1' });
  insert(source.db, 'settings', { key: 'account.p1', value: JSON.stringify({ token: 'private' }) });
  insert(source.db, 'settings', { key: 'migrated_v2', value: 'true' });
  fs.writeFileSync(path.join(source.dirs.backgrounds, 'bg.png'), PNG);
  insert(source.db, 'settings', { key: 'theme', value: JSON.stringify({ bgImage: '/files/backgrounds/bg.png' }) });
  const archive = source.transfer.export('config');
  const manifest = JSON.parse(Buffer.from(unzipSync(archive)['manifest.json']!).toString());
  assert.equal(manifest.tables.providers[0].api_key, undefined);
  assert.deepEqual(manifest.tables.settings.map((row: any) => row.key), ['theme']);
  const preview = target.transfer.preview('config', archive);
  assert.ok(preview.newItems >= 4); assert.ok(preview.duplicates > 0);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM providers').get()!.n, 0);
  assert.equal(fs.existsSync(path.join(target.dirs.backgrounds, 'bg.png')), false);
  const result = target.transfer.import('config', archive, 'overwrite');
  assert.ok(result.inserted >= 4);
  assert.equal(target.db.prepare('SELECT api_key FROM providers').get()!.api_key, '');
  assert.ok(fs.readFileSync(path.join(target.dirs.backgrounds, 'bg.png')).equals(PNG));
  target.db.prepare("UPDATE providers SET api_key='local-secret'").run();
  target.transfer.import('config', archive, 'overwrite');
  assert.equal(target.db.prepare('SELECT api_key FROM providers').get()!.api_key, 'local-secret');
  target.transfer.import('config', source.transfer.export('config', true), 'overwrite');
  assert.equal(target.db.prepare('SELECT api_key FROM providers').get()!.api_key, 'secret');
  assert.equal(target.db.prepare("SELECT value FROM settings WHERE key='account.p1'").get()!.value, '{"token":"private"}');
});

test('images preserve tags and project, ignore foreign numeric IDs and deduplicate renamed content', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  insert(source.db, 'projects', { id: 'project-source', name: '我的项目', created_at: stamp });
  source.db.prepare("UPDATE images SET project_id='project-source'").run();
  insert(source.db, 'image_tags', { image_id: 1, tag: '作品' });
  fs.writeFileSync(path.join(target.dirs.out, 'other.png'), Buffer.concat([PNG, Buffer.from('other')])); image(target.db, 'other.png');
  insert(target.db, 'projects', { id: 'project-local', name: '我的项目', created_at: stamp });
  const archive = source.transfer.export('images'); const result = target.transfer.import('images', archive, 'skip');
  assert.equal(result.inserted, 1); assert.equal(result.skipped, 1);
  const row: any = target.db.prepare("SELECT * FROM images WHERE file='one.png'").get();
  assert.notEqual(row.id, 1); assert.equal(row.project_id, 'project-local');
  assert.equal(target.db.prepare('SELECT tag FROM image_tags WHERE image_id=?').get(row.id)!.tag, '作品');
  fs.renameSync(path.join(target.dirs.out, 'one.png'), path.join(target.dirs.out, 'renamed.png'));
  target.db.prepare("UPDATE images SET file='renamed.png',prompt='本地修改' WHERE id=?").run(row.id);
  assert.equal(target.transfer.preview('images', archive).duplicates, 2);
  target.transfer.import('images', archive, 'skip');
  assert.equal(target.db.prepare('SELECT prompt FROM images WHERE id=?').get(row.id)!.prompt, '本地修改');
  target.transfer.import('images', archive, 'overwrite');
  assert.equal(target.db.prepare('SELECT prompt FROM images WHERE id=?').get(row.id)!.prompt, '第一张');
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 2);
});

test('overwriting different same-name image changes URL and updates existing canvas references', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  fs.writeFileSync(path.join(target.dirs.out, 'one.png'), Buffer.concat([PNG, Buffer.from('old')])); image(target.db);
  insert(target.db, 'canvases', { id: 'canvas', name: '画布', data: JSON.stringify({ nodes: [{ imageId: 1, file: 'one.png', url: '/files/out/one.png', thumb: '/files/thumb/one.png' }] }), created_at: stamp, updated_at: stamp });
  target.transfer.import('images', source.transfer.export('images'), 'overwrite');
  const row: any = target.db.prepare('SELECT * FROM images').get();
  assert.notEqual(row.file, 'one.png'); assert.ok(fs.readFileSync(path.join(target.dirs.out, row.file)).equals(PNG));
  const node = JSON.parse(String(target.db.prepare('SELECT data FROM canvases').get()!.data)).nodes[0];
  assert.equal(node.file, row.file); assert.equal(node.url, `/files/out/${row.file}`);
});

test('existing same-content images roundtrip by filename and ambiguous content can be skipped', (t) => {
  const source = setup(t); const target = setup(t);
  for (const [id, file] of [[1, 'one.png'], [2, 'two.png']] as const) { fs.writeFileSync(path.join(source.dirs.out, file), PNG); image(source.db, file, id); }
  const archive = source.transfer.export('images');
  assert.equal(source.transfer.preview('images', archive).duplicates, 2);
  assert.equal(source.transfer.import('images', archive, 'overwrite').updated, 2);
  for (const [id, file] of [[1, 'local-one.png'], [2, 'local-two.png']] as const) { fs.writeFileSync(path.join(target.dirs.out, file), PNG); image(target.db, file, id); }
  assert.equal(target.transfer.preview('images', archive).duplicates, 2);
  assert.equal(target.transfer.import('images', archive, 'skip').skipped, 2);
  assert.throws(() => target.transfer.import('images', archive, 'overwrite'), /多个重复匹配/);
});

test('prompt package includes images and history and skips or overwrites same-content different-ID entries', async (t) => {
  const source = setup(t); const target = setup(t);
  const prompt = await source.center.createPrompt({ title: '提示词', content: '完整内容', images: [`data:image/png;base64,${PNG.toString('base64')}`] });
  const local = await target.center.createPrompt({ title: '本地标题', content: '完整内容' });
  const archive = source.transfer.export('prompts');
  const preview = target.transfer.preview('prompts', archive); assert.equal(preview.duplicates, 2); assert.equal(preview.newItems, 0);
  const skipped = target.transfer.import('prompts', archive, 'skip'); assert.equal(skipped.inserted, 0); assert.equal(skipped.skipped, 2);
  assert.equal(target.center.getPrompt(local.id).title, '本地标题');
  target.transfer.import('prompts', archive, 'overwrite');
  const updated = target.center.getPrompt(local.id); assert.equal(updated.title, '提示词'); assert.equal(updated.images.length, 1);
  assert.ok(fs.existsSync(path.join(target.dirs['prompt-images'], path.basename(updated.images[0]!))));
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM prompts').get()!.n, 1);
  assert.ok(target.center.versions(local.id).length >= 1); assert.equal(target.db.prepare('SELECT id FROM prompts').get()!.id, local.id); assert.notEqual(prompt.id, local.id);
});

test('canvas package transports dependent original/reference images and remaps imageId', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  fs.writeFileSync(path.join(source.dirs.refs, 'ref.png'), PNG);
  insert(source.db, 'canvases', { id: 'canvas', name: '画布', data: JSON.stringify({ nodes: [{ imageId: 1, file: 'one.png', url: '/files/out/one.png' }, { file: 'ref.png', refKind: 'ref', url: '/files/refs/ref.png' }] }), created_at: stamp, updated_at: stamp });
  fs.writeFileSync(path.join(target.dirs.out, 'other.png'), Buffer.concat([PNG, Buffer.from('other')])); image(target.db, 'other.png');
  target.transfer.import('canvases', source.transfer.export('canvases'), 'skip');
  const data = JSON.parse(String(target.db.prepare('SELECT data FROM canvases').get()!.data));
  assert.equal(data.nodes[0].imageId, 2); assert.equal(data.nodes[0].url, '/files/out/one.png');
  assert.ok(fs.existsSync(path.join(target.dirs.refs, 'ref.png')));
});

test('canvas reference collisions rewrite file and URL while ordinary prompt/note text stays literal', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.refs, 'ref.png'), PNG);
  fs.writeFileSync(path.join(target.dirs.refs, 'ref.png'), Buffer.concat([PNG, Buffer.from('old')]));
  insert(source.db, 'canvases', { id: 'canvas', name: '画布', data: JSON.stringify({ nodes: [{ file: 'ref.png', refKind: 'ref', url: '/files/refs/ref.png' }, { type: 'prompt', prompt: '/files/out/missing.png' }, { type: 'note', text: '/files/out/missing.png' }] }), created_at: stamp, updated_at: stamp });
  const archive = source.transfer.export('canvases');
  target.transfer.import('canvases', archive, 'overwrite');
  const data = JSON.parse(String(target.db.prepare('SELECT data FROM canvases').get()!.data));
  assert.notEqual(data.nodes[0].file, 'ref.png');
  assert.equal(data.nodes[0].url, `/files/refs/${data.nodes[0].file}`);
  assert.ok(fs.readFileSync(path.join(target.dirs.refs, data.nodes[0].file)).equals(PNG));
  assert.equal(data.nodes[1].prompt, '/files/out/missing.png'); assert.equal(data.nodes[2].text, '/files/out/missing.png');
  assert.ok(fs.readFileSync(path.join(target.dirs.refs, 'ref.png')).equals(Buffer.concat([PNG, Buffer.from('old')])));
});

test('wrong type, unsafe archive, tampered/missing attachments, unknown fields and invalid strategy are rejected before mutations', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  const archive = source.transfer.export('images');
  assert.throws(() => target.transfer.preview('prompts', archive), /类型或版本/);
  assert.throws(() => target.transfer.preview('images', zipSync({ '../escape.png': PNG })), /路径/);
  assert.throws(() => target.transfer.preview('images', patchZip(archive, (_, files) => { files['files/out/one.png'] = Buffer.from('tampered'); })), /校验失败/);
  assert.throws(() => target.transfer.preview('images', patchZip(archive, (_, files) => { delete files['files/out/one.png']; })), /缺失/);
  assert.throws(() => target.transfer.preview('images', patchZip(archive, (manifest) => { manifest.tables.images[0]['id); DROP TABLE images;--'] = 'x'; })), /未知字段/);
  assert.throws(() => target.transfer.import('images', archive, 'invalid' as any), /处理方式/);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 0);
  assert.deepEqual(fs.readdirSync(target.dirs.out), []);
});

test('SQL failure rolls back the import without touching original files', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  target.db.exec("CREATE TRIGGER reject_images BEFORE INSERT ON images BEGIN SELECT RAISE(ABORT,'test refusal'); END;");
  assert.throws(() => target.transfer.import('images', source.transfer.export('images'), 'overwrite'), /已回滚/);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 0);
  assert.deepEqual(fs.readdirSync(target.dirs.out), []);
});

test('active source import is rejected and attachment write failure restores SQL and earlier files', (t) => {
  const source = setup(t); const target = setup(t);
  target.db.prepare("UPDATE prompt_sources SET state='{" + '"status":"syncing"' + "}' WHERE id='banana-prompt-quicker'").run();
  assert.throws(() => target.transfer.import('config', source.transfer.export('config'), 'overwrite'), /正在拉取/);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  fs.writeFileSync(path.join(source.dirs.refs, 'ref.png'), PNG);
  source.db.prepare('UPDATE images SET refs=?').run(JSON.stringify([{ kind: 'ref', file: 'ref.png' }]));
  fs.rmdirSync(target.dirs.refs); fs.writeFileSync(target.dirs.refs, 'blocked-directory');
  assert.throws(() => target.transfer.import('images', source.transfer.export('images'), 'overwrite'), /已回滚/);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 0);
  assert.deepEqual(fs.readdirSync(target.dirs.out), []);
  assert.ok(createHash('sha256').update(PNG).digest('hex'));
  assert.equal(new TransferError('test').status, 400);
});

test('image export plans without reading binary files and each part imports images, tags, projects and refs', (t) => {
  const source = setup(t); const target = setup(t);
  insert(source.db, 'projects', { id: 'project', name: '项目', created_at: stamp });
  fs.writeFileSync(path.join(source.dirs.refs, 'ref.png'), Buffer.concat([PNG, Buffer.alloc(1000)]));
  for (const [id, file] of [[1, 'one.png'], [2, 'two.png']] as const) {
    fs.writeFileSync(path.join(source.dirs.out, file), Buffer.concat([PNG, Buffer.alloc(4000, id)])); image(source.db, file, id);
    source.db.prepare('UPDATE images SET project_id=?,refs=? WHERE id=?').run('project', JSON.stringify([{ kind: 'ref', file: 'ref.png' }]), id);
    insert(source.db, 'image_tags', { image_id: id, tag: `标签${id}` });
  }
  const transfer = new DataTransfer({ db: source.db, dirs: source.dirs, partBudget: 8000 });
  const read = fs.readFileSync; let reads = 0;
  fs.readFileSync = ((...args: any[]) => { reads += 1; return (read as any)(...args); }) as typeof fs.readFileSync;
  let plan: ReturnType<DataTransfer['exportPlan']>;
  try { plan = transfer.exportPlan('images'); assert.equal(reads, 0); } finally { fs.readFileSync = read; }
  assert.equal(plan.totalParts, 2); assert.deepEqual(plan.parts.map((part) => part.records), [1, 1]);
  assert.ok(plan.parts.every((part) => part.bytes <= 8000));
  assert.throws(() => transfer.export('images'), /拆分为 2/);
  for (const part of [0, -1, 1.5, 3, NaN]) assert.throws(() => transfer.export('images', false, part), /编号/);
  for (const part of plan.parts) {
    const zip = transfer.export('images', false, part.part); const manifest = JSON.parse(Buffer.from(unzipSync(zip)['manifest.json']!).toString());
    assert.equal(manifest.tables.images.length, 1); assert.equal(manifest.tables.projects.length, 1);
    assert.ok(manifest.assets.some((asset: any) => asset.path === 'files/refs/ref.png'));
    target.transfer.import('images', zip, 'skip');
  }
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 2);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM image_tags').get()!.n, 2);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM projects').get()!.n, 1);
  assert.ok(fs.existsSync(path.join(target.dirs.refs, 'ref.png')));
});

test('image export can be limited to a created_at range and rejects invalid or empty ranges', (t) => {
  const source = setup(t);
  const entries = [['old.png', 1, '2026-12-01T00:00:00.000Z'], ['mid.png', 2, '2026-12-15T12:00:00.000Z'], ['new.png', 3, '2026-12-31T23:59:59.999Z']] as const;
  for (const [file, id, created] of entries) {
    fs.writeFileSync(path.join(source.dirs.out, file), PNG);
    image(source.db, file, id);
    source.db.prepare('UPDATE images SET created_at=? WHERE id=?').run(created, id);
  }
  const filesOf = (range: { from?: string; to?: string }) => unzipSync(source.transfer.export('images', false, undefined, range));
  const manifestOf = (files: Record<string, Uint8Array>) => JSON.parse(Buffer.from(files['manifest.json']!).toString());
  const range = { from: '2026-12-10T00:00:00.000Z', to: '2026-12-15T12:00:00.000Z' };
  const plan = source.transfer.exportPlan('images', false, range);
  assert.equal(plan.totalParts, 1); assert.equal(plan.parts[0]!.records, 1);
  const files = filesOf(range); const manifest = manifestOf(files);
  assert.deepEqual(manifest.tables.images.map((row: any) => row.file), ['mid.png']);
  assert.deepEqual(Object.keys(files).filter((name) => name.startsWith('files/')), ['files/out/mid.png']);
  assert.deepEqual(manifestOf(filesOf({ to: '2026-12-01T00:00:00.000Z' })).tables.images.map((row: any) => row.file), ['old.png']);
  assert.deepEqual(manifestOf(filesOf({ from: '2026-12-15T12:00:00.000Z' })).tables.images.map((row: any) => row.file), ['mid.png', 'new.png']);
  assert.throws(() => source.transfer.exportPlan('images', false, { from: 'not-a-date' }), /开始时间格式/);
  assert.throws(() => source.transfer.exportPlan('images', false, { to: 'not-a-date' }), /结束时间格式/);
  assert.throws(() => source.transfer.exportPlan('images', false, { from: range.to, to: range.from }), /开始时间不能晚于结束时间/);
  assert.throws(() => source.transfer.exportPlan('images', false, { from: '2027-01-01T00:00:00.000Z' }), /所选时间范围内没有图片/);
});

function fakeResponse() {
  const chunks: Buffer[] = [];
  const headers: Record<string, string> = {};
  const res: any = {
    destroyed: false, writableEnded: false,
    status() { return this; },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
    write(data: Uint8Array) { chunks.push(Buffer.from(data)); return true; },
    end() { this.writableEnded = true; },
    destroy() { this.destroyed = true; },
    on() { return this; }, once() { return this; }, off() { return this; },
  };
  return { res, chunks, headers };
}
test('streaming export writes an importable zip and only one export runs at a time', async (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), Buffer.concat([PNG, Buffer.alloc(300_000, 1)])); image(source.db, 'one.png');
  fs.writeFileSync(path.join(source.dirs.out, 'two.png'), Buffer.concat([PNG, Buffer.alloc(300_000, 2)])); image(source.db, 'two.png', 2);
  const { res, chunks, headers } = fakeResponse();
  await source.transfer.streamExport('images', false, 1, undefined, res, 'images.zip');
  assert.equal(headers['content-type'], 'application/zip');
  assert.ok(res.writableEnded);
  const zip = new Uint8Array(Buffer.concat(chunks));
  const files = unzipSync(zip); const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString());
  assert.equal(manifest.tables.images.length, 2); assert.equal(manifest.assets.length, 2);
  assert.ok(chunks.length > 4);
  assert.equal(target.transfer.import('images', zip, 'skip').inserted, 2);
  const failed = fakeResponse();
  await assert.rejects(() => source.transfer.streamExport('images', false, 2, undefined, failed.res, 'bad.zip'), /编号/);
  assert.equal(failed.res.destroyed, false);
  const release = acquireExportSlot();
  assert.throws(() => acquireExportSlot(), /已有导出任务/);
  release(); release();
  acquireExportSlot()();
});

test('prompt parts contain all history and example images for their own records', async (t) => {
  const source = setup(t); const target = setup(t);
  for (const id of [1, 2]) await source.center.createPrompt({ title: `提示词${id}`, content: `内容${id}`, images: [`data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(4000, id)]).toString('base64')}`] });
  const transfer = new DataTransfer({ db: source.db, dirs: source.dirs, partBudget: 8000 });
  const plan = transfer.exportPlan('prompts'); assert.equal(plan.totalParts, 2);
  for (const part of plan.parts) {
    const zip = transfer.export('prompts', false, part.part); const manifest = JSON.parse(Buffer.from(unzipSync(zip)['manifest.json']!).toString());
    assert.equal(manifest.tables.prompts.length, 1); assert.equal(manifest.tables.prompt_versions.length, 1); assert.equal(manifest.assets.length, 1);
    target.transfer.import('prompts', zip, 'skip');
  }
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM prompts').get()!.n, 2);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM prompt_versions').get()!.n, 2);
  assert.equal(fs.readdirSync(target.dirs['prompt-images']).length, 2);
});

test('canvas parts carry image dependencies and reject one record larger than budget', (t) => {
  const source = setup(t); const target = setup(t);
  for (const [id, file] of [[1, 'one.png'], [2, 'two.png']] as const) {
    fs.writeFileSync(path.join(source.dirs.out, file), Buffer.concat([PNG, Buffer.alloc(4000, id)])); image(source.db, file, id);
    insert(source.db, 'canvases', { id: `canvas-${id}`, name: `画布${id}`, data: JSON.stringify({ nodes: [{ imageId: id, file, url: `/files/out/${file}` }] }), created_at: stamp, updated_at: stamp });
  }
  const transfer = new DataTransfer({ db: source.db, dirs: source.dirs, partBudget: 7000 });
  const plan = transfer.exportPlan('canvases'); assert.equal(plan.totalParts, 2);
  for (const part of plan.parts) target.transfer.import('canvases', transfer.export('canvases', false, part.part), 'skip');
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 2);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM canvases').get()!.n, 2);
  const node = JSON.parse(String(target.db.prepare("SELECT data FROM canvases WHERE id='canvas-2'").get()!.data)).nodes[0];
  assert.equal(target.db.prepare('SELECT file FROM images WHERE id=?').get(node.imageId)!.file, node.file);
  const small = new DataTransfer({ db: source.db, dirs: source.dirs, partBudget: 2000 });
  assert.throws(() => small.exportPlan('canvases'), /单条画布/);
});

test('image export recovers trashed references and reports genuinely missing originals and refs without changing local records', (t) => {
  const source = setup(t); const target = setup(t);
  fs.writeFileSync(path.join(source.dirs.out, 'one.png'), PNG); image(source.db);
  image(source.db, 'missing-original.png', 2);
  image(source.db, 'trashed.png', 3);
  const trashDir = path.join(source.dirs.out, '.trash', '2026-12-25'); fs.mkdirSync(trashDir, { recursive: true });
  fs.writeFileSync(path.join(trashDir, 'trashed-renamed.png'), Buffer.concat([PNG, Buffer.from('trash')]));
  source.db.prepare('UPDATE images SET deleted_at=?,trash_path=? WHERE id=3').run(stamp, path.join('.trash', '2026-12-25', 'trashed-renamed.png'));
  const refs = JSON.stringify([{ kind: 'image', file: 'trashed.png', url: '/files/out/trashed.png' }, { kind: 'ref', file: 'missing-ref.png' }]);
  source.db.prepare('UPDATE images SET refs=? WHERE id=1').run(refs);
  const plan = source.transfer.exportPlan('images'); assert.equal(plan.totalParts, 1); assert.equal(plan.parts[0]!.records, 1);
  assert.equal(plan.warnings.length, 2); assert.ok(plan.warnings.some((warning) => warning.includes('missing-original.png'))); assert.ok(plan.warnings.some((warning) => warning.includes('missing-ref.png')));
  const zip = source.transfer.export('images'); const files = unzipSync(zip); const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString());
  assert.equal(manifest.warnings.length, 2); assert.equal(manifest.tables.images.length, 1);
  assert.deepEqual(JSON.parse(manifest.tables.images[0].refs), [{ kind: 'image', file: 'trashed.png', url: '/files/out/trashed.png' }]);
  assert.ok(Buffer.from(files['files/out/trashed.png']!).equals(Buffer.concat([PNG, Buffer.from('trash')])));
  assert.equal(source.db.prepare('SELECT refs FROM images WHERE id=1').get()!.refs, refs);
  assert.equal(source.db.prepare('SELECT COUNT(*) AS n FROM images').get()!.n, 3);
  assert.ok(fs.existsSync(path.join(trashDir, 'trashed-renamed.png')));
  target.transfer.import('images', zip, 'skip');
  assert.ok(fs.existsSync(path.join(target.dirs.out, 'trashed.png')));
});

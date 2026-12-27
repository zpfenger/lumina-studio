import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ReferenceLibrary } from './references.ts';
import { DataTransfer } from './data-transfer.ts';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VioAAAAASUVORK5CYII=', 'base64');
function setup(t: any) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-references-')); const db = new DatabaseSync(':memory:');
  const dirs = { out: path.join(root, 'out'), refs: path.join(root, 'refs'), backgrounds: path.join(root, 'backgrounds'), 'prompt-images': path.join(root, 'prompt-images') };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE images(id INTEGER PRIMARY KEY,file TEXT,refs TEXT,task_id TEXT,created_at TEXT,trash_path TEXT,deleted_at TEXT,project_id TEXT); CREATE TABLE tasks(id TEXT PRIMARY KEY,refs TEXT,meta TEXT,created_at TEXT); CREATE TABLE canvases(id TEXT PRIMARY KEY,data TEXT,name TEXT,created_at TEXT,updated_at TEXT); CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,created_at TEXT); CREATE TABLE image_tags(image_id INTEGER,tag TEXT);`);
  const library = new ReferenceLibrary({ db, outDir: dirs.out, refsDir: dirs.refs });
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { db, dirs, library };
}
test('content deduplicates across upload and gallery while retaining an independent snapshot', (t) => {
  const { db, dirs, library } = setup(t); const first = library.upload(`data:image/png;base64,${PNG.toString('base64')}`, '上传.png');
  fs.writeFileSync(path.join(dirs.out, 'gallery.png'), PNG); db.prepare('INSERT INTO images(id,file,refs,created_at) VALUES (1,?,?,?)').run('gallery.png','[]','2026-01-01');
  const second = library.normalize({ kind: 'image', file: 'gallery.png', url: '/files/out/gallery.png' });
  assert.equal(first.id, second.assetId); assert.equal(library.list().total, 1);
  fs.unlinkSync(path.join(dirs.out, 'gallery.png')); assert.equal(library.get(first.id)!.missing, false); assert.deepEqual(fs.readFileSync(path.join(dirs.refs, first.file)), PNG);
  assert.notEqual(library.registerBuffer(Buffer.concat([PNG, Buffer.from('different')]), { name: '上传.png' }).id, first.id);
});
test('permanent delete removes uploaded references and files while gallery works only lose the reference entry', (t) => {
  const { dirs, library } = setup(t);
  const uploaded = library.registerBuffer(PNG, { name: '上传' });
  const galleryBuffer = Buffer.concat([PNG, Buffer.from('gallery')]);
  const gallery = library.registerBuffer(galleryBuffer, { name: '作品', type: 'gallery', file: 'gallery.png' });
  library.recordUsage([library.toRef(uploaded)], 'u', 't');
  assert.equal(library.toRef(uploaded).sourceType, 'upload');
  assert.equal(library.toRef(gallery).sourceType, 'gallery');
  const removedUpload = library.remove(uploaded.id);
  assert.equal(removedUpload.mode, 'deleted');
  assert.equal(library.get(uploaded.id), null);
  assert.equal(fs.existsSync(path.join(dirs.refs, uploaded.file)), false);
  assert.equal(library.history(uploaded.id).length, 0);
  fs.writeFileSync(path.join(dirs.out, 'gallery.png'), galleryBuffer);
  const removedGallery = library.remove(gallery.id);
  assert.equal(removedGallery.mode, 'display');
  assert.equal(library.get(gallery.id), null);
  assert.equal(fs.existsSync(path.join(dirs.refs, gallery.file)), false);
  assert.ok(fs.existsSync(path.join(dirs.out, 'gallery.png')));
  const normalized = library.normalize({ kind: 'image', file: 'gallery.png', url: '/files/out/gallery.png' });
  assert.equal(library.remove(normalized.assetId!).mode, 'display');
  assert.ok(fs.existsSync(path.join(dirs.out, 'gallery.png')));
  assert.throws(() => library.remove(uploaded.id), /参考图不存在/);
});
test('favorite, ordered reference use and batch counts persist without duplicate usage', (t) => {
  const { db, dirs, library } = setup(t); const a = library.registerBuffer(PNG); const b = library.registerBuffer(Buffer.concat([PNG, Buffer.from('2')]));
  library.patch(a.id, { favorite: true, tags: ['人物','人物'] }); const refs = [library.toRef(b), library.toRef(a)];
  library.recordUsage(refs, 'batch-1', 'task-1', '2026-02-01'); library.recordUsage(refs, 'batch-1', 'task-2', '2026-02-02');
  library.recordUsage([library.toRef(a)], 'batch-2', 'task-3', '2026-02-03');
  assert.equal(library.get(a.id)!.useCount, 2); assert.equal(library.get(b.id)!.useCount, 1); assert.equal(library.list({ recent: true }).items[0]!.id, a.id);
  assert.deepEqual(refs.map(r => r.assetId), [b.id,a.id]); assert.deepEqual(library.get(a.id)!.tags, ['人物']);
  const reopened = new ReferenceLibrary({ db, outDir: dirs.out, refsDir: dirs.refs }); assert.equal(reopened.list({ favorite: true }).items[0]!.id, a.id);
});
test('legacy backfill is repeatable, shares task usage with generated result and indexes missing references', (t) => {
  const { db, dirs, library } = setup(t); fs.writeFileSync(path.join(dirs.refs, 'legacy.png'), PNG);
  const refs = JSON.stringify([{kind:'ref',file:'legacy.png'},{kind:'ref',file:'missing.png'}]);
  db.prepare('INSERT INTO tasks VALUES (?,?,?,?)').run('t_old',refs,'{}','2026-01-01');
  db.prepare('INSERT INTO images(id,file,refs,task_id,created_at) VALUES (?,?,?,?,?)').run(1,'result.png',refs,'t_old','2026-01-01');
  db.prepare('INSERT INTO canvases(id,data) VALUES (?,?)').run('c_old',JSON.stringify({nodes:[{type:'image',file:'legacy.png',refKind:'ref'}]}));
  library.backfill(); library.backfill(); assert.equal(library.list().total,2);
  const assets = library.list().items; assert.equal(assets.find(a => !a.missing)!.useCount,1); assert.equal(assets.find(a => a.missing)!.useCount,1);
  const stored:any = JSON.parse(String(db.prepare('SELECT refs FROM tasks').get()!.refs)); assert.ok(stored[0].assetId); assert.equal(stored[0].kind,'ref');
  const node:any = JSON.parse(String(db.prepare('SELECT data FROM canvases').get()!.data)).nodes[0]; assert.ok(node.referenceAssetId);
});
test('recycle hides assets but keeps historical files, and invalid mutation or path is rejected', (t) => {
  const { dirs, library } = setup(t); const a=library.registerBuffer(PNG); library.recordUsage([library.toRef(a)],'task','task');
  assert.throws(() => library.patch(a.id,{favorite:true,name:''})); assert.equal(library.get(a.id)!.favorite,false);
  library.patch(a.id,{trash:true}); assert.equal(library.list().total,0); assert.equal(library.list({trash:true}).total,1); assert.ok(fs.existsSync(path.join(dirs.refs,a.file))); assert.equal(library.history(a.id).length,1);
  assert.throws(()=>library.normalize(library.toRef(a)),/回收站/); library.patch(a.id,{trash:false}); assert.equal(library.normalize(library.toRef(a)).assetId,a.id);
  assert.throws(()=>library.normalize({kind:'ref',file:'../escape.png'}),/文件名/); assert.throws(()=>library.upload('data:image/png;base64,aGVsbG8='),/仅支持/);
});
test('legacy HTTP references create repeatable missing placeholders and repair preserves history and favorites', (t) => {
  const { db, library } = setup(t); const url='https://example.com/history.png'; const original=JSON.stringify([{kind:'url',url,name:'旧参考'}]);
  db.prepare('INSERT INTO tasks VALUES (?,?,?,?)').run('http-old',original,'{}','2026-01-01');
  db.prepare('INSERT INTO images(id,file,refs,task_id,created_at) VALUES (?,?,?,?,?)').run(1,'result.png',original,'http-old','2026-01-01');
  library.backfill(); library.backfill(); assert.equal(library.list().total,1);
  const missing=library.list().items[0]!; assert.equal(missing.sourceUrl,url); assert.equal(missing.missing,true); assert.equal(missing.useCount,1);
  library.patch(missing.id,{favorite:true,tags:['历史']});
  const repaired=library.repair(missing.id,PNG); assert.equal(repaired.missing,false); assert.equal(repaired.favorite,true); assert.equal(repaired.useCount,1); assert.equal(repaired.sourceUrl,url); assert.deepEqual(repaired.tags,['历史']);
  assert.equal(library.get(missing.id),null); assert.equal(library.list().total,1); assert.equal(JSON.parse(String(db.prepare('SELECT refs FROM tasks').get()!.refs))[0].assetId,repaired.id);
  library.backfill(); assert.equal(library.list().total,1); assert.equal(library.get(repaired.id)!.useCount,1);
});
test('repair merges a missing URL into existing identical content without duplicate usage or lost flags', (t) => {
  const { library }=setup(t); const actual=library.registerBuffer(PNG); const missing=library.normalize({kind:'url',url:'https://example.com/a.png'},{allowMissing:true});
  library.recordUsage([library.toRef(actual)],'same-batch','task-a'); library.recordUsage([missing],'same-batch','task-b'); library.recordUsage([missing],'another-batch','task-c'); library.patch(missing.assetId!,{favorite:true});
  const repaired=library.repair(missing.assetId!,PNG); assert.equal(repaired.id,actual.id); assert.equal(repaired.useCount,2); assert.equal(repaired.favorite,true); assert.equal(library.list().total,1);
});
test('image packages include standalone reference assets, favorite flags and independent snapshots', (t) => {
  const source=setup(t); const target=setup(t); const asset=source.library.registerBuffer(PNG,{name:'人物参考'}); source.library.patch(asset.id,{favorite:true,tags:['人物']});
  const sourceTransfer=new DataTransfer({db:source.db,dirs:source.dirs}); const targetTransfer=new DataTransfer({db:target.db,dirs:target.dirs});
  const zip=sourceTransfer.export('images'); assert.equal(targetTransfer.preview('images',zip).newItems,1); targetTransfer.import('images',zip,'skip');
  const imported=target.library.get(asset.id)!; assert.ok(imported.favorite); assert.deepEqual(imported.tags,['人物']); assert.equal(imported.missing,false); assert.deepEqual(fs.readFileSync(path.join(target.dirs.refs,imported.file)),PNG);
  assert.equal(targetTransfer.preview('images',zip).duplicates,1);
});

test('batch tasks and result images retain one reference use after repeated backfill and missing task recovery', t => {
  const { db, library } = setup(t); const asset = library.registerBuffer(PNG);
  const refs = JSON.stringify([library.toRef(asset)]);
  for (const [index, taskId] of ['task-a', 'task-b'].entries()) {
    db.prepare('INSERT INTO tasks VALUES (?,?,?,?)').run(taskId, refs, JSON.stringify({ batchId: 'batch-shared' }), '2026-01-01');
    db.prepare('INSERT INTO images(id,file,refs,task_id,created_at) VALUES (?,?,?,?,?)').run(index + 1, `result-${index}.png`, refs, taskId, '2026-01-01');
  }
  library.recordUsage([library.toRef(asset)], 'batch-shared', 'task-a');
  library.backfill(); library.backfill(); assert.equal(library.get(asset.id)!.useCount, 1);
  assert.deepEqual(library.history(asset.id).map(row => row.usageKey), ['batch-shared']);
  // Repair the duplicate legacy per-task keys that older backfill logic could create.
  library.recordUsage([library.toRef(asset)], 'task-a', 'task-a');
  library.backfill(); assert.equal(library.get(asset.id)!.useCount, 1);
  db.exec("DELETE FROM tasks WHERE id='task-a'");
  library.backfill(); assert.equal(library.get(asset.id)!.useCount, 1);
  // A second channel may not be the task_id retained by the deduplicated usage row.
  db.exec('CREATE TABLE generation_batch_items(batch_id TEXT,task_id TEXT)');
  db.prepare('INSERT INTO generation_batch_items VALUES (?,?)').run('batch-shared', 'task-b');
  db.exec("DELETE FROM tasks WHERE id='task-b'");
  library.backfill(); library.backfill(); assert.equal(library.get(asset.id)!.useCount, 1);
});

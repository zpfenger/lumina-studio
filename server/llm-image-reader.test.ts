import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createLlmImageReader } from './llm-image-reader.ts';

function setup(t: any) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-llm-reader-')), db = new DatabaseSync(':memory:');
  const directories = { out: path.join(root, 'out'), refs: path.join(root, 'refs'), 'prompt-images': path.join(root, 'prompt-images') };
  Object.values(directories).forEach(directory => fs.mkdirSync(directory));
  db.exec('CREATE TABLE images(id INTEGER PRIMARY KEY,file TEXT,deleted_at TEXT);CREATE TABLE reference_assets(id TEXT PRIMARY KEY,file TEXT,deleted_at TEXT)');
  const bytes = Buffer.from('local image bytes');
  fs.writeFileSync(path.join(directories.out, '作品.png'), bytes); fs.writeFileSync(path.join(directories.refs, 'ref.png'), bytes); fs.writeFileSync(path.join(directories['prompt-images'], 'sample.png'), bytes);
  db.prepare('INSERT INTO images(id,file)VALUES(?,?)').run(1, '作品.png'); db.prepare('INSERT INTO reference_assets(id,file)VALUES(?,?)').run('r_test', 'ref.png');
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { db, directories, bytes, read: createLlmImageReader({ db, directories }) };
}

test('LLM image reader resolves asset IDs, gallery IDs and encoded local URLs from their own directories', async t => {
  const { read, bytes } = setup(t);
  for (const source of [{ assetId: 'r_test' }, { imageId: 1 }, { url: '/files/out/%E4%BD%9C%E5%93%81.png?w=256' }, { url: '/files/refs/ref.png' }, { url: '/files/prompt-images/sample.png' }, { kind: 'ref', file: 'ref.png' }]) assert.deepEqual((await read(source)).buffer, bytes);
});

test('LLM image reader rejects remote URLs, arbitrary paths, encoded traversal and malicious database filenames', async t => {
  const { read, db } = setup(t);
  for (const source of [{ url: 'https://example.com/image.png' }, { url: 'http://localhost:4173/files/out/image.png' }, { url: '/files/backgrounds/sample.png' }, { url: '/files/out/%2e%2e%2fsecret.png' }, { url: '/files/out/%5csecret.png' }, { kind: 'image', file: 'C:\\Windows\\secret.png' }, { kind: 'ref', file: '../secret.png' }, { imageId: -1 }]) await assert.rejects(read(source), /仅支持本地|无效/);
  db.prepare('UPDATE images SET file=? WHERE id=1').run('../secret.png'); await assert.rejects(read({ imageId: 1 }), /文件名无效/);
});

test('LLM image reader rejects missing/deleted assets and oversized files before reading image bytes', async t => {
  const { read, db, directories } = setup(t);
  await assert.rejects(read({ imageId: 99 }), /不存在/);
  db.prepare('UPDATE images SET deleted_at=? WHERE id=1').run(new Date().toISOString()); await assert.rejects(read({ imageId: 1 }), /回收站/);
  db.prepare('UPDATE reference_assets SET deleted_at=? WHERE id=?').run(new Date().toISOString(), 'r_test'); await assert.rejects(read({ assetId: 'r_test' }), /已删除/);
  const oversized = path.join(directories.out, 'large.png'); fs.writeFileSync(oversized, Buffer.alloc(1)); fs.truncateSync(oversized, 21 * 1024 * 1024);
  await assert.rejects(read({ url: '/files/out/large.png' }), /20 MB/);
  await assert.rejects(read({ url: '/files/out/missing.png' }), /不存在/);
});

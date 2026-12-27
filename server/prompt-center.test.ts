import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { PromptCenter, registerPromptCenter } from './prompt-center.ts';
import type { SourceEntry, SourceSnapshot } from './prompt-sources/types.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VioAAAAASUVORK5CYII=', 'base64');
const sample = (externalId = 'first'): SourceEntry => ({ externalId, title: `提示词 ${externalId}`, content: 'A complete prompt\nwith another line.', images: ['https://example.com/preview.png'], sourceUrl: `https://example.com/${externalId}`, category: '海报' });
function setup(t: any, snapshot: SourceSnapshot = { entries: [sample()] }, random?: () => number) {
  const db = new DatabaseSync(':memory:');
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-prompts-'));
  let current = snapshot; let failure: Error | null = null; let imageStatus = 200; let fetches = 0; let loads = 0;
  const center = new PromptCenter({ db, mediaDir, random, fetcher: async (url) => {
    fetches += 1; return imageStatus !== 200 ? new Response('unavailable', { status: imageStatus }) : new Response(url.includes('second.png') ? Buffer.concat([PNG, Buffer.from([0])]) : PNG, { headers: { 'Content-Type': 'image/png' } });
  }, loadSnapshot: async () => { loads += 1; if (failure) throw failure; return current; } });
  t.after(() => { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  return { center, db, mediaDir, setSnapshot: (value: SourceSnapshot) => { current = value; }, fail: (value: Error | null) => { failure = value; }, failImages: (value: boolean) => { imageStatus = value ? 503 : 200; }, imageStatus: (value: number) => { imageStatus = value; }, fetches: () => fetches, loads: () => loads };
}
async function sync(center: PromptCenter, source = 'banana-prompt-quicker') { center.startSync(source); await center.waitForSync(source); return center.listSources().find((entry) => entry.id === source)!; }

test('source sync stores images and complete prompts, deduplicates subsequent pulls and records success', async (t) => {
  const { center, fetches } = setup(t);
  const first = await sync(center);
  assert.equal(first.status, 'success'); assert.equal(first.lastCount, 1); assert.equal(first.lastSuccessCount, 1); assert.equal(first.addedCount, 1); assert.ok(first.lastSuccessAt);
  const prompt = center.listPrompts({ limit: 48 }).items[0]!;
  assert.equal(prompt.content, sample().content); assert.equal(prompt.sourceId, 'banana-prompt-quicker');
  assert.match(prompt.images[0]!, /^\/files\/prompt-images\/[a-f0-9]{64}\.png$/);
  assert.ok(fs.existsSync(center.imageFile(path.basename(prompt.images[0]!))));
  const second = await sync(center);
  assert.equal(second.totalCount, 1); assert.equal(second.addedCount, 0); assert.equal(second.updatedCount, 0); assert.equal(fetches(), 2);
});

test('YouMind source cards expose repository scope as a note, not a failed synchronization', async (t) => {
  const { center } = setup(t);
  const sources = center.listSources().filter((source) => source.id.startsWith('youmind-'));
  assert.equal(sources.length, 2);
  for (const source of sources) assert.equal('note' in source ? source.note : undefined, '同步 GitHub 仓库公开的 README 样例，不含官网全站数据。');
  const state = await sync(center, 'youmind-gpt-image2');
  assert.equal(state.status, 'success'); assert.equal(state.failedCount, 0); assert.equal(state.error, '');
});

test('updates change remote content and images without resetting favorite and usage', async (t) => {
  const { center, setSnapshot } = setup(t);
  await sync(center); const prompt = center.listPrompts().items[0]!;
  await center.patchPrompt(prompt.id, { favorite: true, bumpUse: true });
  assert.equal(center.getPrompt(prompt.id).localEdited, false);
  setSnapshot({ entries: [{ ...sample(), content: 'An updated complete prompt', images: ['https://example.com/second.png'] }] });
  const state = await sync(center); const updated = center.getPrompt(prompt.id);
  assert.equal(state.updatedCount, 1); assert.equal(updated.content, 'An updated complete prompt'); assert.equal(updated.favorite, true); assert.equal(updated.use_count, 1);
  assert.equal(updated.images.length, 1); assert.notEqual(updated.images[0], prompt.images[0]);
  assert.equal(center.versions(prompt.id).length, 2);
});

test('new post URL identities migrate one matching legacy entry without duplicating or losing local user fields', async (t) => {
  const legacy = { ...sample('same-title'), images: [] };
  const { center, setSnapshot } = setup(t, { entries: [legacy] });
  await sync(center, 'awesome-gpt-image');
  const prompt = center.listPrompts().items[0]!;
  await center.patchPrompt(prompt.id, { favorite: true, bumpUse: true, images: [`data:image/png;base64,${PNG.toString('base64')}`] });
  assert.equal(center.getPrompt(prompt.id).localEdited, true);
  setSnapshot({ entries: [{ ...legacy, externalId: 'url:https%3A%2F%2Fx.com%2Fauthor%2Fstatus%2F123:same-title' }] });
  const state = await sync(center, 'awesome-gpt-image');
  assert.equal(state.totalCount, 1); assert.equal(state.addedCount, 0);
  const migrated = center.getPrompt(prompt.id);
  assert.equal(migrated.externalId, 'url:https%3A%2F%2Fx.com%2Fauthor%2Fstatus%2F123:same-title');
  assert.equal(migrated.favorite, true); assert.equal(migrated.use_count, 1); assert.equal(migrated.localEdited, true); assert.equal(migrated.images.length, 1);
});

test('URL identity migration does not guess between duplicate legacy text or different sources', async (t) => {
  const { center, setSnapshot } = setup(t, { entries: [{ ...sample('one'), title: 'Same', images: [] }, { ...sample('two'), title: 'Same', images: [] }] });
  await sync(center, 'awesome-gpt-image');
  setSnapshot({ entries: [{ ...sample('url:post:Same'), title: 'Same', images: [] }] });
  const ambiguous = await sync(center, 'awesome-gpt-image'); assert.equal(ambiguous.totalCount, 3);
  const other = await sync(center, 'awesome-gpt4o'); assert.equal(other.addedCount, 1); assert.equal(other.totalCount, 1);
  setSnapshot({ entries: [{ ...sample('url:new-post:Same'), title: 'Same', content: 'Different content', images: [] }] });
  const changed = await sync(center, 'awesome-gpt-image'); assert.equal(changed.addedCount, 1); assert.equal(changed.totalCount, 4);
});

test('manual edits protect imported title/content/images from later synchronization', async (t) => {
  const { center, setSnapshot } = setup(t);
  await sync(center); const prompt = center.listPrompts().items[0]!;
  await center.patchPrompt(prompt.id, { title: '我的修改', content: 'My own prompt', images: [] });
  setSnapshot({ entries: [{ ...sample(), title: '上游更新', content: 'Remote changed' }] });
  const state = await sync(center); const preserved = center.getPrompt(prompt.id);
  assert.equal(state.updatedCount, 0); assert.equal(preserved.title, '我的修改'); assert.equal(preserved.content, 'My own prompt'); assert.deepEqual(preserved.images, []); assert.equal(preserved.localEdited, true);
});

test('image failure preserves text but cannot be reported as a successful complete import; retry fills missing image', async (t) => {
  const { center, failImages } = setup(t);
  failImages(true); const failed = await sync(center);
  assert.equal(failed.status, 'failed'); assert.equal(failed.lastCount, 0); assert.equal(failed.failedCount, 1); assert.equal(failed.lastSuccessAt, null);
  const prompt = center.listPrompts().items[0]!; assert.equal(prompt.content, sample().content); assert.deepEqual(prompt.images, []);
  failImages(false); const retry = await sync(center);
  assert.equal(retry.status, 'success'); assert.equal(retry.updatedCount, 1); assert.equal(center.getPrompt(prompt.id).images.length, 1);
});

test('403 example images are skipped without failing text imports, and a later pull can fill them', async (t) => {
  const { center, imageStatus, setSnapshot } = setup(t, { entries: [sample('a'), sample('b')] });
  imageStatus(403);
  const first = await sync(center);
  assert.equal(first.status, 'success'); assert.equal(first.lastCount, 2); assert.equal(first.failedCount, 0); assert.equal(first.error, '');
  assert.equal(first.addedCount, 2); assert.ok(first.lastSuccessAt);
  const prompt = center.listPrompts().items.find((item) => item.externalId === 'a')!;
  assert.equal(prompt.content, sample('a').content); assert.deepEqual(prompt.images, []);
  setSnapshot({ entries: [sample('a')] }); imageStatus(200);
  const retry = await sync(center);
  assert.equal(retry.status, 'success'); assert.equal(retry.updatedCount, 1);
  assert.equal(center.getPrompt(prompt.id).images.length, 1);
});

test('403 image revalidation keeps cached examples while updating text and preserving creation time', async (t) => {
  const { center, imageStatus, setSnapshot } = setup(t);
  await sync(center);
  const original = center.listPrompts().items[0]!;
  imageStatus(403); setSnapshot({ entries: [{ ...sample(), content: 'Updated text with a forbidden example' }] });
  const updated = await sync(center);
  assert.equal(updated.status, 'success'); assert.equal(updated.failedCount, 0); assert.equal(updated.error, ''); assert.equal(updated.updatedCount, 1);
  const prompt = center.getPrompt(original.id);
  assert.equal(prompt.content, 'Updated text with a forbidden example'); assert.deepEqual(prompt.images, original.images);
  assert.equal(prompt.created_at, original.created_at);
});

test('skipping a 403 example keeps other downloaded images and non-403 failures visible', async (t) => {
  const db = new DatabaseSync(':memory:'); const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-prompt-mixed-'));
  t.after(() => { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  let unavailable = false;
  const center = new PromptCenter({ db, mediaDir, fetcher: async (url) => {
    if (url.endsWith('forbidden.png')) return new Response(null, { status: 403 });
    if (unavailable) return new Response(null, { status: 503 });
    return new Response(PNG);
  }, loadSnapshot: async () => ({ entries: [{ ...sample(), images: ['https://example.com/forbidden.png', 'https://example.com/valid.png'] }] }) });
  const first = await sync(center);
  assert.equal(first.status, 'success'); assert.equal(first.failedCount, 0); assert.equal(center.listPrompts().items[0]!.images.length, 1);
  unavailable = true;
  const second = await sync(center);
  assert.equal(second.status, 'failed'); assert.equal(second.failedCount, 1); assert.match(second.error, /HTTP 503/); assert.doesNotMatch(second.error, /403/);
  assert.equal(center.listPrompts().items[0]!.images.length, 1);
  await assert.rejects(center.cacheImage('https://example.com/forbidden.png'), /HTTP 403/);
});

test('a failed pull keeps the previous success count/time and already imported entries', async (t) => {
  const { center, fail } = setup(t);
  const first = await sync(center); fail(new Error('source offline'));
  const failed = await sync(center);
  assert.equal(failed.status, 'failed'); assert.equal(failed.lastCount, 0); assert.equal(failed.lastSuccessCount, first.lastSuccessCount); assert.equal(failed.lastSuccessAt, first.lastSuccessAt); assert.equal(failed.totalCount, 1);
});

test('duplicate sync requests share one job and the empty adapter result is a failure', async (t) => {
  const { center, loads, setSnapshot } = setup(t);
  center.startSync('banana-prompt-quicker'); center.startSync('banana-prompt-quicker');
  await center.waitForSync('banana-prompt-quicker'); assert.equal(loads(), 1);
  setSnapshot({ entries: [] }); const result = await sync(center); assert.equal(result.status, 'failed'); assert.match(result.error, /没有返回/);
});

test('pagination and source/favorite filters retain complete counts in creation order', async (t) => {
  const { center, db } = setup(t, { entries: [sample('a'), sample('b'), sample('c')] });
  const personal = await center.createPrompt({ title: '个人', content: 'Personal prompt', images: [] });
  db.prepare('UPDATE prompts SET created_at=? WHERE id=?').run('2025-01-01T00:00:00.000Z', personal.id);
  await sync(center);
  const page = center.listPrompts({ source: 'banana-prompt-quicker', limit: 2, offset: 0 });
  assert.equal(page.total, 3); assert.equal(page.items.length, 2); assert.equal(page.hasMore, true);
  const last = center.listPrompts({ source: 'banana-prompt-quicker', limit: 2, offset: 2 }); assert.equal(last.items.length, 1); assert.equal(last.hasMore, false);
  assert.equal(center.listPrompts({ source: 'local' }).total, 1); assert.equal(center.listPrompts().items.at(-1)!.id, personal.id);
  await center.patchPrompt(personal.id, { favorite: true }); assert.equal(center.listPrompts({ favorite: true }).total, 1);
  assert.equal(center.listPrompts().items.at(-1)!.id, personal.id);
});

test('creation order is stable across pagination, edits, favorites and usage updates', async (t) => {
  const { center, db } = setup(t);
  const older = await center.createPrompt({ title: '旧提示词', content: 'older', favorite: true });
  const newer = await center.createPrompt({ title: '新提示词', content: 'newer' });
  const tied = await center.createPrompt({ title: '同时间提示词', content: 'tied' });
  db.prepare('UPDATE prompts SET created_at=? WHERE id=?').run('2026-01-01T00:00:00.000Z', older.id);
  for (const prompt of [newer, tied]) db.prepare('UPDATE prompts SET created_at=? WHERE id=?').run('2026-02-01T00:00:00.000Z', prompt.id);
  await center.patchPrompt(older.id, { content: 'edited', bumpUse: true });
  const expected = [newer.id, tied.id].sort().concat(older.id);
  assert.deepEqual(center.listPrompts().items.map((item) => item.id), expected);
  const pages = [0, 1, 2].map((offset) => center.listPrompts({ limit: 1, offset }).items[0]!.id);
  assert.deepEqual(pages, expected);
});

test('source warnings produce partial success and a restarted syncing state retains earlier success', async (t) => {
  const state = setup(t, { entries: [sample()], warnings: ['one entry detail unavailable'], failedCount: 1 } as SourceSnapshot & { failedCount: number });
  const first = await sync(state.center); assert.equal(first.status, 'partial'); assert.equal(first.lastSuccessCount, 1); assert.equal(first.failedCount, 1);
  const raw: any = state.db.prepare('SELECT state FROM prompt_sources WHERE id=?').get('banana-prompt-quicker');
  state.db.prepare('UPDATE prompt_sources SET state=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(raw.state), status: 'syncing' }), 'banana-prompt-quicker');
  const restarted = new PromptCenter({ db: state.db, mediaDir: state.mediaDir, fetcher: async () => new Response(PNG), loadSnapshot: async () => ({ entries: [] }) });
  const recovered = restarted.listSources()[0]!; assert.equal(recovered.status, 'failed'); assert.equal(recovered.lastSuccessAt, first.lastSuccessAt); assert.equal(recovered.lastSuccessCount, 1);
});

test('structured source failures add to image failures without counting successful entries twice', async (t) => {
  const state = setup(t, { entries: [{ ...sample('complete'), images: [] }, sample('missing-image')], failedCount: 2 } as SourceSnapshot & { failedCount: number });
  state.failImages(true);
  const partial = await sync(state.center);
  assert.equal(partial.status, 'partial'); assert.equal(partial.lastCount, 1); assert.equal(partial.failedCount, 3);
  assert.equal(partial.lastSuccessCount, 1); assert.ok(partial.lastSuccessAt);
  state.setSnapshot({ entries: [sample('missing-image')], failedCount: 2 } as SourceSnapshot & { failedCount: number });
  const failed = await sync(state.center);
  assert.equal(failed.status, 'failed'); assert.equal(failed.lastCount, 0); assert.equal(failed.failedCount, 3);
  assert.equal(failed.lastSuccessAt, partial.lastSuccessAt); assert.equal(failed.lastSuccessCount, partial.lastSuccessCount);
});

test('HTML returned by a remote image endpoint is rejected and cannot become a cached PNG', async (t) => {
  const db = new DatabaseSync(':memory:'); const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-prompt-html-'));
  t.after(() => { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  const center = new PromptCenter({ db, mediaDir, fetcher: async () => new Response('<html>Access denied</html>'), loadSnapshot: async () => ({ entries: [] }) });
  await assert.rejects(center.cacheImage('https://example.com/not-image'), /有效/); assert.deepEqual(fs.readdirSync(mediaDir), []);
});

test('source image revalidation accepts 304 and gives changed bytes at the same URL a new immutable local URL', async (t) => {
  const db = new DatabaseSync(':memory:'); const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-prompt-etag-'));
  t.after(() => { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  let call = 0; const requestedEtags: string[] = [];
  const center = new PromptCenter({ db, mediaDir, fetcher: async (_url, init) => {
    requestedEtags.push(new Headers(init?.headers).get('If-None-Match') ?? ''); call += 1;
    if (call === 2) return new Response(null, { status: 304 });
    return new Response(call === 1 ? PNG : Buffer.concat([PNG, Buffer.from([0])]), { headers: { etag: call === 1 ? 'v1' : 'v2' } });
  }, loadSnapshot: async () => ({ entries: [sample()] }) });
  await sync(center); const original = center.listPrompts().items[0]!;
  await sync(center); assert.equal(center.getPrompt(original.id).images[0], original.images[0]);
  const changed = await sync(center); assert.equal(changed.updatedCount, 1); assert.notEqual(center.getPrompt(original.id).images[0], original.images[0]);
  assert.deepEqual(requestedEtags, ['', 'v1', 'v1']);
});

test('random inspiration includes templates beyond the first 200 list rows without changing usage', (t) => {
  const { center, db } = setup(t, { entries: [] }, () => .999);
  const insert = db.prepare('INSERT INTO prompts(id,title,content,created_at,updated_at) VALUES (?,?,?,?,?)');
  for (let i = 0; i < 260; i += 1) insert.run(`p_${String(i).padStart(3,'0')}`, `Template ${i}`, `Prompt ${i}`, '2026-01-01', '2026-01-01');
  const listed = center.listPrompts(); assert.equal(listed.items.length, 200);
  const random = center.randomPrompt(); assert.equal(random.total, 260); assert.equal(random.available, 260); assert.equal(random.item!.id, 'p_259');
  assert.ok(!listed.items.some(item => item.id === random.item!.id)); assert.equal(center.getPrompt('p_259').use_count, 0);
});

test('random inspiration respects category, source and favorite while preserving template variables', async (t) => {
  const { center, db } = setup(t, { entries: [] }, () => 0);
  const variable = await center.createPrompt({ title: '变量模板', content: 'A {{subject}} in {{place}}', negative: 'avoid {{object}}', category: '测试分类', params: {size:'1024x1024'}, favorite: true });
  const remote = await center.createPrompt({ title: '来源模板', content: 'Remote prompt', category: '测试分类', favorite: true });
  db.prepare('UPDATE prompts SET source_id=? WHERE id=?').run('banana-prompt-quicker', remote.id);
  await center.createPrompt({ title: '其他分类', content: 'Other category', category: '另一分类', favorite: true });
  await center.createPrompt({ title: '非收藏', content: 'Unfavored', category: '测试分类' });
  const picked = center.randomPrompt({ category: '测试分类', source: 'local', favorite: true });
  assert.equal(picked.total, 1); assert.equal(picked.item!.id, variable.id); assert.equal(picked.item!.content, 'A {{subject}} in {{place}}'); assert.equal(picked.item!.negative, 'avoid {{object}}'); assert.deepEqual(picked.item!.params,{size:'1024x1024'});
  assert.equal(center.getPrompt(variable.id).use_count, 0);
  assert.equal(center.randomPrompt({source:'banana-prompt-quicker',favorite:true}).item!.id,remote.id);
  await center.patchPrompt(variable.id,{bumpUse:true}); assert.equal(center.getPrompt(variable.id).use_count,1);
});

test('random inspiration avoids recent candidates and relaxes oldest exclusions only when exhausted', (t) => {
  const { center, db } = setup(t, { entries: [] }, () => 0);
  const insert=db.prepare('INSERT INTO prompts(id,title,content,created_at,updated_at) VALUES (?,?,?,?,?)');
  for(const id of ['a','b','c'])insert.run(id,id,`Prompt ${id}`,'2026-01-01','2026-01-01');
  assert.equal(center.randomPrompt({exclude:['a','b']}).item!.id,'c');
  const exhausted=center.randomPrompt({exclude:['a','b','c']}); assert.equal(exhausted.item!.id,'a'); assert.equal(exhausted.available,1); assert.equal(exhausted.total,3);
  assert.equal(center.randomPrompt({exclude:['a','a','b']}).item!.id,'c');
});

test('random inspiration handles empty, filtered empty and single-candidate libraries', async (t) => {
  const { center, db }=setup(t,{entries:[]},()=>1); assert.deepEqual(center.randomPrompt(),{item:null,total:0,available:0});
  db.prepare('INSERT INTO prompts(id,title,content,created_at,updated_at) VALUES (?,?,?,?,?)').run('blank','Blank','   ','2026-01-01','2026-01-01');
  assert.equal(center.randomPrompt().item,null);
  const single=await center.createPrompt({title:'唯一模板',content:'Single prompt'}); assert.equal(center.randomPrompt({exclude:[single.id]}).item!.id,single.id);
  assert.deepEqual(center.randomPrompt({category:'无此分类'}),{item:null,total:0,available:0});
});

for (const hiddenDirectory of [false, true]) test(`prompt example images serve from ${hiddenDirectory ? 'hidden' : 'regular'} storage and errors are not cached`, async t => {
  const db = new DatabaseSync(':memory:');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-prompt-images-routes-'));
  const mediaDir = hiddenDirectory ? path.join(root, '.cache', 'prompt-images') : root;
  const app = express(); app.use(express.json());
  registerPromptCenter(app, { db, mediaDir, fetcher: async () => new Response(null, { status: 404 }) });
  app.use((failure: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(failure.status || 500).json({ error: { message: failure.message } }); });
  const server = http.createServer(app); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => { await new Promise<void>((resolve, reject) => server.close(failure => failure ? reject(failure) : resolve())); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const uploaded = await fetch(base + '/api/prompt-images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'data:image/png;base64,' + PNG.toString('base64') }) });
  assert.equal(uploaded.status, 200); const info = await uploaded.json() as { url: string };
  const image = await fetch(base + info.url); assert.equal(image.status, 200); assert.match(image.headers.get('content-type') || '', /image\/png/); assert.equal(image.headers.get('cache-control'), 'public, max-age=31536000, immutable'); assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
  for (const name of ['missing.png', 'a'.repeat(64) + '.png']) {
    const missing = await fetch(base + '/files/prompt-images/' + name); assert.equal(missing.status, 404); assert.equal(missing.headers.get('cache-control'), 'no-store');
  }
  const directoryName = 'b'.repeat(64) + '.png'; fs.mkdirSync(path.join(mediaDir, directoryName));
  const unreadable = await fetch(base + '/files/prompt-images/' + directoryName); assert.equal(unreadable.ok, false); assert.equal(unreadable.headers.get('cache-control'), 'no-store');
});

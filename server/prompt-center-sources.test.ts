import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PromptCenter, PromptCenterError } from './prompt-center.ts';
import { inferSourceConfig } from './prompt-sources/catalog.ts';
import { parseJsonFeed } from './prompt-sources/json.ts';
import type { SourceFetcher } from './prompt-sources/types.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6VioAAAAASUVORK5CYII=', 'base64');

function setup(t: any) {
  const db = new DatabaseSync(':memory:');
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-sources-'));
  const feed = [
    { id: 'a1', title: '海边写真', prompt: 'Complete prompt A', image: 'https://cdn.example.com/a.png', category: 'Photography & Realism', author: 'Amy' },
    { id: 'a2', title: '海报排版样例', prompt: 'Complete prompt B', images: ['https://cdn.example.com/b.png'], category: 'Posters & Typography' },
  ];
  const fetcher = (async (url: string) => {
    if (url === 'https://example.com/prompts.json') return Response.json(feed);
    if (url.startsWith('https://cdn.example.com/')) return new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } });
    return new Response('not found', { status: 404 });
  }) as SourceFetcher;
  const center = new PromptCenter({ db, mediaDir, fetcher });
  t.after(() => { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }); });
  return { db, mediaDir, center, fetcher, feed };
}

test('built-in sources are seeded as editable records, including the new YaFeng source', (t) => {
  const { center } = setup(t);
  const sources = center.listSources();
  assert.equal(sources.length, 9);
  const yafeng = sources.find((source) => source.id === 'yafeng')!;
  assert.equal(yafeng.name, 'YaFeng 创意提示词库');
  assert.equal(yafeng.url, 'https://yafeng.me/');
  assert.equal(yafeng.adapter, 'yafeng');
  assert.equal(yafeng.builtin, true);
  assert.equal(yafeng.typeLabel, 'YaFeng 提示词库');
  assert.ok(yafeng.note.includes('yafeng.me'));
  const david = sources.find((source) => source.id === 'davidwu-gpt-image2')!;
  assert.equal(david.adapter, 'github-json');
  assert.equal(david.typeLabel, 'GitHub 仓库');
});

test('custom JSON source can be added, edited, synced and cached locally with normalized categories', async (t) => {
  const { center, mediaDir } = setup(t);
  const created = center.createSource({ name: '我的 JSON 源', url: 'https://example.com/prompts.json', note: '自定义来源' });
  assert.equal(created.adapter, 'json');
  assert.equal(created.builtin, false);
  assert.equal(created.status, 'idle');

  center.startSync(created.id);
  await center.waitForSync(created.id);
  const synced = center.listSources().find((source) => source.id === created.id)!;
  assert.equal(synced.status, 'success');
  assert.equal(synced.totalCount, 2);
  assert.equal(synced.addedCount, 2);
  const items = center.listPrompts({ source: created.id, limit: 48 }).items;
  assert.equal(items.length, 2);
  const portrait = items.find((item: any) => item.title === '海边写真')!;
  assert.equal(portrait.category, '人像摄影');
  assert.equal(portrait.sourceName, '我的 JSON 源');
  assert.equal(items.find((item: any) => item.title === '海报排版样例')!.category, '海报设计');
  // 图片缓存到本机 mediaDir，提示词文本保存在本地 SQLite
  assert.match(portrait.images[0], /^\/files\/prompt-images\/[a-f0-9]{64}\.png$/);
  const localName = decodeURIComponent(portrait.images[0].slice('/files/prompt-images/'.length));
  assert.ok(fs.existsSync(path.join(mediaDir, localName)));
  assert.equal(fs.readFileSync(path.join(mediaDir, localName)).equals(PNG), true);
  assert.equal(portrait.content, 'Complete prompt A');

  // 再次拉取不会重复新增
  center.startSync(created.id);
  await center.waitForSync(created.id);
  const again = center.listSources().find((source) => source.id === created.id)!;
  assert.equal(again.totalCount, 2);
  assert.equal(again.addedCount, 0);

  // 编辑名称、备注与上限不影响抓取配置
  const renamed = center.updateSource(created.id, { name: '改名后的来源', note: '新备注', maxItems: 1 });
  assert.equal(renamed.name, '改名后的来源');
  assert.equal(renamed.note, '新备注');
  assert.equal(renamed.maxItems, 1);
  assert.equal(renamed.adapter, 'json');

  // 修改链接后自动重新识别类型
  const moved = center.updateSource(created.id, { url: 'https://yafeng.me/' });
  assert.equal(moved.adapter, 'yafeng');
  assert.equal(moved.typeLabel, 'YaFeng 提示词库');
  assert.equal(moved.status, 'idle');
  assert.equal(moved.totalCount, 2);
});

test('source CRUD validates input and deleting a built-in does not resurrect it on restart', async (t) => {
  const { db, mediaDir, center } = setup(t);
  assert.throws(() => center.createSource({ name: '', url: 'https://example.com/prompts.json' }), (error: any) => error instanceof PromptCenterError && error.status === 400);
  assert.throws(() => center.createSource({ name: '未知', url: 'https://example.org/some-page' }), (error: any) => error instanceof PromptCenterError && error.message.includes('无法自动识别'));
  assert.throws(() => center.updateSource('banana-prompt-quicker', { url: 'https://example.org/some-page' }), (error: any) => error instanceof PromptCenterError && error.status === 400);

  const removed = center.deleteSource('banana-prompt-quicker');
  assert.equal(removed.ok, true);
  assert.equal(center.listSources().some((source) => source.id === 'banana-prompt-quicker'), false);
  const restarted = new PromptCenter({ db, mediaDir, fetcher: async () => new Response('', { status: 404 }) });
  assert.equal(restarted.listSources().some((source) => source.id === 'banana-prompt-quicker'), false);
  assert.equal(restarted.listSources().length, 8);
});

test('deleting a source keeps local prompts by default, or removes prompts and versions when requested', async (t) => {
  const { db, center } = setup(t);
  const first = center.createSource({ name: '来源一', url: 'https://example.com/prompts.json' });
  center.startSync(first.id); await center.waitForSync(first.id);
  const before = center.listPrompts({ limit: 48, source: first.id }).items;
  assert.equal(before.length, 2);
  center.deleteSource(first.id, false);
  assert.equal(center.listSources().some((source) => source.id === first.id), false);
  assert.equal(center.listPrompts({ source: first.id, limit: 48 }).total, 2);
  const preserved = center.getPrompt(before[0].id);
  assert.equal(preserved.sourceName, '已移除来源');
  assert.ok(center.listPrompts({ limit: 48 }).items.some((item: any) => item.id === before[0].id));

  const second = center.createSource({ name: '来源二', url: 'https://example.com/prompts.json' });
  center.startSync(second.id); await center.waitForSync(second.id);
  // 同 feed 的条目此前已属于来源一，这里换一个来源 ID 后应新建条目
  const owned = center.listPrompts({ source: second.id, limit: 48 }).items;
  assert.equal(owned.length, 2);
  const versionsBefore = Number((db.prepare('SELECT COUNT(*) AS n FROM prompt_versions WHERE prompt_id = ?').get(owned[0].id) as any).n);
  assert.ok(versionsBefore >= 1);
  const result = center.deleteSource(second.id, true);
  assert.equal(result.deletedPrompts, 2);
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM prompt_versions WHERE prompt_id = ?').get(owned[0].id) as any).n), 0);
  assert.throws(() => center.getPrompt(owned[0].id), (error: any) => error instanceof PromptCenterError && error.status === 404);
});

test('startSync rejects deleted or unknown sources and syncing sources cannot be deleted', async (t) => {
  const { center } = setup(t);
  assert.throws(() => center.startSync('missing-source'), (error: any) => error instanceof PromptCenterError && error.status === 404);
  const created = center.createSource({ name: '慢来源', url: 'https://example.com/prompts.json' });
  center.startSync(created.id);
  assert.throws(() => center.deleteSource(created.id), (error: any) => error instanceof PromptCenterError && error.status === 409);
  await center.waitForSync(created.id);
});

test('legacy categories are migrated to broad categories on startup', (t) => {
  const { db, mediaDir } = setup(t);
  const stamp = new Date().toISOString();
  db.prepare(`INSERT INTO prompts (id,title,category,content,source_id,external_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run('p_old_imported', '海报设计', 'Posters & Typography', 'Old imported prompt', 'awesome-gpt-image', 'legacy-1', stamp, stamp);
  db.prepare(`INSERT INTO prompts (id,title,category,content,source_id,external_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run('p_personal', '海边少女', '海边写真', 'My prompt', null, '', stamp, stamp);
  db.prepare('DELETE FROM prompt_meta WHERE key = ?').run('prompt_categories_v3');
  const restarted = new PromptCenter({ db, mediaDir, fetcher: async () => new Response('', { status: 404 }) });
  assert.equal(restarted.getPrompt('p_old_imported').category, '海报设计');
  assert.equal(restarted.getPrompt('p_old_imported').sourceName, 'Awesome GPT Image');
  assert.equal(restarted.getPrompt('p_personal').category, '人像摄影');
});

test('v4 reclassifies imported broad categories once while preserving manual edits and timestamps', (t) => {
  const { db, mediaDir } = setup(t);
  const stamp = '2026-01-02T00:00:00.000Z';
  const insert = db.prepare(`INSERT INTO prompts (id,title,category,content,source_id,external_id,local_edited,favorite,use_count,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  insert.run('p_building', '现代博物馆建筑摄影', '人像摄影', 'Photorealistic wide-angle architecture photograph of a modern museum facade, concrete walls, no people.', 'awesome-gpt-image', 'building', 0, 1, 7, stamp, stamp);
  insert.run('p_portrait', '雨夜人像写真', '场景建筑', 'A cinematic portrait of a young woman standing on a city street, detailed face and skin, blurred buildings in the background.', 'awesome-gpt-image', 'portrait', 0, 0, 0, stamp, stamp);
  insert.run('p_edited', '雨夜人像写真', '场景建筑', 'Portrait of a young woman', 'awesome-gpt-image', 'edited', 1, 1, 3, stamp, stamp);
  insert.run('p_local', '雨夜人像写真', '自定义分类', 'Portrait of a young woman', null, '', 0, 0, 0, stamp, stamp);
  db.prepare('DELETE FROM prompt_meta WHERE key = ?').run('prompt_categories_v4');
  const restarted = new PromptCenter({ db, mediaDir, fetcher: async () => new Response(null, { status: 404 }) });
  const building = restarted.getPrompt('p_building');
  assert.equal(building.category, '场景建筑'); assert.equal(building.favorite, true); assert.equal(building.use_count, 7);
  assert.equal(building.created_at, stamp); assert.equal(building.updated_at, stamp);
  assert.equal(restarted.getPrompt('p_portrait').category, '人像摄影');
  assert.equal(restarted.getPrompt('p_edited').category, '场景建筑'); assert.equal(restarted.getPrompt('p_edited').localEdited, true);
  assert.equal(restarted.getPrompt('p_local').category, '自定义分类');
  assert.ok(db.prepare('SELECT value FROM prompt_meta WHERE key=?').get('prompt_categories_v4'));
  db.prepare('UPDATE prompts SET category=? WHERE id=?').run('海报设计', 'p_building');
  const again = new PromptCenter({ db, mediaDir, fetcher: async () => new Response(null, { status: 404 }) });
  assert.equal(again.getPrompt('p_building').category, '海报设计');
});

test('category migrations preserve locally edited imports even without earlier migration markers', (t) => {
  const { db, mediaDir } = setup(t);
  const stamp = '2026-01-02T00:00:00.000Z';
  db.prepare(`INSERT INTO prompts (id,title,category,content,source_id,external_id,local_edited,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('p_manually_categorized', '人物写真', '我的自定义分类', 'Portrait of a woman', 'awesome-gpt-image', 'edited', 1, stamp, stamp);
  db.prepare('DELETE FROM prompt_meta WHERE key IN (?,?)').run('prompt_categories_v3', 'prompt_categories_v4');
  const restarted = new PromptCenter({ db, mediaDir, fetcher: async () => new Response(null, { status: 404 }) });
  assert.equal(restarted.getPrompt('p_manually_categorized').category, '我的自定义分类');
});

test('source config inference supports GitHub repos/files, YaFeng, JSON feeds and rejects unknown pages', () => {
  assert.deepEqual(inferSourceConfig('https://github.com/ZeroLu/awesome-gpt-image'), { adapter: 'github-markdown', config: { repo: 'ZeroLu/awesome-gpt-image', file: 'README.md' } });
  assert.deepEqual(inferSourceConfig('https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts'), { adapter: 'github-json', config: { repo: 'davidwuw0811-boop/awesome-gpt-image2-prompts', file: 'prompts.json', format: 'david' } });
  assert.deepEqual(inferSourceConfig('https://github.com/new-user/prompt-collection'), { adapter: 'github-markdown', config: { repo: 'new-user/prompt-collection', file: 'README.md' } });
  assert.deepEqual(inferSourceConfig('https://raw.githubusercontent.com/new-user/prompt-collection/main/prompts.json'), { adapter: 'json', config: { url: 'https://raw.githubusercontent.com/new-user/prompt-collection/main/prompts.json' } });
  assert.deepEqual(inferSourceConfig('https://yafeng.me/prompt/5ef49572.html'), { adapter: 'yafeng', config: { siteUrl: 'https://yafeng.me' } });
  assert.deepEqual(inferSourceConfig('https://example.com/feed.json'), { adapter: 'json', config: { url: 'https://example.com/feed.json' } });
  assert.throws(() => inferSourceConfig('https://example.org/some-page'), /无法自动识别/);
  assert.throws(() => inferSourceConfig('ftp://example.com/feed.json'), /仅支持 HTTP/);
});

test('generic JSON feed parser supports array/object wrappers and resolves relative images', () => {
  const snapshot = parseJsonFeed({ items: [
    { id: 7, title: '样例', content: 'Prompt text', image: '/img/7.png', tags: ['3D', '潮玩'], author: { name: 'Bob' }, updated_at: '2026-01-02' },
    { title: '缺正文', image: 'x.png' },
    { id: 7, title: '重复', content: 'Duplicate id', image: 'https://cdn.example.com/7.png' },
  ] }, 'https://cdn.example.com/data/feed.json');
  assert.equal(snapshot.entries.length, 1);
  assert.equal(snapshot.failedCount, 1);
  const entry = snapshot.entries[0]!;
  assert.equal(entry.externalId, '7');
  assert.equal(entry.images[0], 'https://cdn.example.com/img/7.png');
  assert.equal(entry.category, '3D / 潮玩');
  assert.equal(entry.author, 'Bob');
  assert.equal(entry.updatedAt, '2026-01-02');
});

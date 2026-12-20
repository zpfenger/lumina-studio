import assert from 'node:assert/strict';
import test from 'node:test';
import { extractAssignedJson, fetchYafengSource, parseYafengDetail, parseYafengHome, parseYafengSitemap } from './yafeng.ts';
import type { SourceFetcher, SourceLoadContext, PromptSourceRecord } from './types.ts';

const SITE = 'https://yafeng.me';
const sitemap = `<?xml version="1.0" encoding="UTF-8"?><urlset>
<url><loc>https://yafeng.me/</loc><lastmod>2026-12-20</lastmod></url>
<url><loc>https://yafeng.me/prompt/aaa111.html</loc><lastmod>2026-12-20</lastmod></url>
<url><loc>https://yafeng.me/prompt/bbb222.html</loc><lastmod>2026-12-18</lastmod></url>
<url><loc>https://yafeng.me/prompt/ccc333.html</loc><lastmod>2026-12-15</lastmod></url>
</urlset>`;

const homeHtml = `<html><body><script>window.__YAFENG_SNAPSHOT__=${JSON.stringify({
  generatedAt: '2026-12-20T09:25:08.266Z',
  categories: [{ id: 1, name: '写真人像' }],
  data: [
    { id: 'ddd444', title: '首页最新', date: '2026-12-20', imageUrl: '["https://tvax2.sinaimg.cn/large/new.jpg"]' },
    { id: 'aaa111', title: '旧条目重复', date: '2026-12-20' },
  ],
  pagination: { total: 4, page: 1, limit: 50, hasMore: true },
})};</script></body></html>`;

function detailHtml(post: Record<string, unknown>) {
  return `<html><body><script>window.__YAFENG_INITIAL_POST__=${JSON.stringify(post)};</script></body></html>`;
}

const postA = {
  id: 'aaa111', status: 1, title: '杂志写真风高马尾少女咖啡馆写真', category: '写真人像',
  imageUrl: '["https://tvax2.sinaimg.cn/large/a.jpg","https://tvax2.sinaimg.cn/large/b.jpg"]',
  descriptionCN: '中文描述', promptEN: 'English prompt with {braces} and "quotes"', date: '2026-12-20',
};
const postB = { id: 'bbb222', status: 1, title: '东亚女性居家慵懒氛围自拍人像', category: '写真人像', imageUrl: 'https://tvax2.sinaimg.cn/large/b.jpg', descriptionCN: '只有中文描述', promptEN: '', date: '2026-12-18' };
const postC = { id: 'ccc333', status: 1, title: '粉色连帽衫女子与秋季都市生活四宫格拼图', category: '摄影街拍', imageUrl: '["https://tvax2.sinaimg.cn/large/c.jpg"]', descriptionCN: '', promptEN: 'Collage prompt', date: '2026-12-15' };
const postD = { id: 'ddd444', status: 1, title: '首页最新条目', category: '海报排版', imageUrl: '["https://tvax2.sinaimg.cn/large/new.jpg"]', descriptionCN: '', promptEN: 'Newest prompt', date: '2026-12-20' };

function makeFetcher(posts: Record<string, any>, calls: string[]): SourceFetcher {
  return (async (url: string) => {
    calls.push(url);
    if (url === `${SITE}/sitemap.xml`) return new Response(sitemap, { status: 200 });
    if (url === `${SITE}/`) return new Response(homeHtml, { status: 200 });
    const id = /\/prompt\/([^/.]+)\.html$/.exec(url)?.[1];
    if (id && posts[id]) return new Response(detailHtml(posts[id]), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as SourceFetcher;
}

function sourceRecord(maxItems = 0): PromptSourceRecord {
  return { id: 'yafeng', name: 'YaFeng', url: `${SITE}/`, note: '', adapter: 'yafeng', config: { siteUrl: SITE }, builtin: true, sort: 1, maxItems, createdAt: '', updatedAt: '' };
}

test('parses sitemap, home snapshot and detail payloads including braces and quotes inside prompt text', () => {
  const pages = parseYafengSitemap(sitemap, SITE);
  assert.deepEqual(pages.map((page) => [page.id, page.lastmod]), [['aaa111', '2026-12-20'], ['bbb222', '2026-12-18'], ['ccc333', '2026-12-15']]);
  const home = parseYafengHome(homeHtml, SITE)!;
  assert.deepEqual(home.pages.map((page) => page.id), ['ddd444', 'aaa111']);
  assert.equal(home.total, 4);
  const post = parseYafengDetail(detailHtml(postA))!;
  assert.equal(post.promptEN, postA.promptEN);
  const extracted = extractAssignedJson('foo <script>window.X = {"a":"}{","b":[1,2]};</script>', 'X');
  assert.deepEqual(extracted, { a: '}{', b: [1, 2] });
});

test('merges home + sitemap, skips unchanged entries and caches image headers for Weibo-hosted covers', async () => {
  const calls: string[] = [];
  const fetcher = makeFetcher({ aaa111: postA, bbb222: postB, ccc333: postC, ddd444: postD }, calls);
  const existing = new Map([
    ['ccc333', { updatedAt: '2026-12-15', complete: true }],
    ['ddd444', { updatedAt: '2026-12-20', complete: true }],
  ]);
  const progress: [number, number][] = [];
  const context: SourceLoadContext = { source: sourceRecord(), existing, report: (done, total) => progress.push([done, total]) };
  const snapshot = await fetchYafengSource({ siteUrl: SITE }, fetcher, context);
  assert.equal(snapshot.unchangedCount, 2);
  assert.equal(snapshot.failedCount, 0);
  assert.deepEqual(snapshot.entries.map((entry) => entry.externalId), ['aaa111', 'bbb222']);
  const first = snapshot.entries[0]!;
  assert.equal(first.title, postA.title);
  assert.equal(first.content, postA.promptEN);
  assert.equal(first.category, '写真人像');
  assert.deepEqual(first.images, ['https://tvax2.sinaimg.cn/large/a.jpg', 'https://tvax2.sinaimg.cn/large/b.jpg']);
  assert.equal(first.sourceUrl, `${SITE}/prompt/aaa111.html`);
  assert.equal(first.updatedAt, '2026-12-20');
  assert.equal(snapshot.entries[1]!.content, '只有中文描述');
  assert.equal(snapshot.entries[1]!.updatedAt, '2026-12-18');
  assert.deepEqual(snapshot.imageHeaders, { Referer: 'https://weibo.com/' });
  assert.ok(!calls.some((url) => url.includes('ccc333') || url.includes('ddd444')));
  assert.deepEqual(progress.at(-1), [4, 4]);
});

test('all-unchanged pull returns unchangedCount without fetching details, and maxItems limits latest pages', async () => {
  const calls: string[] = [];
  const fetcher = makeFetcher({ aaa111: postA, bbb222: postB, ccc333: postC, ddd444: postD }, calls);
  const allExisting = new Map([
    ['aaa111', { updatedAt: '2026-12-20', complete: true }],
    ['bbb222', { updatedAt: '2026-12-18', complete: true }],
    ['ccc333', { updatedAt: '2026-12-15', complete: true }],
    ['ddd444', { updatedAt: '2026-12-20', complete: true }],
  ]);
  const unchanged = await fetchYafengSource({ siteUrl: SITE }, fetcher, { source: sourceRecord(), existing: allExisting });
  assert.equal(unchanged.entries.length, 0);
  assert.equal(unchanged.unchangedCount, 4);
  assert.ok(!calls.some((url) => url.includes('/prompt/')));

  const limitedCalls: string[] = [];
  const limited = await fetchYafengSource({ siteUrl: SITE }, makeFetcher({ aaa111: postA, bbb222: postB, ccc333: postC, ddd444: postD }, limitedCalls), { source: sourceRecord(2), existing: new Map() });
  assert.deepEqual(limited.entries.map((entry) => entry.externalId), ['ddd444', 'aaa111']);
  assert.equal(limitedCalls.filter((url) => url.includes('/prompt/')).length, 2);
});

test('unavailable detail pages are counted as failures while the remaining entries still return', async () => {
  const calls: string[] = [];
  const fetcher = makeFetcher({ aaa111: postA, ddd444: postD }, calls);
  const snapshot = await fetchYafengSource({ siteUrl: SITE }, fetcher, { source: sourceRecord(), existing: new Map() });
  assert.deepEqual(snapshot.entries.map((entry) => entry.externalId), ['ddd444', 'aaa111']);
  assert.equal(snapshot.failedCount, 2);
  assert.match(snapshot.warnings![0]!, /2 条页面拉取失败/);
});

test('missing sitemap still falls back to home snapshot entries', async () => {
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(url);
    if (url === `${SITE}/`) return new Response(homeHtml, { status: 200 });
    if (url.includes('ddd444')) return new Response(detailHtml(postD), { status: 200 });
    return new Response('bad gateway', { status: 502 });
  }) as SourceFetcher;
  const snapshot = await fetchYafengSource({ siteUrl: SITE }, fetcher, { source: sourceRecord(), existing: new Map() });
  assert.deepEqual(snapshot.entries.map((entry) => entry.externalId), ['ddd444']);
  assert.equal(snapshot.failedCount, 1);
  assert.match(snapshot.warnings!.join('；'), /sitemap|502/);
});

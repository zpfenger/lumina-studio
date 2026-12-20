import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWebSource } from './web.ts';
import type { SourceFetcher } from './types.ts';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('Banana imports prompt, preview and reference images and keeps identity through text updates', async () => {
  const fixture = [{
    title: '苹果风格海报', prompt: '参考设计风格，生成产品海报。', author: 'Official',
    preview: 'https://cdn.jsdelivr.net/gh/glidea/banana-prompt-quicker@main/images/apple.png',
    reference_image_urls: ['https://cdn.jsdelivr.net/gh/glidea/banana-prompt-quicker@main/images/apple_ref1.jpg'],
    category: '工作', sub_category: '海报',
  }];
  const first = await fetchWebSource('banana-prompt-quicker', async (url) => {
    assert.equal(url, 'https://raw.githubusercontent.com/glidea/banana-prompt-quicker/main/prompts.json');
    return json(fixture);
  });
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0]!.content, fixture[0]!.prompt);
  assert.equal(first.entries[0]!.images.length, 2);
  assert.equal(first.entries[0]!.category, '工作 / 海报');
  fixture[0]!.prompt = '更新后的产品海报提示词';
  const updated = await fetchWebSource('banana-prompt-quicker', async () => json(fixture));
  assert.equal(updated.entries[0]!.externalId, first.entries[0]!.externalId);
});

test('Banana rejects changed schema and reports missing or duplicate content', async () => {
  await assert.rejects(fetchWebSource('banana-prompt-quicker', async () => json({ items: [] })), /格式已变化/);
  const result = await fetchWebSource('banana-prompt-quicker', async () => json([
    { title: '海报', prompt: '图片内容', preview: 'javascript:bad' },
    { title: '海报', prompt: '重复内容' },
    { title: '无文本', prompt: '' },
  ]));
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.entries[0]!.images, []);
  assert.match(result.warnings![0]!, /1 条/);
  assert.equal((result as { failedCount?: number }).failedCount, 1);
});

test('ComfyUI traverses public list pages and retrieves positive/negative text from each detail', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher: SourceFetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/list')) {
      const request = JSON.parse(String(init?.body));
      assert.equal(init?.method, 'POST');
      assert.equal(request.pageSize, 50);
      return json({ success: true, result: { total: 3, pageSize: 2, datas: request.pageNumber === 1
        ? [{ id: 65, title: '条目一', positive: null }, { id: 58, title: '条目二', positive: null }]
        : [{ id: 286, title: '条目三', positive: null }] } });
    }
    const id = new URL(url).searchParams.get('id');
    return json({ success: true, result: {
      id: Number(id), title: `完整条目 ${id}`, positive: `完整正向文本 ${id}`, negative: '模糊、水印',
      frontCover: `https://img.alicdn.com/example-${id}.png`, models: 'Krea2', author: { nickname: '作者' },
    } });
  };
  const result = await fetchWebSource('comfyui-prompts', fetcher);
  assert.equal(result.entries.length, 3);
  assert.equal(calls.filter((call) => call.url.endsWith('/list')).length, 2);
  assert.equal(calls.filter((call) => call.url.includes('/details?')).length, 3);
  assert.deepEqual(result.entries.map((entry) => entry.externalId), ['65', '58', '286']);
  assert.equal(result.entries[0]!.content, '完整正向文本 65');
  assert.equal(result.entries[0]!.negative, '模糊、水印');
  assert.equal(result.entries[0]!.sourceUrl, 'https://comfyit.cn/prompt/65');
  assert.deepEqual(result.entries[0]!.images, ['https://img.alicdn.com/example-65.png']);
});

test('ComfyUI does not import titles as prompts when details fail or are private', async () => {
  const result = await fetchWebSource('comfyui-prompts', async (url) => {
    if (url.endsWith('/list')) return json({ success: true, result: { total: 2, pageSize: 50, datas: [{ id: 1, title: '仅标题' }, { id: 2 }] } });
    if (url.endsWith('id=1')) return json({ success: false, message: '请登录' });
    return json({ success: true, result: { positive: '公开文本', frontCover: 'https://example.com/cover.png' } });
  });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]!.externalId, '2');
  assert.match(result.warnings![0]!, /1 条详情未拉取成功/);
  assert.equal((result as { failedCount?: number }).failedCount, 1);
  const failed = await fetchWebSource('comfyui-prompts', async (url) => url.endsWith('/list')
    ? json({ success: true, result: { total: 1, pageSize: 50, datas: [{ id: 1 }] } })
    : json({ success: true, result: { title: '只有标题', positive: null } }));
  assert.equal(failed.entries.length, 0);
  assert.equal((failed as { failedCount?: number }).failedCount, 1);
});

test('Banana duplicate identities are normal deduplication, not failed imports', async () => {
  const result = await fetchWebSource('banana-prompt-quicker', async () => json([
    { title: '相同条目', author: '作者', prompt: '完整内容' },
    { title: '相同条目', author: '作者', prompt: '完整内容' },
  ]));
  assert.equal(result.entries.length, 1);
  assert.equal((result as { failedCount?: number }).failedCount, 0);
  assert.deepEqual(result.warnings, []);
});

test('web adapters surface HTTP failures and invalid source IDs', async () => {
  await assert.rejects(fetchWebSource('banana-prompt-quicker', async () => json({}, 503)), /HTTP 503/);
  await assert.rejects(fetchWebSource('unknown', async () => json([])), /不支持/);
});

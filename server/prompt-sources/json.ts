import { createHash } from 'node:crypto';
import type { SourceEntry, SourceFetcher, SourceSnapshot } from './types.ts';

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function rowsOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['data', 'items', 'prompts', 'results', 'list', 'records']) {
      const nested = (value as Record<string, unknown>)[key];
      if (Array.isArray(nested)) return nested;
    }
  }
  throw new Error('JSON 来源格式已变化：未找到提示词数组（支持数组或 { data/items/prompts/results/list: [...] }）');
}

function imageList(row: any, base: string): string[] {
  const raw: unknown[] = [];
  const push = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(push);
    else if (typeof value === 'string' && value.trim()) raw.push(value.trim());
  };
  for (const key of ['images', 'imageUrls', 'image_urls', 'reference_image_urls']) push(row?.[key]);
  for (const key of ['image', 'preview', 'cover', 'thumbnail', 'imageUrl', 'image_url', 'thumbnailUrl']) push(row?.[key]);
  const urls: string[] = [];
  for (const item of raw) {
    const value = String(item);
    if (value.startsWith('data:')) continue;
    try {
      const url = new URL(value, base);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !urls.includes(url.href)) urls.push(url.href);
    } catch { /* skip malformed image url */ }
  }
  return urls;
}

/** 通用 JSON 提示词源：适配 [{ title, prompt/content/text, images, category, author, url }] 这类简单数据。 */
export function parseJsonFeed(value: unknown, feedUrl: string): SourceSnapshot {
  const rows = rowsOf(value);
  const entries: SourceEntry[] = [];
  const seen = new Set<string>();
  let failedCount = 0;
  rows.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') { failedCount += 1; return; }
    const row = raw as Record<string, any>;
    const content = text(row.prompt) || text(row.content) || text(row.text) || text(row.positive) || text(row.prompt_en) || text(row.prompt_cn);
    if (!content) { failedCount += 1; return; }
    const title = text(row.title) || text(row.name) || text(row.title_cn) || content.split('\n')[0]!.slice(0, 32);
    const author = typeof row.author === 'string' ? text(row.author) : text(row.author?.name) || text(row.username) || text(row.sourceLabel);
    const idPart = text(row.id) || text(row.external_id) || text(row.uuid) || text(row.slug) || text(row.url) || text(row.link);
    const externalId = idPart ? String(idPart) : hash(JSON.stringify([title, author, content]));
    if (seen.has(externalId)) return;
    seen.add(externalId);
    let sourceUrl = feedUrl;
    for (const key of ['sourceUrl', 'source_url', 'url', 'link', 'githubUrl']) {
      const candidate = text(row[key]);
      if (!candidate) continue;
      try { const url = new URL(candidate, feedUrl); if (/^https?:$/.test(url.protocol)) { sourceUrl = url.href; break; } } catch { /* ignore */ }
    }
    const categoryValue = Array.isArray(row.tags) ? row.tags.map(text).filter(Boolean).join(' / ') : text(row.category) || text(row.cat) || text(row.category_cn);
    const updatedRaw = text(row.updated_at) || text(row.updatedAt) || text(row.modified) || text(row.date) || text(row.publishedAt);
    const sourceIndex = text(row.id) ? String(row.id) : String(index);
    entries.push({
      externalId: externalId || sourceIndex,
      title,
      content,
      negative: text(row.negative) || text(row.negative_prompt) || text(row.negativePrompt) || undefined,
      images: imageList(row, feedUrl),
      category: categoryValue || undefined,
      sourceUrl,
      author: author || undefined,
      updatedAt: updatedRaw || undefined,
    });
  });
  return { entries, failedCount };
}

export async function fetchJsonFeedSource(config: Record<string, any>, fetcher: SourceFetcher): Promise<SourceSnapshot> {
  const url = String(config.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('JSON 来源配置缺少有效的地址');
  const response = await fetcher(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`JSON 来源请求失败（HTTP ${response.status}）`);
  let data: unknown;
  try { data = await response.json(); } catch { throw new Error('JSON 来源返回了无效 JSON'); }
  const snapshot = parseJsonFeed(data, url);
  if (!snapshot.entries.length) throw new Error(snapshot.warnings?.join('；') || 'JSON 来源没有返回可导入的提示词');
  return snapshot;
}

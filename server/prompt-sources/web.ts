import type { SourceEntry, SourceFetcher, SourceSnapshot } from './types.ts';

const BANANA_DATA = 'https://raw.githubusercontent.com/glidea/banana-prompt-quicker/main/prompts.json';
const COMFY_API = 'https://api.comfyit.cn/promptPlaza';

function nonempty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function imageUrls(values: unknown[]): string[] {
  const urls: string[] = [];
  for (const value of values) {
    const raw = nonempty(value);
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') urls.push(url.href);
    } catch { /* Skip malformed source image addresses. */ }
  }
  return [...new Set(urls)];
}

async function fetchJson(fetcher: SourceFetcher, url: string, init?: RequestInit): Promise<any> {
  const response = await fetcher(url, init);
  if (!response.ok) throw new Error(`来源请求失败（HTTP ${response.status}）：${url}`);
  try { return await response.json(); }
  catch { throw new Error(`来源返回了无效 JSON：${url}`); }
}

async function bananaSource(fetcher: SourceFetcher, dataUrl = BANANA_DATA): Promise<SourceSnapshot> {
  const data = await fetchJson(fetcher, dataUrl);
  if (!Array.isArray(data)) throw new Error('Banana Prompt Quicker 数据格式已变化：预期提示词数组');
  const entries: SourceEntry[] = [];
  const seen = new Set<string>();
  let failedCount = 0;
  for (const item of data) {
    const content = nonempty(item?.prompt);
    const title = nonempty(item?.title);
    if (!content || !title) { failedCount += 1; continue; }
    const author = nonempty(item.author);
    // Content edits retain the same source identity. JSON avoids delimiter collisions.
    const externalId = JSON.stringify([title, author]);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const referenceImages = Array.isArray(item.reference_image_urls) ? item.reference_image_urls : [];
    entries.push({
      externalId, title, content, author: author || undefined,
      images: imageUrls([item.preview, ...referenceImages]),
      category: [nonempty(item.category), nonempty(item.sub_category)].filter(Boolean).join(' / ') || undefined,
      sourceUrl: 'https://glidea.github.io/banana-prompt-quicker/#gallery',
    });
  }
  return { entries, failedCount, warnings: failedCount ? [`${failedCount} 条数据缺少标题或提示词内容，未能导入`] : [] } as SourceSnapshot & { failedCount: number };
}

function comfyResult(json: any, description: string): any {
  if (json?.success !== true || !json.result || typeof json.result !== 'object') {
    throw new Error(`${description}失败：${nonempty(json?.message) || '来源返回了无效结果'}`);
  }
  return json.result;
}

async function comfySource(fetcher: SourceFetcher, apiBase = COMFY_API): Promise<SourceSnapshot> {
  const COMFY_API = apiBase.replace(/\/+$/, '');
  const rows = new Map<string, any>();
  const pageSize = 50;
  let total: number | undefined;
  for (let pageNumber = 1; pageNumber <= 2000; pageNumber += 1) {
    const data = comfyResult(await fetchJson(fetcher, `${COMFY_API}/list`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ keyword: '', sortType: 'latest', pageNumber, pageSize }),
    }), 'ComfyUI 提示词列表请求');
    if (!Array.isArray(data.datas) || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw new Error('ComfyUI 提示词列表格式已变化：缺少有效分页信息');
    }
    total = Math.max(total ?? 0, data.total);
    const actualPageSize = Number.isSafeInteger(data.pageSize) && data.pageSize > 0 ? data.pageSize : pageSize;
    for (const item of data.datas) {
      if (typeof item?.id === 'number' && Number.isSafeInteger(item.id) || typeof item?.id === 'string' && item.id.trim()) {
        rows.set(String(item.id), item);
      }
    }
    if (pageNumber * actualPageSize >= total) break;
    if (!data.datas.length) throw new Error('ComfyUI 提示词分页提前结束，未完成全量拉取');
    if (pageNumber === 2000) throw new Error('ComfyUI 提示词超过当前全量拉取范围，请稍后重试');
  }

  const entries: SourceEntry[] = [];
  const failures: string[] = [];
  const items = [...rows.entries()];
  // The list deliberately omits positive/negative text; retrieve public details in small batches.
  for (let index = 0; index < items.length; index += 4) {
    const batch = items.slice(index, index + 4);
    const results = await Promise.allSettled(batch.map(async ([id, row]): Promise<SourceEntry> => {
      const data = comfyResult(await fetchJson(fetcher, `${COMFY_API}/details?id=${encodeURIComponent(id)}`), `ComfyUI 提示词 ${id} 详情请求`);
      const content = nonempty(data.positive);
      if (!content) throw new Error(`提示词 ${id} 缺少公开的正向提示词内容`);
      return {
        externalId: id,
        title: nonempty(data.title) || nonempty(row.title) || `ComfyUI 提示词 ${id}`,
        content,
        negative: nonempty(data.negative),
        images: imageUrls([data.frontCover || row.frontCover]),
        author: nonempty(data.author?.nickname) || nonempty(row.author?.nickname) || undefined,
        category: nonempty(data.models) || nonempty(row.models) || 'ComfyUI',
        sourceUrl: `https://comfyit.cn/prompt/${encodeURIComponent(id)}`,
      };
    }));
    for (const result of results) {
      if (result.status === 'fulfilled') entries.push(result.value);
      else failures.push(result.reason instanceof Error ? result.reason.message : '详情请求失败');
    }
  }
  const warnings = failures.length
    ? [`${failures.length} 条详情未拉取成功，已保留其余 ${entries.length} 条；${failures.slice(0, 3).join('；')}`]
    : [];
  if (total !== undefined && rows.size < total) warnings.push(`来源分页本次取得 ${rows.size}/${total} 条，更新期间可能有条目变化`);
  return { entries, warnings, failedCount: failures.length } as SourceSnapshot & { failedCount: number };
}

export async function fetchWebConfig(adapter: string, config: Record<string, any>, fetcher: SourceFetcher): Promise<SourceSnapshot> {
  if (adapter === 'banana') return bananaSource(fetcher, String(config.dataUrl || BANANA_DATA));
  if (adapter === 'comfyui') return comfySource(fetcher, String(config.apiBase || COMFY_API));
  throw new Error(`不支持的网页提示词来源类型：${adapter}`);
}

export async function fetchWebSource(sourceId: string, fetcher: SourceFetcher): Promise<SourceSnapshot> {
  if (sourceId === 'banana-prompt-quicker') return bananaSource(fetcher);
  if (sourceId === 'comfyui-prompts') return comfySource(fetcher);
  throw new Error(`不支持的网页提示词来源：${sourceId}`);
}

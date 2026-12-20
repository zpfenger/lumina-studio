import { spawn } from 'node:child_process';
import { proxySetting, normalizeProxyUrl } from '../net.ts';
import type { SourceEntry, SourceFetcher, SourceLoadContext, SourceSnapshot } from './types.ts';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_CONCURRENCY = 6;
const MAX_CURL_OUTPUT = 16 * 1024 * 1024;

interface YafengPage { id: string; url: string; lastmod: string }
interface YafengPost {
  id?: string | number;
  status?: number;
  title?: string;
  category?: string;
  imageUrl?: unknown;
  images?: unknown;
  descriptionCN?: string;
  promptEN?: string;
  date?: string;
  created_at?: string;
  author?: unknown;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 从页面 HTML 中截取 `window.XXX = {...}` 的 JSON 对象（字符串感知的大括号配对）。 */
export function extractAssignedJson(html: string, property: string): any | null {
  const regex = new RegExp(`window\\.${property}\\s*=\\s*`);
  const match = regex.exec(html);
  if (!match) return null;
  const start = match.index + match[0].length;
  if (html[start] !== '{') return null;
  let depth = 0; let inString = false; let escaped = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

export function parseYafengSitemap(xml: string, siteUrl: string): YafengPage[] {
  const pages: YafengPage[] = [];
  const seen = new Set<string>();
  const pattern = /<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/gi;
  for (const match of xml.matchAll(pattern)) {
    const loc = match[1]?.trim() ?? '';
    let url: URL;
    try { url = new URL(loc); } catch { continue; }
    const m = /^\/prompt\/([^/]+)\.html$/i.exec(url.pathname);
    if (!m) continue;
    const id = decodeURIComponent(m[1]!);
    if (seen.has(id)) continue;
    seen.add(id);
    pages.push({ id, lastmod: (match[2] ?? '').trim(), url: `${siteUrl}/prompt/${encodeURIComponent(id)}.html` });
  }
  return pages;
}

export interface YafengHomeSnapshot {
  generatedAt: string;
  pages: YafengPage[];
  total: number;
  categories: string[];
}

export function parseYafengHome(html: string, siteUrl: string): YafengHomeSnapshot | null {
  const snapshot = extractAssignedJson(html, '__YAFENG_SNAPSHOT__');
  if (!snapshot || !Array.isArray(snapshot.data)) return null;
  const generatedAt = text(snapshot.generatedAt);
  const pages: YafengPage[] = [];
  for (const item of snapshot.data) {
    const id = text(item?.id);
    if (!id) continue;
    pages.push({
      id,
      url: `${siteUrl}/prompt/${encodeURIComponent(id)}.html`,
      lastmod: text(item?.date) || generatedAt.slice(0, 10),
    });
  }
  const categories = Array.isArray(snapshot.categories)
    ? snapshot.categories.map((c: any) => text(c?.name)).filter(Boolean)
    : [];
  return { generatedAt, pages, total: Number(snapshot.pagination?.total) || pages.length, categories };
}

export function parseYafengDetail(html: string): YafengPost | null {
  const post = extractAssignedJson(html, '__YAFENG_INITIAL_POST__');
  return post && typeof post === 'object' ? post as YafengPost : null;
}

function parseImages(raw: unknown, base: string): string[] {
  const values: string[] = [];
  const push = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(push); return; }
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      try { push(JSON.parse(trimmed)); return; } catch { /* fall through as raw url */ }
    }
    values.push(trimmed);
  };
  push(raw);
  const urls: string[] = [];
  for (const value of values) {
    try {
      const url = new URL(value, base);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !urls.includes(url.href)) urls.push(url.href);
    } catch { /* ignore malformed */ }
  }
  return urls;
}

function toEntry(post: YafengPost, page: YafengPage, siteUrl: string): SourceEntry | null {
  const content = text(post.promptEN) || text(post.descriptionCN);
  if (!content) return null;
  const title = text(post.title) || `YaFeng 提示词 ${page.id}`;
  const images = parseImages(post.imageUrl ?? post.images, `${siteUrl}/`);
  const updatedAt = page.lastmod || text(post.date) || text(post.created_at).slice(0, 10);
  return {
    externalId: page.id,
    title,
    content,
    images,
    category: text(post.category) || undefined,
    sourceUrl: page.url,
    author: text(post.author) || undefined,
    updatedAt: updatedAt || undefined,
  };
}

function runCurl(bin: string, url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const marker = '\n__YAFENG_HTTP_STATUS__:';
    const args = [
      '-sS', '-L', '--compressed', '--max-time', '30',
      '-A', BROWSER_UA,
      '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      '-H', 'Accept-Language: zh-CN,zh;q=0.9,en;q=0.6',
      '-w', `${marker}%{http_code}`,
    ];
    const proxy = proxySetting();
    if (proxy.enabled && proxy.url) {
      try { args.push('-x', normalizeProxyUrl(proxy.url)); } catch { /* ignore invalid proxy */ }
    }
    args.push(url);
    const child = spawn(bin, args, { windowsHide: true });
    const stdout: Buffer[] = [];
    let stderr = '';
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_CURL_OUTPUT) { child.kill(); reject(new Error('YaFeng 页面体积异常，已中止拉取')); return; }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error: NodeJS.ErrnoException) => reject(error));
    child.once('close', (code) => {
      if (code !== 0) { reject(new Error(`curl 拉取失败（退出码 ${code}）：${stderr.trim().slice(0, 160) || url}`)); return; }
      const raw = Buffer.concat(stdout).toString('utf8');
      const idx = raw.lastIndexOf(marker);
      const status = idx >= 0 ? Number(raw.slice(idx + marker.length).trim()) : 0;
      const body = idx >= 0 ? raw.slice(0, idx) : raw;
      if (status === 403) { reject(new Error('YaFeng 页面被 Cloudflare 拦截（HTTP 403），请稍后重试')); return; }
      if (status < 200 || status >= 300) { reject(new Error(`YaFeng 请求失败（HTTP ${status || '未知'}）`)); return; }
      resolve(body);
    });
  });
}

/** Node 的 TLS 指纹会被 yafeng.me 的 Cloudflare 挑战拦截，生产环境改用系统 curl 抓取页面。 */
async function curlHtml(url: string): Promise<string> {
  const bins = process.platform === 'win32' ? ['curl.exe', 'curl'] : ['curl'];
  let lastError: unknown;
  for (const bin of bins) {
    try { return await runCurl(bin, url); }
    catch (error: any) { lastError = error; if (error?.code !== 'ENOENT') throw error; }
  }
  throw lastError instanceof Error ? lastError : new Error('未找到可用的系统 curl');
}

async function fetchHtml(url: string, fetcher: SourceFetcher): Promise<string> {
  if (fetcher.useSystemCurl) {
    try { return await curlHtml(url); }
    catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      // 系统没有 curl 时退回普通 fetch
    }
  }
  const response = await fetcher(url, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
  });
  if (!response.ok) throw new Error(`YaFeng 请求失败（HTTP ${response.status}）`);
  return await response.text();
}

export async function fetchYafengSource(
  config: Record<string, any>,
  fetcher: SourceFetcher,
  context?: SourceLoadContext,
): Promise<SourceSnapshot> {
  const siteUrl = String(config.siteUrl || 'https://yafeng.me').replace(/\/+$/, '');
  const warnings: string[] = [];
  const errors: string[] = [];
  let sitemapPages: YafengPage[] = [];
  let home: YafengHomeSnapshot | null = null;

  const [sitemapResult, homeResult] = await Promise.allSettled([
    fetchHtml(`${siteUrl}/sitemap.xml`, fetcher),
    fetchHtml(`${siteUrl}/`, fetcher),
  ]);
  if (sitemapResult.status === 'fulfilled') {
    sitemapPages = parseYafengSitemap(sitemapResult.value, siteUrl);
    if (!sitemapPages.length) errors.push('sitemap 中未解析到提示词地址');
  } else {
    errors.push(sitemapResult.reason instanceof Error ? sitemapResult.reason.message : 'sitemap 请求失败');
  }
  if (homeResult.status === 'fulfilled') {
    home = parseYafengHome(homeResult.value, siteUrl);
    if (!home?.pages.length) errors.push('首页快照中未解析到提示词');
  } else {
    errors.push(homeResult.reason instanceof Error ? homeResult.reason.message : '首页请求失败');
  }

  // 合并首页最新条目与 sitemap 全量地址，保持最新在前，去重
  const byId = new Map<string, YafengPage>();
  for (const page of home?.pages ?? []) if (!byId.has(page.id)) byId.set(page.id, { ...page });
  const sitemapLastmod = new Map(sitemapPages.map((page) => [page.id, page.lastmod]));
  for (const page of sitemapPages) {
    const existing = byId.get(page.id);
    if (existing) {
      if (!existing.lastmod && page.lastmod) existing.lastmod = page.lastmod;
      continue;
    }
    byId.set(page.id, page);
  }
  let pages = [...byId.values()];
  if (!pages.length) throw new Error(errors.join('；') || 'YaFeng 来源没有可拉取的提示词');
  if (errors.length) warnings.push(errors.join('；'));
  const maxItems = context?.source.maxItems ?? 0;
  if (maxItems > 0 && pages.length > maxItems) pages = pages.slice(0, maxItems);

  const existing = context?.existing;
  let skipped = 0;
  const pending: YafengPage[] = [];
  for (const page of pages) {
    const saved = existing?.get(page.id);
    const lastmod = sitemapLastmod.get(page.id) || page.lastmod;
    if (saved && saved.complete && lastmod && saved.updatedAt === lastmod) skipped += 1;
    else pending.push({ ...page, lastmod: lastmod || '' });
  }

  const total = pages.length;
  let done = skipped;
  context?.report?.(done, total);

  const entries: (SourceEntry | null)[] = new Array(pending.length).fill(null);
  const failures: string[] = [];
  let failedCount = 0;
  let cursor = 0;
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 250) return;
    lastReport = now;
    context?.report?.(done, total);
  };
  const worker = async () => {
    while (true) {
      if (context?.isCancelled?.()) throw new Error('来源已被删除或拉取已取消');
      const index = cursor;
      cursor += 1;
      if (index >= pending.length) return;
      const page = pending[index]!;
      try {
        const html = await fetchHtml(page.url, fetcher);
        const post = parseYafengDetail(html);
        if (!post) throw new Error('页面未包含提示词数据');
        if (post.status !== undefined && post.status !== 1) throw new Error('提示词未公开');
        const entry = toEntry(post, page, siteUrl);
        if (!entry) throw new Error('缺少提示词文本');
        entries[index] = entry;
      } catch (error: any) {
        failedCount += 1;
        if (failures.length < 5) failures.push(`${page.id}：${error?.message || '拉取失败'}`);
      }
      done += 1;
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, pending.length) }, () => worker()));
  report(true);

  if (failedCount) warnings.push(`${failedCount} 条页面拉取失败，已保留其余 ${pending.length - failedCount} 条；${failures.join('；')}`);
  const result = entries.filter((entry): entry is SourceEntry => Boolean(entry));
  return {
    entries: result,
    warnings,
    failedCount,
    unchangedCount: skipped,
    imageHeaders: { Referer: 'https://weibo.com/' },
  };
}

import type { SourceAdapterId, SourceEntry, SourceFetcher, SourceSnapshot } from './types.ts';

const repositories: Record<string, { repo: string; file: string; format: 'david' | 'freestyle' | 'markdown' }> = {
  'davidwu-gpt-image2': { repo: 'davidwuw0811-boop/awesome-gpt-image2-prompts', file: 'prompts.json', format: 'david' },
  'freestylefly-gpt-image2': { repo: 'freestylefly/awesome-gpt-image-2', file: 'data/cases.json', format: 'freestyle' },
  'awesome-gpt-image': { repo: 'ZeroLu/awesome-gpt-image', file: 'README.md', format: 'markdown' },
  'awesome-gpt4o': { repo: 'ImgEdify/Awesome-GPT4o-Image-Prompts', file: 'README.md', format: 'markdown' },
  'youmind-gpt-image2': { repo: 'YouMind-OpenLab/awesome-gpt-image-2', file: 'README.md', format: 'markdown' },
  'youmind-nano-banana-pro': { repo: 'YouMind-OpenLab/awesome-nano-banana-pro-prompts', file: 'README.md', format: 'markdown' },
};

function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|quot|apos|lt|gt|#39|#x[\da-f]+|#\d+);/gi, (entity) => {
    const named: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&#39;': "'" };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
    const number = entity.startsWith('&#x') ? Number.parseInt(entity.slice(3, -1), 16) : Number.parseInt(entity.slice(2, -1), 10);
    return Number.isFinite(number) && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  });
}

function plainLabel(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\\([_\[\]()*])/g, '$1').trim());
}

function validUrl(value: unknown, base: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(decodeEntities(value.trim().replace(/^<|>$/g, '')), base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch { return null; }
}

function imageUrls(body: string, base: string): string[] {
  const candidates: string[] = [];
  for (const match of body.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) candidates.push(match[1]!);
  for (const match of body.matchAll(/!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/g)) candidates.push(match[1]!);
  return [...new Set(candidates.map((value) => validUrl(value, base)).filter((value): value is string => Boolean(value) && !/img\.shields\.io|awesome\.re|trendshift\.io|\/badge(?:\.|\/)/i.test(value!)))];
}

interface MarkdownSection { title: string; body: string; category: string; anchor: string }

/** Scan headings outside fenced prompts: a prompt can itself contain Markdown headings. */
function sections(markdown: string): MarkdownSection[] {
  const result: MarkdownSection[] = [];
  const occurrences = new Map<string, number>();
  let section: MarkdownSection | null = null;
  let category = '';
  let fence: string | null = null;
  for (const line of markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      if (section) section.body += `${line}\n`;
      continue;
    }
    const heading = !fence ? /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading) {
      if (section) { result.push(section); section = null; }
      if (heading[1]!.length === 2) category = plainLabel(heading[2]!);
      if (heading[1]!.length === 3) {
        const title = plainLabel(heading[2]!);
        const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replace(/ /g, '-');
        const count = occurrences.get(slug) ?? 0;
        occurrences.set(slug, count + 1);
        section = { title, body: '', category, anchor: `${slug}${count ? `-${count}` : ''}` };
      }
      continue;
    }
    if (section) section.body += `${line}\n`;
  }
  if (section) result.push(section);
  return result;
}

function fencedContent(body: string): string[] {
  const blocks: string[] = [];
  const regex = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*(?=\n|$)/g;
  for (const match of body.matchAll(regex)) blocks.push(match[2]!.trim());
  return blocks.filter(Boolean);
}

function promptText(body: string): { content: string; isCandidate: boolean } {
  // ImgEdify uses a multiline inline-code field, followed by Example Image metadata.
  const inline = /(?:^|\n)\s*-?\s*\*\*Prompt Text\s*[:：]?\*\*\s*[:：]?\s*([\s\S]*?)(?=\n\s*-?\s*\*\*(?:Example Image|Author|Model)\b|$)/i.exec(body);
  if (inline) {
    let content = inline[1]!.trim();
    if (content.startsWith('`') && content.endsWith('`')) content = content.slice(1, -1).trim();
    return { content, isCandidate: true };
  }
  // The YouMind README has description, prompt and generated-image subheadings.
  const subheading = /^####[^\n]*(?:\bPrompt\b|提示词)[^\n]*\n([\s\S]*?)(?=^####\s|(?![\s\S]))/im.exec(body);
  if (subheading) {
    const blocks = fencedContent(subheading[1]!);
    return { content: blocks.join('\n\n'), isCandidate: true };
  }
  const label = /\*\*(?:Prompt|提示词)\s*[:：]?\*\*\s*[:：]?\s*([\s\S]*?)(?=\*\*(?:Source|Author|来源|作者|Negative Prompt)\b|$)/i.exec(body);
  if (label) {
    const blocks = fencedContent(label[1]!);
    if (blocks.length) return { content: blocks.join('\n\n'), isCandidate: true };
    const quotes = label[1]!.split('\n').filter((line) => /^\s*>/.test(line)).map((line) => line.replace(/^\s*>\s?/, ''));
    if (quotes.length) return { content: quotes.join('\n').trim(), isCandidate: true };
    const text = label[1]!.trim();
    return { content: text.startsWith('`') && text.endsWith('`') ? text.slice(1, -1).trim() : '', isCandidate: true };
  }
  return { content: '', isCandidate: false };
}

function markdownField(body: string, label: string): { text: string; url: string | null } {
  const line = new RegExp(`\\*\\*(?:${label})\\s*[:：]?\\*\\*\\s*[:：]?\\s*([^\\n]+)`, 'i').exec(body)?.[1]?.trim() ?? '';
  const link = /\[([^\]]*)\]\((https?:\/\/[^)]+)\)/.exec(line);
  return { text: plainLabel(link?.[1] ?? line), url: link?.[2] ? validUrl(link[2], 'https://github.com/') : null };
}

export function parseGithubMarkdown(markdown: string, repo: string, file = 'README.md', branch = 'main'): SourceSnapshot {
  const rawBase = `https://raw.githubusercontent.com/${repo}/${branch}/${file}`;
  const pageBase = `https://github.com/${repo}/blob/${branch}/${file}`;
  const entries: SourceEntry[] = [];
  const byId = new Map<string, SourceEntry>();
  const postOccurrences = new Map<string, number>();
  let failedCount = 0;
  for (const section of sections(markdown)) {
    const prompt = promptText(section.body);
    if (!prompt.isCandidate) continue;
    if (!prompt.content || !section.title) { failedCount += 1; continue; }
    const tryLink = /https:\/\/youmind\.com\/[^\s)"<>]*[?&]id=(\d+)/i.exec(section.body);
    const source = markdownField(section.body, 'Source|来源');
    const author = markdownField(section.body, 'Author|作者');
    const postUrl = source.url || author.url;
    let externalId = tryLink ? `prompt-${tryLink[1]}` : section.anchor;
    if (!tryLink && postUrl) {
      // New same-title posts must not shift identities of older posts and their local edits/favorites.
      // A few source articles contain several same-title variants; only disambiguate inside that article.
      const identity = `url:${encodeURIComponent(postUrl)}:${encodeURIComponent(section.title)}`;
      const variant = postOccurrences.get(identity) ?? 0;
      postOccurrences.set(identity, variant + 1);
      externalId = `${identity}${variant ? `:${variant}` : ''}`;
    }
    const images = imageUrls(section.body, rawBase);
    const previous = byId.get(externalId);
    if (previous) {
      previous.images = [...new Set([...previous.images, ...images])];
      continue;
    }
    const entry: SourceEntry = {
      externalId, title: section.title.replace(/^No\.\s*\d+\s*[:：]\s*/i, ''), content: prompt.content,
      images, category: /^.*(?:Featured Prompts|All Prompts).*$/i.test(section.category) ? '' : section.category,
      sourceUrl: tryLink?.[0] ?? source.url ?? `${pageBase}#${encodeURIComponent(section.anchor)}`,
      author: author.text || source.text || undefined,
    };
    entries.push(entry);
    byId.set(externalId, entry);
  }
  return { entries, failedCount };
}

export function parseGithubJson(value: unknown, repo: string, format: 'david' | 'freestyle', branch = 'main'): SourceSnapshot {
  const rows: unknown = format === 'david' ? value : (value as any)?.cases;
  if (!Array.isArray(rows)) throw new Error('提示词数据格式发生变化：未找到条目数组');
  const entries: SourceEntry[] = [];
  const seen = new Set<string>();
  let failedCount = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.prompt !== 'string' || !row.prompt.trim()
      || (typeof row.id !== 'number' && typeof row.id !== 'string')) { failedCount += 1; continue; }
    const externalId = String(row.id);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const imageValues: unknown[] = Array.isArray(row.images) ? row.images : [row.image];
    const images = imageValues.map((image: unknown) => {
      if (typeof image !== 'string') return null;
      const path = format === 'freestyle' && /^\/images\//.test(image) ? `data${image}` : image.replace(/^\//, '');
      return validUrl(path, `https://raw.githubusercontent.com/${repo}/${branch}/`);
    }).filter((image): image is string => Boolean(image));
    const title = format === 'david' ? row.title_cn || row.title_en : row.title;
    if (typeof title !== 'string' || !title.trim()) { failedCount += 1; continue; }
    entries.push({ externalId, title: title.trim(), content: row.prompt.trim(), images: [...new Set(images)],
      category: format === 'david' ? row.category_cn || row.category || '' : row.category || '',
      sourceUrl: validUrl(row.githubUrl || row.sourceUrl, `https://github.com/${repo}`) ?? `https://github.com/${repo}`,
      author: typeof (row.author ?? row.sourceLabel) === 'string' ? row.author ?? row.sourceLabel : undefined,
    });
  }
  return { entries, failedCount };
}

export async function fetchGithubConfig(
  adapter: 'github-markdown' | 'github-json' | SourceAdapterId,
  config: Record<string, any>,
  fetcher: SourceFetcher,
): Promise<SourceSnapshot> {
  const repo = String(config.repo || '').trim();
  if (!/^[^/]+\/[^/]+$/.test(repo)) throw new Error('GitHub 来源配置缺少有效的仓库地址');
  const isJson = adapter === 'github-json';
  const file = String(config.file || (isJson ? 'prompts.json' : 'README.md')).replace(/^\/+/, '');
  const branch = String(config.branch || 'main').replace(/^\/+/, '') || 'main';
  const response = await fetcher(`https://raw.githubusercontent.com/${repo}/${branch}/${file}`);
  if (!response.ok) throw new Error(`拉取 ${file} 失败：HTTP ${response.status}`);
  const snapshot = isJson
    ? parseGithubJson(await response.json(), repo, config.format === 'freestyle' ? 'freestyle' : 'david', branch)
    : parseGithubMarkdown(await response.text(), repo, file, branch);
  if (!snapshot.entries.length) throw new Error('未解析到提示词，来源数据格式可能发生变化');
  return snapshot;
}

export async function fetchGithubSource(sourceId: string, fetcher: SourceFetcher): Promise<SourceSnapshot> {
  const source = repositories[sourceId];
  if (!source) throw new Error(`未知 GitHub 提示词来源：${sourceId}`);
  return fetchGithubConfig(source.format === 'markdown' ? 'github-markdown' : 'github-json', { repo: source.repo, file: source.file, format: source.format }, fetcher);
}

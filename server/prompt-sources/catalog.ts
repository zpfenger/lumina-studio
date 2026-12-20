import type { SourceAdapterId, PromptSourceRecord } from './types.ts';

export const BANANA_DATA_URL = 'https://raw.githubusercontent.com/glidea/banana-prompt-quicker/main/prompts.json';
export const COMFY_API = 'https://api.comfyit.cn/promptPlaza';
export const YAFENG_SITE = 'https://yafeng.me';

interface GithubRepoPreset {
  repo: string;
  file: string;
  format: 'david' | 'freestyle' | 'markdown';
}

/** 已知的 GitHub 提示词仓库预设：按仓库自动选择数据文件和解析格式 */
const GITHUB_PRESETS: GithubRepoPreset[] = [
  { repo: 'davidwuw0811-boop/awesome-gpt-image2-prompts', file: 'prompts.json', format: 'david' },
  { repo: 'freestylefly/awesome-gpt-image-2', file: 'data/cases.json', format: 'freestyle' },
  { repo: 'ZeroLu/awesome-gpt-image', file: 'README.md', format: 'markdown' },
  { repo: 'ImgEdify/Awesome-GPT4o-Image-Prompts', file: 'README.md', format: 'markdown' },
  { repo: 'YouMind-OpenLab/awesome-gpt-image-2', file: 'README.md', format: 'markdown' },
  { repo: 'YouMind-OpenLab/awesome-nano-banana-pro-prompts', file: 'README.md', format: 'markdown' },
];

export interface SeedSource {
  id: string;
  name: string;
  url: string;
  note?: string;
  adapter: SourceAdapterId;
  config: Record<string, any>;
  sort: number;
}

/** 首次启动内置的来源。落库后与其他来源完全一致，可编辑、删除。 */
export const BUILTIN_SOURCES: SeedSource[] = [
  { id: 'banana-prompt-quicker', name: 'Banana Prompt Quicker', url: 'https://glidea.github.io/banana-prompt-quicker', adapter: 'banana', config: { dataUrl: BANANA_DATA_URL }, sort: 10 },
  { id: 'davidwu-gpt-image2', name: 'DavidWu GPT Image 2', url: 'https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts', adapter: 'github-json', config: { repo: 'davidwuw0811-boop/awesome-gpt-image2-prompts', file: 'prompts.json', format: 'david' }, sort: 20 },
  { id: 'freestylefly-gpt-image2', name: 'Freestylefly GPT Image 2', url: 'https://github.com/freestylefly/awesome-gpt-image-2', adapter: 'github-json', config: { repo: 'freestylefly/awesome-gpt-image-2', file: 'data/cases.json', format: 'freestyle' }, sort: 30 },
  { id: 'awesome-gpt-image', name: 'Awesome GPT Image', url: 'https://github.com/ZeroLu/awesome-gpt-image', adapter: 'github-markdown', config: { repo: 'ZeroLu/awesome-gpt-image', file: 'README.md' }, sort: 40 },
  { id: 'awesome-gpt4o', name: 'Awesome GPT-4o', url: 'https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts', adapter: 'github-markdown', config: { repo: 'ImgEdify/Awesome-GPT4o-Image-Prompts', file: 'README.md' }, sort: 50 },
  { id: 'youmind-gpt-image2', name: 'YouMind GPT Image 2', url: 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2', note: '同步 GitHub 仓库公开的 README 样例，不含官网全站数据。', adapter: 'github-markdown', config: { repo: 'YouMind-OpenLab/awesome-gpt-image-2', file: 'README.md' }, sort: 60 },
  { id: 'youmind-nano-banana-pro', name: 'YouMind Nano Banana Pro', url: 'https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts', note: '同步 GitHub 仓库公开的 README 样例，不含官网全站数据。', adapter: 'github-markdown', config: { repo: 'YouMind-OpenLab/awesome-nano-banana-pro-prompts', file: 'README.md' }, sort: 70 },
  { id: 'comfyui-prompts', name: 'ComfyUI提示词', url: 'https://comfyit.cn/prompts', adapter: 'comfyui', config: { apiBase: COMFY_API }, sort: 80 },
  { id: 'yafeng', name: 'YaFeng 创意提示词库', url: `${YAFENG_SITE}/`, note: '同步 yafeng.me 公开页面中的提示词与图片，全量条目较多，首次拉取耗时较长；再次拉取仅更新新增/变化条目。', adapter: 'yafeng', config: { siteUrl: YAFENG_SITE }, sort: 90 },
];

export const SOURCE_TYPE_LABELS: Record<string, string> = {
  'github-markdown': 'GitHub 仓库',
  'github-json': 'GitHub 仓库',
  banana: 'Banana Prompt Quicker',
  comfyui: 'ComfyUI 提示词',
  yafeng: 'YaFeng 提示词库',
  json: '通用 JSON',
};

/** 将适配器归并为用户可选的来源类型 */
export function sourceTypeGroup(adapter: string): string {
  if (adapter === 'github-markdown' || adapter === 'github-json') return 'github';
  return adapter;
}

export function normalizeSourceUrl(raw: unknown): URL {
  let value = String(raw ?? '').trim();
  if (!value) throw new Error('请填写来源链接');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (/^[\w-]+(?:\.[\w-]+)+(?:\/.*)?$/i.test(value)) value = `https://${value}`;
    else throw new Error('来源链接格式不正确，请填写 http:// 或 https:// 开头的完整地址');
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('来源链接格式不正确'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('来源链接仅支持 HTTP 或 HTTPS');
  return url;
}

function githubPreset(repo: string): GithubRepoPreset | undefined {
  return GITHUB_PRESETS.find((preset) => preset.repo.toLowerCase() === repo.toLowerCase());
}

function githubConfigFromUrl(url: URL): { adapter: SourceAdapterId; config: Record<string, any> } {
  const host = url.hostname.toLowerCase();
  if (host === 'raw.githubusercontent.com') {
    const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    if (parts.length >= 4) {
      const repo = `${parts[0]}/${parts[1]}`;
      const branch = decodeURIComponent(parts[2]!);
      const file = parts.slice(3).map(decodeURIComponent).join('/');
      if (/\.json$/i.test(file)) {
        const preset = githubPreset(repo);
        if (preset && preset.file === file && preset.format !== 'markdown') {
          return { adapter: 'github-json', config: { repo: preset.repo, file: preset.file, format: preset.format, branch } };
        }
        return { adapter: 'json', config: { url: url.href } };
      }
      return { adapter: 'github-markdown', config: { repo, file, branch } };
    }
  }
  const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
  if (parts.length < 2) throw new Error('GitHub 链接格式不正确，请填写仓库地址（https://github.com/owner/repo）');
  const repo = `${parts[0]}/${parts[1]!.replace(/\.git$/i, '')}`;
  const preset = githubPreset(repo);
  // 指向具体 blob 文件
  if (parts[2] === 'blob' && parts.length >= 5) {
    const branch = decodeURIComponent(parts[3]!);
    const file = parts.slice(4).map(decodeURIComponent).join('/');
    if (/\.json$/i.test(file)) {
      if (preset && preset.file === file && preset.format !== 'markdown') {
        return { adapter: 'github-json', config: { repo: preset.repo, file: preset.file, format: preset.format, branch } };
      }
      return { adapter: 'json', config: { url: `https://raw.githubusercontent.com/${repo}/${branch}/${file}` } };
    }
    return { adapter: 'github-markdown', config: { repo, file, branch } };
  }
  if (preset && preset.format !== 'markdown') {
    return { adapter: 'github-json', config: { repo: preset.repo, file: preset.file, format: preset.format } };
  }
  return { adapter: 'github-markdown', config: { repo, file: preset?.file ?? 'README.md' } };
}

export interface InferredSource {
  adapter: SourceAdapterId;
  config: Record<string, any>;
}

/**
 * 根据来源链接（及可选的显式类型）推断抓取适配器与配置。
 * 支持：GitHub 仓库/文件、YaFeng 站点、Banana Prompt Quicker、ComfyUI 提示词、任意 JSON 数据地址。
 */
export function inferSourceConfig(rawUrl: unknown, requestedType?: string): InferredSource {
  const url = normalizeSourceUrl(rawUrl);
  const host = url.hostname.toLowerCase();
  const type = String(requestedType ?? 'auto').trim().toLowerCase();

  if (type === 'json') return { adapter: 'json', config: { url: url.href } };
  if (type === 'yafeng') return { adapter: 'yafeng', config: { siteUrl: url.origin } };
  if (type === 'banana') return { adapter: 'banana', config: { dataUrl: BANANA_DATA_URL } };
  if (type === 'comfyui') return { adapter: 'comfyui', config: { apiBase: COMFY_API } };
  if (type === 'github') {
    if (host !== 'github.com' && host !== 'raw.githubusercontent.com') {
      throw new Error('GitHub 来源请填写 github.com 仓库地址或 raw.githubusercontent.com 文件地址');
    }
    return githubConfigFromUrl(url);
  }

  if (host === 'github.com' || host === 'raw.githubusercontent.com') return githubConfigFromUrl(url);
  if (host === 'yafeng.me' || host.endsWith('.yafeng.me')) return { adapter: 'yafeng', config: { siteUrl: url.origin } };
  if (host === 'glidea.github.io' && /banana-prompt-quicker/i.test(url.pathname)) return { adapter: 'banana', config: { dataUrl: BANANA_DATA_URL } };
  if (host === 'comfyit.cn' || host.endsWith('.comfyit.cn')) return { adapter: 'comfyui', config: { apiBase: COMFY_API } };
  if (/\.json$/i.test(url.pathname)) return { adapter: 'json', config: { url: url.href } };
  throw new Error('无法自动识别该链接的来源类型，请填写 GitHub 仓库、YaFeng 站点（yafeng.me）或 JSON 数据地址，也可手动选择来源类型。');
}

export function publicSourceRecord(row: any): PromptSourceRecord {
  let config: Record<string, any> = {};
  try { config = typeof row.config === 'string' ? JSON.parse(row.config || '{}') : (row.config ?? {}); } catch { config = {}; }
  return {
    id: String(row.id),
    name: String(row.name || ''),
    url: String(row.url || ''),
    note: String(row.note || ''),
    adapter: (row.adapter || 'json') as SourceAdapterId,
    config,
    builtin: Boolean(row.builtin),
    sort: Number(row.sort ?? 0),
    maxItems: Math.max(0, Number(row.max_items ?? 0) || 0),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

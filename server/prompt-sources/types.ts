export interface SourceEntry {
  externalId: string;
  title: string;
  content: string;
  negative?: string;
  images: string[];
  category?: string;
  sourceUrl: string;
  author?: string;
  /** 来源侧最后修改时间/版本标记（如 sitemap lastmod），用于增量拉取时跳过未变化条目 */
  updatedAt?: string;
}

export interface SourceSnapshot {
  entries: SourceEntry[];
  warnings?: string[];
  failedCount?: number;
  /** 本次因来源侧未变化而跳过的条目数 */
  unchangedCount?: number;
  /** 下载来源图片时需要附加的请求头（例如图床 Referer 校验） */
  imageHeaders?: Record<string, string>;
}

export type SourceFetcher = ((url: string, init?: RequestInit) => Promise<Response>) & {
  /** 生产环境的抓取器允许对 Cloudflare 防护页面改用系统 curl（Node TLS 指纹会被拦截） */
  useSystemCurl?: boolean;
};

export type SourceAdapterId = 'github-markdown' | 'github-json' | 'banana' | 'comfyui' | 'yafeng' | 'json';

export interface PromptSourceRecord {
  id: string;
  name: string;
  url: string;
  note: string;
  adapter: SourceAdapterId;
  config: Record<string, any>;
  builtin: boolean;
  sort: number;
  maxItems: number;
  createdAt: string;
  updatedAt: string;
}

export interface SourceLoadContext {
  source: PromptSourceRecord;
  /** 已导入的条目状态，用于增量拉取跳过未变化内容 */
  existing: Map<string, { updatedAt: string; complete: boolean }>;
  report?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}

export type SnapshotLoader = (
  sourceId: string,
  fetcher: SourceFetcher,
  source?: PromptSourceRecord,
  context?: SourceLoadContext,
) => Promise<SourceSnapshot>;

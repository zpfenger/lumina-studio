export interface SourceEntry {
  externalId: string;
  title: string;
  content: string;
  negative?: string;
  images: string[];
  category?: string;
  sourceUrl: string;
  author?: string;
}

export interface SourceSnapshot {
  entries: SourceEntry[];
  warnings?: string[];
  failedCount?: number;
}

export type SourceFetcher = (url: string, init?: RequestInit) => Promise<Response>;

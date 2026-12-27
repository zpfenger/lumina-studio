import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Express, Request, Response, NextFunction } from 'express';
import { dataUrlToBuffer, extFromMime, imageDimensions, sniffMime } from './util.ts';
import { normalizePromptCategory } from './prompt-categories.ts';
import {
  BUILTIN_SOURCES, inferSourceConfig, normalizeSourceUrl, publicSourceRecord, SOURCE_TYPE_LABELS, sourceTypeGroup,
} from './prompt-sources/catalog.ts';
import { fetchGithubConfig } from './prompt-sources/github.ts';
import { fetchWebConfig } from './prompt-sources/web.ts';
import { fetchJsonFeedSource } from './prompt-sources/json.ts';
import { fetchYafengSource } from './prompt-sources/yafeng.ts';
import type {
  PromptSourceRecord, SnapshotLoader, SourceEntry, SourceFetcher, SourceLoadContext, SourceSnapshot,
} from './prompt-sources/types.ts';

export interface PromptSourceState {
  status: 'idle' | 'syncing' | 'success' | 'partial' | 'failed';
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastCount: number;
  lastSuccessCount: number;
  addedCount: number;
  updatedCount: number;
  failedCount: number;
  error: string;
  /** 拉取阶段提示：fetching=抓取来源页面/数据，saving=下载图片并写入本地缓存 */
  phase?: '' | 'fetching' | 'saving';
  progressDone?: number;
  progressTotal?: number;
}
const EMPTY_STATE: PromptSourceState = {
  status: 'idle', lastSuccessAt: null, lastAttemptAt: null, lastCount: 0, lastSuccessCount: 0,
  addedCount: 0, updatedCount: 0, failedCount: 0, error: '', phase: '', progressDone: 0, progressTotal: 0,
};
const json = <T>(value: unknown, fallback: T): T => {
  try { return typeof value === 'string' ? JSON.parse(value) : fallback; } catch { return fallback; }
};
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const id = (prefix: string) => prefix + randomUUID().replace(/-/g, '').slice(0, 16);

export class PromptCenterError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

class PromptImageDownloadError extends Error {
  status: number;
  constructor(status: number) { super(`图片下载失败（HTTP ${status}）`); this.status = status; }
}

interface PromptCenterOptions {
  db: DatabaseSync;
  mediaDir: string;
  fetcher: SourceFetcher;
  loadSnapshot?: SnapshotLoader;
  random?: () => number;
}

async function loadSnapshot(
  sourceId: string,
  fetcher: SourceFetcher,
  source?: PromptSourceRecord,
  context?: SourceLoadContext,
): Promise<SourceSnapshot> {
  if (!source) throw new Error('提示词来源不存在');
  switch (source.adapter) {
    case 'github-markdown':
    case 'github-json':
      return fetchGithubConfig(source.adapter, source.config, fetcher);
    case 'banana':
    case 'comfyui':
      return fetchWebConfig(source.adapter, source.config, fetcher);
    case 'json':
      return fetchJsonFeedSource(source.config, fetcher);
    case 'yafeng':
      return fetchYafengSource(source.config, fetcher, context);
    default:
      throw new Error(`不支持的来源类型：${source.adapter}`);
  }
}

/** One service owns the persistent prompt library and the bounded source/image queues. */
export class PromptCenter {
  private db: DatabaseSync;
  private mediaDir: string;
  private fetcher: SourceFetcher;
  private loader: SnapshotLoader;
  private random: () => number;
  private pending: string[] = [];
  private active = new Set<string>();
  private completions = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  private imagesActive = 0;
  private imageWaiters: (() => void)[] = [];
  private imagePromises = new Map<string, Promise<string>>();
  private sourceMap = new Map<string, PromptSourceRecord>();

  constructor(options: PromptCenterOptions) {
    this.db = options.db; this.mediaDir = options.mediaDir; this.fetcher = options.fetcher;
    this.loader = options.loadSnapshot ?? loadSnapshot;
    this.random = options.random ?? Math.random;
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.initialize();
  }

  private initialize() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS prompts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
      negative TEXT NOT NULL DEFAULT '', params TEXT NOT NULL DEFAULT '{}', favorite INTEGER NOT NULL DEFAULT 0,
      use_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_versions (id TEXT PRIMARY KEY, prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
      content TEXT NOT NULL DEFAULT '', negative TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_sources (id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompt_image_cache (url TEXT PRIMARY KEY, local_url TEXT NOT NULL, etag TEXT NOT NULL DEFAULT '', last_modified TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS prompt_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');`);
    const columns = new Set(this.db.prepare('PRAGMA table_info(prompts)').all().map((row: any) => row.name));
    const additions = {
      images: "TEXT NOT NULL DEFAULT '[]'", source_id: 'TEXT', external_id: "TEXT NOT NULL DEFAULT ''",
      source_url: "TEXT NOT NULL DEFAULT ''", author: "TEXT NOT NULL DEFAULT ''", imported_at: 'TEXT',
      local_edited: 'INTEGER NOT NULL DEFAULT 0', remote_hash: "TEXT NOT NULL DEFAULT ''",
      source_updated_at: "TEXT NOT NULL DEFAULT ''",
    };
    for (const [column, definition] of Object.entries(additions)) {
      if (!columns.has(column)) this.db.exec(`ALTER TABLE prompts ADD COLUMN ${column} ${definition}`);
    }
    const sourceColumns = new Set(this.db.prepare('PRAGMA table_info(prompt_sources)').all().map((row: any) => row.name));
    const sourceAdditions = {
      name: "TEXT NOT NULL DEFAULT ''", url: "TEXT NOT NULL DEFAULT ''", note: "TEXT NOT NULL DEFAULT ''",
      adapter: "TEXT NOT NULL DEFAULT 'json'", config: "TEXT NOT NULL DEFAULT '{}'", builtin: 'INTEGER NOT NULL DEFAULT 0',
      sort: 'INTEGER NOT NULL DEFAULT 0', max_items: 'INTEGER NOT NULL DEFAULT 0',
      created_at: "TEXT NOT NULL DEFAULT ''", updated_at: "TEXT NOT NULL DEFAULT ''",
    };
    for (const [column, definition] of Object.entries(sourceAdditions)) {
      if (!sourceColumns.has(column)) this.db.exec(`ALTER TABLE prompt_sources ADD COLUMN ${column} ${definition}`);
    }
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_prompts_source_external ON prompts(source_id, external_id) WHERE source_id IS NOT NULL; CREATE INDEX IF NOT EXISTS idx_prompts_updated ON prompts(updated_at DESC, id); CREATE INDEX IF NOT EXISTS idx_prompts_created ON prompts(created_at DESC, id);');

    const seeded = this.meta('sources_seeded_v2');
    if (!seeded) {
      const stamp = now();
      this.transaction(() => {
        for (const source of BUILTIN_SOURCES) {
          const existing = this.db.prepare('SELECT id FROM prompt_sources WHERE id = ?').get(source.id);
          const config = JSON.stringify(source.config);
          if (!existing) {
            this.db.prepare(`INSERT INTO prompt_sources (id, state, name, url, note, adapter, config, builtin, sort, max_items, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(source.id, JSON.stringify(EMPTY_STATE), source.name, source.url, source.note ?? '', source.adapter, config, 1, source.sort, 0, stamp, stamp);
          } else {
            this.db.prepare(`UPDATE prompt_sources SET name=?, url=?, note=?, adapter=?, config=?, builtin=1, sort=?,
              created_at=CASE WHEN created_at='' THEN ? ELSE created_at END, updated_at=CASE WHEN updated_at='' THEN ? ELSE updated_at END WHERE id=?`)
              .run(source.name, source.url, source.note ?? '', source.adapter, config, source.sort, stamp, stamp, source.id);
          }
        }
        this.setMeta('sources_seeded_v2', stamp);
      });
    }

    for (const row of this.db.prepare('SELECT id, state FROM prompt_sources').all() as any[]) {
      const state = { ...EMPTY_STATE, ...json<Partial<PromptSourceState>>(row.state, {}) };
      if (state.status === 'syncing') {
        this.saveState(row.id, { ...state, status: 'failed', phase: '', error: '上次拉取因服务重启而中断，请重新拉取；已保存内容保持不变。' });
      }
    }

    if (!this.meta('prompt_categories_v3')) {
      this.normalizeLegacyCategories();
      this.setMeta('prompt_categories_v3', now());
    }
    if (!this.meta('prompt_categories_v4')) {
      this.normalizeLegacyCategories(true);
      this.setMeta('prompt_categories_v4', now());
    }
    this.refreshSourceMap();
  }

  private meta(key: string): string {
    const row = this.db.prepare('SELECT value FROM prompt_meta WHERE key = ?').get(key) as any;
    return String(row?.value ?? '');
  }
  private setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO prompt_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  private normalizeLegacyCategories(importedOnly = false) {
    const rows = this.db.prepare(`SELECT id, category, title, content FROM prompts WHERE local_edited = 0${importedOnly ? ' AND source_id IS NOT NULL' : ''}`).all() as any[];
    const update = this.db.prepare('UPDATE prompts SET category = ? WHERE id = ?');
    this.transaction(() => {
      for (const row of rows) {
        const category = normalizePromptCategory(row.category, row.title, row.content);
        if (category !== row.category) update.run(category, row.id);
      }
    });
  }
  private refreshSourceMap() {
    const rows = this.db.prepare('SELECT * FROM prompt_sources ORDER BY sort ASC, created_at ASC, id ASC').all() as any[];
    const map = new Map<string, PromptSourceRecord>();
    for (const row of rows) map.set(String(row.id), publicSourceRecord(row));
    this.sourceMap = map;
  }
  refreshSources() { this.refreshSourceMap(); }
  private sourceRecord(sourceId: string): PromptSourceRecord | null {
    if (this.sourceMap.has(sourceId)) return this.sourceMap.get(sourceId)!;
    const row = this.db.prepare('SELECT * FROM prompt_sources WHERE id = ?').get(sourceId);
    if (!row) return null;
    const record = publicSourceRecord(row);
    this.sourceMap.set(sourceId, record);
    return record;
  }
  private state(sourceId: string): PromptSourceState {
    const row = this.db.prepare('SELECT state FROM prompt_sources WHERE id = ?').get(sourceId) as any;
    if (!row) throw new PromptCenterError(404, '提示词来源不存在');
    return { ...EMPTY_STATE, ...json<Partial<PromptSourceState>>(row.state, {}) };
  }
  private saveState(sourceId: string, state: PromptSourceState) {
    this.db.prepare('UPDATE prompt_sources SET state = ? WHERE id = ?').run(JSON.stringify(state), sourceId);
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private row(row: any) {
    const source = row.source_id ? this.sourceRecord(String(row.source_id)) : null;
    return { ...row, params: json(row.params, {}), favorite: Boolean(row.favorite), images: json<string[]>(row.images, []),
      sourceId: row.source_id ?? null,
      sourceName: source?.name ?? (row.source_id ? '已移除来源' : null),
      sourceUrl: row.source_url || '',
      externalId: row.external_id || '', author: row.author || '', importedAt: row.imported_at ?? null,
      localEdited: Boolean(row.local_edited) };
  }
  getPrompt(promptId: string) {
    const row = this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(promptId);
    if (!row) throw new PromptCenterError(404, '提示词不存在');
    return this.row(row);
  }
  listPrompts(query: { q?: string; category?: string; source?: string; favorite?: boolean; limit?: number; offset?: number } = {}) {
    const where = ['1=1']; const args: SQLInputValue[] = [];
    if (query.q?.trim()) { where.push('(title LIKE ? OR content LIKE ? OR category LIKE ?)'); args.push(...Array(3).fill(`%${query.q.trim()}%`)); }
    if (query.category) { where.push('category = ?'); args.push(query.category); }
    if (query.source === 'local') where.push('source_id IS NULL');
    else if (query.source) { where.push('source_id = ?'); args.push(query.source); }
    if (query.favorite) where.push('favorite = 1');
    const sql = where.join(' AND ');
    const limit = Number.isFinite(query.limit) ? Math.min(200, Math.max(1, Math.floor(query.limit!))) : 200;
    const offset = Number.isFinite(query.offset) ? Math.max(0, Math.floor(query.offset!)) : 0;
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM prompts WHERE ${sql}`).get(...args) as any)?.n ?? 0);
    const items = (this.db.prepare(`SELECT * FROM prompts WHERE ${sql} ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`).all(...args, limit, offset) as any[]).map((row) => this.row(row));
    const categories = this.db.prepare("SELECT category AS v, COUNT(*) AS n FROM prompts WHERE category != '' GROUP BY category ORDER BY n DESC").all();
    return { items, categories, total, hasMore: offset + items.length < total };
  }

  /** Sample the entire filtered library, independently of list pagination. Preview is read-only. */
  randomPrompt(query: { category?: string; source?: string; favorite?: boolean; exclude?: string[] } = {}) {
    const where = ["TRIM(content) != ''"]; const args: SQLInputValue[] = [];
    if (query.category) { where.push('category=?'); args.push(query.category); }
    if (query.source === 'local') where.push('source_id IS NULL'); else if (query.source) { where.push('source_id=?'); args.push(query.source); }
    if (query.favorite) where.push('favorite=1');
    const base = where.join(' AND ');
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM prompts WHERE ${base}`).get(...args) as any)?.n || 0);
    if (!total) return { item: null, total: 0, available: 0 };
    let exclude = [...new Set((query.exclude || []).filter(value => typeof value === 'string' && value.length <= 160).slice(-20))];
    let sql = base; let params = args; let available = 0;
    while (true) {
      sql = exclude.length ? `${base} AND id NOT IN (${exclude.map(() => '?').join(',')})` : base;
      params = [...args, ...exclude];
      available = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM prompts WHERE ${sql}`).get(...params) as any)?.n || 0);
      if (available || !exclude.length) break;
      exclude = exclude.slice(1);
    }
    const random = Number(this.random()); const fraction = Number.isFinite(random) ? Math.max(0, Math.min(1 - Number.EPSILON, random)) : 0;
    const offset = Math.floor(fraction * available);
    const row = this.db.prepare(`SELECT * FROM prompts WHERE ${sql} ORDER BY created_at DESC,id ASC LIMIT 1 OFFSET ?`).get(...params, offset);
    return { item: row ? this.row(row) : null, total, available };
  }

  listSources() {
    this.refreshSourceMap();
    const rows = this.db.prepare('SELECT * FROM prompt_sources ORDER BY sort ASC, created_at ASC, id ASC').all() as any[];
    const counts = new Map<string, number>();
    for (const row of this.db.prepare('SELECT source_id, COUNT(*) AS n FROM prompts WHERE source_id IS NOT NULL GROUP BY source_id').all() as any[]) {
      counts.set(String(row.source_id), Number(row.n));
    }
    return rows.map((row) => {
      const record = publicSourceRecord(row);
      const state = { ...EMPTY_STATE, ...json<Partial<PromptSourceState>>(row.state, {}) };
      return {
        ...record,
        typeLabel: SOURCE_TYPE_LABELS[record.adapter] ?? record.adapter,
        typeGroup: sourceTypeGroup(record.adapter),
        builtin: record.builtin,
        maxItems: record.maxItems,
        ...state,
        totalCount: counts.get(record.id) ?? 0,
      };
    });
  }
  private sourceItem(sourceId: string) {
    return this.listSources().find((source) => source.id === sourceId)!;
  }
  private validSourceId(sourceId: string) {
    return Boolean(this.db.prepare('SELECT 1 AS ok FROM prompt_sources WHERE id = ?').get(sourceId));
  }
  private sourceNameNote(input: any) {
    const name = String(input?.name ?? '').trim();
    if (!name) throw new PromptCenterError(400, '请填写来源名称');
    if (name.length > 60) throw new PromptCenterError(400, '来源名称不能超过 60 个字符');
    return name;
  }
  private sourceNote(input: any) {
    return String(input?.note ?? '').trim().slice(0, 500);
  }
  private sourceMaxItems(input: any, fallback = 0) {
    if (input?.maxItems === undefined || input?.maxItems === null || input?.maxItems === '') return fallback;
    const value = Number(input.maxItems);
    if (!Number.isFinite(value) || value < 0) throw new PromptCenterError(400, '拉取上限须为不小于 0 的整数');
    return Math.min(1_000_000, Math.floor(value));
  }
  createSource(body: any) {
    const name = this.sourceNameNote(body);
    const note = this.sourceNote(body);
    const maxItems = this.sourceMaxItems(body, 0);
    const type = String(body?.type ?? 'auto').trim().toLowerCase() || 'auto';
    let inferred;
    try { inferred = inferSourceConfig(body?.url, type); }
    catch (error: any) { throw new PromptCenterError(400, error?.message || '来源链接无法识别'); }
    const url = normalizeSourceUrl(body?.url).href;
    const sourceId = id('src_');
    const stamp = now();
    const maxSort = Number((this.db.prepare('SELECT MAX(sort) AS n FROM prompt_sources').get() as any)?.n ?? 0);
    this.db.prepare(`INSERT INTO prompt_sources (id, state, name, url, note, adapter, config, builtin, sort, max_items, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      sourceId, JSON.stringify(EMPTY_STATE), name, url, note, inferred.adapter, JSON.stringify(inferred.config), 0, maxSort + 10, maxItems, stamp, stamp,
    );
    this.refreshSourceMap();
    return this.sourceItem(sourceId);
  }
  updateSource(sourceId: string, body: any) {
    const old = this.sourceRecord(sourceId);
    if (!old) throw new PromptCenterError(404, '提示词来源不存在');
    const name = body?.name !== undefined ? this.sourceNameNote(body) : old.name;
    const note = body?.note !== undefined ? this.sourceNote(body) : old.note;
    const maxItems = body?.maxItems !== undefined ? this.sourceMaxItems(body, old.maxItems) : old.maxItems;
    const url = body?.url !== undefined ? normalizeSourceUrl(body.url).href : old.url;
    const requestedType = body?.type !== undefined ? String(body.type ?? '').trim().toLowerCase() : undefined;
    let adapter = old.adapter;
    let config = old.config;
    let changedFormat = false;
    const oldGroup = sourceTypeGroup(old.adapter);
    const urlChanged = url !== old.url;
    try {
      if (urlChanged) {
        if (!requestedType || requestedType === 'auto' || requestedType === oldGroup) {
          try { const inferred = inferSourceConfig(url, 'auto'); adapter = inferred.adapter; config = inferred.config; }
          catch (error) {
            if (requestedType && requestedType !== 'auto') { const inferred = inferSourceConfig(url, requestedType); adapter = inferred.adapter; config = inferred.config; }
            else throw error;
          }
        } else {
          const inferred = inferSourceConfig(url, requestedType); adapter = inferred.adapter; config = inferred.config;
        }
        changedFormat = true;
      } else if (requestedType === 'auto') {
        const inferred = inferSourceConfig(url, 'auto'); adapter = inferred.adapter; config = inferred.config;
        changedFormat = adapter !== old.adapter || JSON.stringify(config) !== JSON.stringify(old.config);
      } else if (requestedType && requestedType !== oldGroup) {
        const inferred = inferSourceConfig(url, requestedType); adapter = inferred.adapter; config = inferred.config;
        changedFormat = true;
      }
    } catch (error: any) { throw new PromptCenterError(400, error?.message || '来源链接无法识别'); }
    const stamp = now();
    this.db.prepare('UPDATE prompt_sources SET name=?, url=?, note=?, adapter=?, config=?, max_items=?, updated_at=?, state=? WHERE id=?').run(
      name, url, note, adapter, JSON.stringify(config), maxItems, stamp,
      changedFormat ? JSON.stringify(EMPTY_STATE) : JSON.stringify(this.state(sourceId)), sourceId,
    );
    this.refreshSourceMap();
    return this.sourceItem(sourceId);
  }
  deleteSource(sourceId: string, deletePrompts = false) {
    const source = this.sourceRecord(sourceId);
    if (!source) throw new PromptCenterError(404, '提示词来源不存在');
    if (this.completions.has(sourceId)) throw new PromptCenterError(409, '该来源正在拉取中，请等待完成后再删除');
    let deletedPrompts = 0;
    this.transaction(() => {
      if (deletePrompts) {
        deletedPrompts = Number((this.db.prepare('SELECT COUNT(*) AS n FROM prompts WHERE source_id = ?').get(sourceId) as any)?.n ?? 0);
        this.db.prepare('DELETE FROM prompt_versions WHERE prompt_id IN (SELECT id FROM prompts WHERE source_id = ?)').run(sourceId);
        this.db.prepare('DELETE FROM prompts WHERE source_id = ?').run(sourceId);
      }
      this.db.prepare('DELETE FROM prompt_sources WHERE id = ?').run(sourceId);
    });
    this.refreshSourceMap();
    return { ok: true, deletedPrompts };
  }

  startSync(sourceId: string) {
    if (!this.sourceRecord(sourceId)) throw new PromptCenterError(404, '提示词来源不存在');
    if (!this.completions.has(sourceId)) {
      this.saveState(sourceId, { ...this.state(sourceId), status: 'syncing', lastAttemptAt: now(), lastCount: 0, addedCount: 0, updatedCount: 0, failedCount: 0, error: '', phase: '', progressDone: 0, progressTotal: 0 });
      let resolve!: () => void;
      this.completions.set(sourceId, { promise: new Promise<void>((done) => { resolve = done; }), resolve });
      this.pending.push(sourceId);
      setImmediate(() => this.drain());
    }
    return this.sourceItem(sourceId);
  }
  startAll() { return this.listSources().map((source) => this.startSync(source.id)); }
  async waitForSync(sourceId: string) { await this.completions.get(sourceId)?.promise; }
  private drain() {
    while (this.active.size < 2 && this.pending.length) {
      const sourceId = this.pending.shift()!; this.active.add(sourceId);
      this.syncSource(sourceId).catch((error) => {
        if (!this.validSourceId(sourceId)) return;
        const state = this.state(sourceId); const successful = state.lastCount > 0;
        this.saveState(sourceId, { ...state, status: successful ? 'partial' : 'failed',
          lastSuccessAt: successful ? now() : state.lastSuccessAt, lastSuccessCount: successful ? state.lastCount : state.lastSuccessCount,
          phase: '', error: error instanceof Error ? error.message : '拉取失败' });
      }).finally(() => {
        this.active.delete(sourceId); const completion = this.completions.get(sourceId);
        this.completions.delete(sourceId); completion?.resolve(); this.drain();
      });
    }
  }

  private existingEntries(sourceId: string): Map<string, { updatedAt: string; complete: boolean }> {
    const map = new Map<string, { updatedAt: string; complete: boolean }>();
    const rows = this.db.prepare('SELECT external_id, source_updated_at, images FROM prompts WHERE source_id = ?').all(sourceId) as any[];
    for (const row of rows) {
      const externalId = String(row.external_id || '');
      if (!externalId) continue;
      map.set(externalId, { updatedAt: String(row.source_updated_at || ''), complete: json<string[]>(row.images, []).length > 0 });
    }
    return map;
  }

  private async syncSource(sourceId: string) {
    const source = this.sourceRecord(sourceId);
    if (!source) throw new PromptCenterError(404, '提示词来源不存在');
    const context: SourceLoadContext = {
      source,
      existing: this.existingEntries(sourceId),
      report: (done, total) => {
        if (!this.validSourceId(sourceId) || !this.completions.has(sourceId)) return;
        const state = this.state(sourceId);
        this.saveState(sourceId, { ...state, phase: 'fetching', progressDone: Math.max(0, Math.floor(done)), progressTotal: Math.max(0, Math.floor(total)) });
      },
      isCancelled: () => !this.validSourceId(sourceId) || !this.completions.has(sourceId),
    };
    const snapshot = await this.loader(sourceId, this.fetcher, source, context);
    if (!this.validSourceId(sourceId)) throw new PromptCenterError(404, '提示词来源不存在');
    const sourceFailures = Number.isFinite((snapshot as SourceSnapshot & { failedCount?: number }).failedCount)
      ? Math.max(0, Math.floor((snapshot as SourceSnapshot & { failedCount?: number }).failedCount!)) : 0;
    const unchanged = Math.max(0, Math.floor(Number((snapshot as SourceSnapshot & { unchangedCount?: number }).unchangedCount) || 0));
    const rawEntries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
    if (!rawEntries.length && !unchanged) {
      throw new Error(snapshot.warnings?.join('；') || '来源没有返回可导入的提示词，请核对来源数据或稍后重试。');
    }
    const maxItems = Math.max(0, source.maxItems || 0);
    const entries = maxItems > 0 ? rawEntries.slice(0, maxItems) : rawEntries;
    const unique = new Map<string, SourceEntry>();
    let invalidEntries = 0;
    for (const entry of entries) {
      if (entry.externalId && entry.content?.trim()) unique.set(entry.externalId, entry);
      else invalidEntries += 1;
    }
    const failedCount = sourceFailures + invalidEntries;
    this.saveState(sourceId, { ...this.state(sourceId), failedCount, lastCount: unchanged, addedCount: 0, updatedCount: 0,
      phase: 'saving', progressDone: unchanged, progressTotal: unchanged + unique.size });
    if (!unique.size) {
      if (unchanged > 0) {
        const state = this.state(sourceId);
        const failures = (snapshot.warnings ?? []).slice(0, 5);
        this.saveState(sourceId, { ...state, status: failures.length || state.failedCount ? 'partial' : 'success',
          lastSuccessAt: now(), lastSuccessCount: state.lastCount, phase: '', progressDone: unchanged, progressTotal: unchanged,
          error: failures.join('；') });
        return;
      }
      throw new Error('来源没有返回有效的提示词内容。');
    }
    const failures: string[] = [...(snapshot.warnings ?? [])];
    const imageHeaders = snapshot.imageHeaders ?? {};
    const checkedImages = new Map<string, Promise<string>>();
    for (const entry of unique.values()) {
      if (!this.validSourceId(sourceId)) throw new PromptCenterError(404, '提示词来源不存在');
      const images: string[] = []; let complete = true; let imagesComplete = true;
      const remoteImages = [...new Set(entry.images ?? [])];
      for (let i = 0; i < remoteImages.length; i += 4) {
        const batch = await Promise.allSettled(remoteImages.slice(i, i + 4).map((url) => {
          if (!checkedImages.has(url)) checkedImages.set(url, this.cacheImage(url, true, imageHeaders));
          return checkedImages.get(url)!;
        }));
        for (const result of batch) {
          if (result.status === 'fulfilled') images.push(result.value);
          else {
            imagesComplete = false;
            // A forbidden example image is optional; keep importing the prompt text.
            if (result.reason instanceof PromptImageDownloadError && result.reason.status === 403) continue;
            complete = false;
            if (failures.length < 5) failures.push(`${entry.title}：${result.reason instanceof Error ? result.reason.message : '图片下载失败'}`);
          }
        }
      }
      const change = this.upsertSource(sourceId, entry, images, imagesComplete);
      const state = this.state(sourceId);
      this.saveState(sourceId, { ...state, lastCount: state.lastCount + (complete ? 1 : 0),
        addedCount: state.addedCount + (change === 'added' ? 1 : 0), updatedCount: state.updatedCount + (change === 'updated' ? 1 : 0),
        failedCount: state.failedCount + (complete ? 0 : 1),
        progressDone: Math.min(state.progressTotal ?? 0, (state.progressDone ?? 0) + 1) });
    }
    const state = this.state(sourceId);
    const successful = state.lastCount > 0;
    this.saveState(sourceId, { ...state, status: successful ? (failures.length || state.failedCount ? 'partial' : 'success') : 'failed',
      lastSuccessAt: successful ? now() : state.lastSuccessAt, lastSuccessCount: successful ? state.lastCount : state.lastSuccessCount,
      phase: '', error: failures.slice(0, 5).join('；') });
  }

  private upsertSource(sourceId: string, entry: SourceEntry, images: string[], complete: boolean): 'added' | 'updated' | 'unchanged' {
    let old: any = this.db.prepare('SELECT * FROM prompts WHERE source_id = ? AND external_id = ?').get(sourceId, entry.externalId);
    let migrateIdentity = false;
    // Adopt a URL-based identity only when exactly one unchanged legacy item can be identified.
    // Ambiguous same-title variants and locally changed text remain separate records.
    if (!old && entry.externalId.startsWith('url:')) {
      const legacy = this.db.prepare("SELECT * FROM prompts WHERE source_id=? AND title=? AND content=? AND external_id NOT LIKE 'url:%' LIMIT 2")
        .all(sourceId, entry.title, entry.content) as any[];
      if (legacy.length === 1) { old = legacy[0]; migrateIdentity = true; }
    }
    const category = normalizePromptCategory(entry.category, entry.title, entry.content);
    const sourceUpdatedAt = entry.updatedAt ?? '';
    const remoteHash = hash(JSON.stringify({ title: entry.title, content: entry.content, negative: entry.negative ?? '', category, images: entry.images, author: entry.author ?? '', sourceUrl: entry.sourceUrl }));
    const stamp = now();
    return this.transaction(() => {
      if (migrateIdentity) this.db.prepare('UPDATE prompts SET external_id=? WHERE id=?').run(entry.externalId, old.id);
      if (!old) {
        const promptId = id('p_');
        this.db.prepare(`INSERT INTO prompts (id,title,category,content,negative,images,source_id,external_id,source_url,author,imported_at,remote_hash,source_updated_at,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(promptId, entry.title || '未命名提示词', category, entry.content, entry.negative ?? '', JSON.stringify(images), sourceId, entry.externalId, entry.sourceUrl ?? '', entry.author ?? '', stamp, remoteHash, sourceUpdatedAt, stamp, stamp);
        this.version(promptId, entry.content, entry.negative ?? '', '从来源导入', stamp);
        return 'added';
      }
      if (old.local_edited) {
        if (sourceUpdatedAt && old.source_updated_at !== sourceUpdatedAt) this.db.prepare('UPDATE prompts SET source_updated_at=? WHERE id=?').run(sourceUpdatedAt, old.id);
        return 'unchanged';
      }
      const oldImages = json<string[]>(old.images, []);
      // A temporarily unavailable image must not remove a previously cached example.
      const mergedImages = complete ? images : [...new Set([...images, ...oldImages])];
      if (old.remote_hash === remoteHash && JSON.stringify(oldImages) === JSON.stringify(mergedImages)) {
        if (sourceUpdatedAt && old.source_updated_at !== sourceUpdatedAt) this.db.prepare('UPDATE prompts SET source_updated_at=? WHERE id=?').run(sourceUpdatedAt, old.id);
        return 'unchanged';
      }
      this.db.prepare(`UPDATE prompts SET title=?,category=?,content=?,negative=?,images=?,source_url=?,author=?,imported_at=?,remote_hash=?,source_updated_at=?,updated_at=? WHERE id=?`)
        .run(entry.title || '未命名提示词', category, entry.content, entry.negative ?? '', JSON.stringify(mergedImages), entry.sourceUrl ?? '', entry.author ?? '', stamp, remoteHash, sourceUpdatedAt, stamp, old.id);
      if (old.content !== entry.content || old.negative !== (entry.negative ?? '')) this.version(old.id, entry.content, entry.negative ?? '', '来源内容更新', stamp);
      return 'updated';
    });
  }
  private version(promptId: string, content: string, negative: string, note: string, stamp = now()) {
    this.db.prepare('INSERT INTO prompt_versions (id,prompt_id,content,negative,note,created_at) VALUES (?,?,?,?,?,?)').run(id('pv_'), promptId, content, negative, note, stamp);
  }

  private async withImageSlot<T>(work: () => Promise<T>): Promise<T> {
    if (this.imagesActive >= 4) await new Promise<void>((resolve) => this.imageWaiters.push(resolve));
    else this.imagesActive += 1;
    try { return await work(); } finally {
      const next = this.imageWaiters.shift(); if (next) next(); else this.imagesActive -= 1;
    }
  }
  private saveImage(buf: Buffer, key = hash(buf)): string {
    if (!buf.length || buf.length > 20 * 1024 * 1024 || !imageDimensions(buf)) throw new PromptCenterError(400, '图片须为有效的 PNG、JPEG、WebP 或 GIF，且不超过 20MB');
    const name = `${key}.${extFromMime(sniffMime(buf))}`;
    const file = path.join(this.mediaDir, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
    return `/files/prompt-images/${encodeURIComponent(name)}`;
  }
  async cacheImage(url: string, revalidate = false, sourceHeaders: Record<string, string> = {}): Promise<string> {
    if (typeof url !== 'string') throw new PromptCenterError(400, '图片地址无效');
    if (url.startsWith('/files/prompt-images/')) {
      const name = decodeURIComponent(url.slice('/files/prompt-images/'.length));
      if (name !== path.basename(name) || !fs.existsSync(path.join(this.mediaDir, name))) throw new PromptCenterError(400, '本地提示词图片不存在');
      return url;
    }
    if (url.startsWith('data:')) return this.saveImage(dataUrlToBuffer(url).buf);
    if (!/^https?:\/\//i.test(url)) throw new PromptCenterError(400, '请使用 HTTP 或 HTTPS 图片地址');
    const cached: any = this.db.prepare('SELECT * FROM prompt_image_cache WHERE url=?').get(url);
    const cachedExists = cached && fs.existsSync(path.join(this.mediaDir, path.basename(cached.local_url)));
    if (cachedExists && !revalidate) return cached.local_url;
    const promiseKey = `${revalidate ? 'refresh' : 'cache'}:${url}`;
    const ongoing = this.imagePromises.get(promiseKey); if (ongoing) return ongoing;
    const promise = this.withImageSlot(async () => {
      const headers: Record<string, string> = { ...sourceHeaders };
      if (cachedExists) {
        if (cached.etag) headers['If-None-Match'] = cached.etag;
        if (cached.last_modified) headers['If-Modified-Since'] = cached.last_modified;
      }
      const response = await this.fetcher(url, { headers });
      if (response.status === 304 && cachedExists) return cached.local_url;
      if (!response.ok) throw new PromptImageDownloadError(response.status);
      if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) throw new Error('图片超过 20MB');
      const localUrl = this.saveImage(Buffer.from(await response.arrayBuffer()));
      this.db.prepare('INSERT INTO prompt_image_cache (url,local_url,etag,last_modified) VALUES (?,?,?,?) ON CONFLICT(url) DO UPDATE SET local_url=excluded.local_url,etag=excluded.etag,last_modified=excluded.last_modified')
        .run(url, localUrl, response.headers.get('etag') ?? '', response.headers.get('last-modified') ?? '');
      return localUrl;
    });
    this.imagePromises.set(promiseKey, promise);
    try { return await promise; } finally { this.imagePromises.delete(promiseKey); }
  }
  uploadImage(data: string) { return { url: this.saveImage(dataUrlToBuffer(data).buf) }; }
  private async normalizeImages(images: unknown): Promise<string[]> {
    if (!Array.isArray(images) || images.some((value) => typeof value !== 'string')) throw new PromptCenterError(400, '图片列表格式错误');
    return [...new Set(await Promise.all(images.map((url) => this.cacheImage(url))))];
  }
  async createPrompt(body: any) {
    const content = String(body.content ?? '').trim();
    if (!content) throw new PromptCenterError(400, '请填写提示词内容');
    const images = await this.normalizeImages(body.images ?? []); const promptId = id('p_'); const stamp = now();
    this.transaction(() => {
      this.db.prepare('INSERT INTO prompts (id,title,category,content,negative,params,favorite,images,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(promptId, String(body.title ?? '').trim() || '未命名提示词', String(body.category ?? '').trim() || '创意综合', content, String(body.negative ?? ''), JSON.stringify(body.params ?? {}), body.favorite ? 1 : 0, JSON.stringify(images), stamp, stamp);
      this.version(promptId, content, String(body.negative ?? ''), String(body.note ?? '初始版本'), stamp);
    });
    return this.getPrompt(promptId);
  }
  async patchPrompt(promptId: string, body: any) {
    const original: any = this.getPrompt(promptId);
    if (body.content !== undefined && !String(body.content).trim()) throw new PromptCenterError(400, '请填写提示词内容');
    const images = body.images !== undefined ? await this.normalizeImages(body.images) : undefined;
    // Re-read after image I/O so a simultaneous sync or favorite update cannot be overwritten.
    const current: any = this.getPrompt(promptId);
    const change: Record<string, SQLInputValue> = { updated_at: now() };
    for (const field of ['title', 'category', 'content', 'negative'] as const) if (body[field] !== undefined) change[field] = String(body[field]);
    if (body.params !== undefined) change.params = JSON.stringify(body.params);
    if (images !== undefined) change.images = JSON.stringify(images);
    if (body.favorite !== undefined) change.favorite = body.favorite ? 1 : 0;
    if (body.bumpUse) change.use_count = current.use_count + 1;
    const edited = ['title', 'category', 'content', 'negative', 'params', 'images'].some((key) => change[key] !== undefined && change[key] !== (key === 'params' || key === 'images' ? JSON.stringify(current[key]) : current[key]));
    if (current.sourceId && edited) change.local_edited = 1;
    this.transaction(() => {
      const keys = Object.keys(change);
      this.db.prepare(`UPDATE prompts SET ${keys.map((key) => `${key}=?`).join(',')} WHERE id=?`).run(...keys.map((key) => change[key]!), promptId);
      if ((body.content !== undefined && body.content !== current.content) || (body.negative !== undefined && body.negative !== current.negative)) {
        this.version(promptId, body.content ?? current.content, body.negative ?? current.negative, String(body.versionNote ?? '编辑更新'));
      }
    });
    return this.getPrompt(original.id);
  }
  removePrompt(promptId: string) { this.db.prepare('DELETE FROM prompts WHERE id=?').run(promptId); }
  versions(promptId: string) { return this.db.prepare('SELECT * FROM prompt_versions WHERE prompt_id=? ORDER BY created_at DESC,id DESC').all(promptId); }
  imageFile(name: string) {
    if (name !== path.basename(name) || !/^[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(name)) throw new PromptCenterError(404, '图片不存在');
    const file = path.join(this.mediaDir, name);
    if (!fs.existsSync(file)) throw new PromptCenterError(404, '图片不存在');
    return file;
  }
}

export function registerPromptCenter(app: Express, options: PromptCenterOptions) {
  const center = new PromptCenter(options);
  const wrap = (fn: (req: Request, res: Response) => unknown | Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve().then(() => fn(req, res)).catch((error) => {
      if (error instanceof PromptCenterError) { res.status(error.status).json({ error: { message: error.message } }); return; }
      next(error);
    });
  };
  app.get('/api/prompt-sources', wrap((_req, res) => res.json({ items: center.listSources() })));
  app.post('/api/prompt-sources', wrap((req, res) => res.json({ item: center.createSource(req.body ?? {}) })));
  app.post('/api/prompt-sources/sync-all', wrap((_req, res) => res.json({ items: center.startAll() })));
  app.post('/api/prompt-sources/:id/sync', wrap((req, res) => res.json({ item: center.startSync(String(req.params.id)) })));
  app.patch('/api/prompt-sources/:id', wrap((req, res) => res.json({ item: center.updateSource(String(req.params.id), req.body ?? {}) })));
  app.delete('/api/prompt-sources/:id', wrap((req, res) => {
    const flag = String(req.query.deletePrompts ?? req.body?.deletePrompts ?? '').toLowerCase();
    res.json(center.deleteSource(String(req.params.id), flag === '1' || flag === 'true'));
  }));
  app.get('/api/prompts', wrap((req, res) => res.json(center.listPrompts({ q: String(req.query.q ?? ''), category: String(req.query.category ?? ''), source: String(req.query.source ?? ''), favorite: req.query.favorite === '1' || req.query.favorite === 'true', limit: req.query.limit === undefined ? undefined : Number(req.query.limit), offset: Number(req.query.offset ?? 0) }))));
  app.get('/api/prompts/random', wrap((req, res) => res.json(center.randomPrompt({ category: String(req.query.category || ''), source: String(req.query.source || ''), favorite: req.query.favorite === '1' || req.query.favorite === 'true', exclude: String(req.query.exclude || '').split(',').filter(Boolean) }))));
  app.post('/api/prompts', wrap(async (req, res) => res.json({ item: await center.createPrompt(req.body ?? {}) })));
  app.patch('/api/prompts/:id', wrap(async (req, res) => res.json({ item: await center.patchPrompt(String(req.params.id), req.body ?? {}) })));
  app.delete('/api/prompts/:id', wrap((req, res) => { center.removePrompt(String(req.params.id)); res.json({ ok: true }); }));
  app.get('/api/prompts/:id/versions', wrap((req, res) => res.json({ items: center.versions(String(req.params.id)) })));
  app.post('/api/prompt-images', wrap((req, res) => res.json(center.uploadImage(String(req.body?.data ?? '')))));
  app.get('/files/prompt-images/:name', wrap(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const file = center.imageFile(String(req.params.name));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    await new Promise<void>((resolve, reject) => {
      // imageFile restricts access to a content-hash image; configured storage may be inside a hidden directory.
      res.sendFile(file, { dotfiles: 'allow' }, failure => {
        if (!failure) { resolve(); return; }
        if (!res.headersSent) res.setHeader('Cache-Control', 'no-store');
        reject(failure);
      });
    });
  }));
  return center;
}

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Express, Request, Response, NextFunction } from 'express';
import { dataUrlToBuffer, extFromMime, imageDimensions, sniffMime } from './util.ts';
import type { SourceEntry, SourceFetcher, SourceSnapshot } from './prompt-sources/types.ts';

export const PROMPT_SOURCES = [
  { id: 'banana-prompt-quicker', name: 'Banana Prompt Quicker', url: 'https://glidea.github.io/banana-prompt-quicker' },
  { id: 'davidwu-gpt-image2', name: 'DavidWu GPT Image 2', url: 'https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts' },
  { id: 'freestylefly-gpt-image2', name: 'Freestylefly GPT Image 2', url: 'https://github.com/freestylefly/awesome-gpt-image-2' },
  { id: 'awesome-gpt-image', name: 'Awesome GPT Image', url: 'https://github.com/ZeroLu/awesome-gpt-image' },
  { id: 'awesome-gpt4o', name: 'Awesome GPT-4o', url: 'https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts' },
  { id: 'youmind-gpt-image2', name: 'YouMind GPT Image 2', url: 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2', note: '同步 GitHub 仓库公开的 README 样例，不含官网全站数据。' },
  { id: 'youmind-nano-banana-pro', name: 'YouMind Nano Banana Pro', url: 'https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts', note: '同步 GitHub 仓库公开的 README 样例，不含官网全站数据。' },
  { id: 'comfyui-prompts', name: 'ComfyUI提示词', url: 'https://comfyit.cn/prompts' },
] as const;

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
}
const EMPTY_STATE: PromptSourceState = {
  status: 'idle', lastSuccessAt: null, lastAttemptAt: null, lastCount: 0, lastSuccessCount: 0,
  addedCount: 0, updatedCount: 0, failedCount: 0, error: '',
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

interface PromptCenterOptions {
  db: DatabaseSync;
  mediaDir: string;
  fetcher: SourceFetcher;
  loadSnapshot?: (sourceId: string, fetcher: SourceFetcher) => Promise<SourceSnapshot>;
}

async function loadSnapshot(sourceId: string, fetcher: SourceFetcher): Promise<SourceSnapshot> {
  if (sourceId === 'banana-prompt-quicker' || sourceId === 'comfyui-prompts') {
    return (await import('./prompt-sources/web.ts')).fetchWebSource(sourceId, fetcher);
  }
  return (await import('./prompt-sources/github.ts')).fetchGithubSource(sourceId, fetcher);
}

/** One service owns the persistent prompt library and the bounded source/image queues. */
export class PromptCenter {
  private db: DatabaseSync;
  private mediaDir: string;
  private fetcher: SourceFetcher;
  private loader: NonNullable<PromptCenterOptions['loadSnapshot']>;
  private pending: string[] = [];
  private active = new Set<string>();
  private completions = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  private imagesActive = 0;
  private imageWaiters: (() => void)[] = [];
  private imagePromises = new Map<string, Promise<string>>();

  constructor(options: PromptCenterOptions) {
    this.db = options.db; this.mediaDir = options.mediaDir; this.fetcher = options.fetcher;
    this.loader = options.loadSnapshot ?? loadSnapshot;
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
      CREATE TABLE IF NOT EXISTS prompt_image_cache (url TEXT PRIMARY KEY, local_url TEXT NOT NULL, etag TEXT NOT NULL DEFAULT '', last_modified TEXT NOT NULL DEFAULT '');`);
    const columns = new Set(this.db.prepare('PRAGMA table_info(prompts)').all().map((row) => row.name));
    const additions = {
      images: "TEXT NOT NULL DEFAULT '[]'", source_id: 'TEXT', external_id: "TEXT NOT NULL DEFAULT ''",
      source_url: "TEXT NOT NULL DEFAULT ''", author: "TEXT NOT NULL DEFAULT ''", imported_at: 'TEXT',
      local_edited: 'INTEGER NOT NULL DEFAULT 0', remote_hash: "TEXT NOT NULL DEFAULT ''",
    };
    for (const [column, definition] of Object.entries(additions)) {
      if (!columns.has(column)) this.db.exec(`ALTER TABLE prompts ADD COLUMN ${column} ${definition}`);
    }
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_prompts_source_external ON prompts(source_id, external_id) WHERE source_id IS NOT NULL; CREATE INDEX IF NOT EXISTS idx_prompts_updated ON prompts(updated_at DESC, id);');
    for (const source of PROMPT_SOURCES) {
      this.db.prepare('INSERT OR IGNORE INTO prompt_sources (id, state) VALUES (?, ?)').run(source.id, JSON.stringify(EMPTY_STATE));
      const state = this.state(source.id);
      if (state.status === 'syncing') this.saveState(source.id, { ...state, status: 'failed', error: '上次拉取因服务重启而中断，请重新拉取；已保存内容保持不变。' });
    }
  }

  private state(sourceId: string): PromptSourceState {
    const row = this.db.prepare('SELECT state FROM prompt_sources WHERE id = ?').get(sourceId);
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
    const source = PROMPT_SOURCES.find((entry) => entry.id === row.source_id);
    return { ...row, params: json(row.params, {}), favorite: Boolean(row.favorite), images: json<string[]>(row.images, []),
      sourceId: row.source_id ?? null, sourceName: source?.name ?? null, sourceUrl: row.source_url || '',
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
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM prompts WHERE ${sql}`).get(...args)?.n ?? 0);
    const personalFirst = query.limit === undefined ? 'CASE WHEN source_id IS NULL THEN 0 ELSE 1 END,' : '';
    const items = this.db.prepare(`SELECT * FROM prompts WHERE ${sql} ORDER BY favorite DESC, ${personalFirst} updated_at DESC, id LIMIT ? OFFSET ?`).all(...args, limit, offset).map((row) => this.row(row));
    const categories = this.db.prepare("SELECT category AS v, COUNT(*) AS n FROM prompts WHERE category != '' GROUP BY category ORDER BY n DESC").all();
    return { items, categories, total, hasMore: offset + items.length < total };
  }

  listSources() {
    return PROMPT_SOURCES.map((source) => ({ ...source, ...this.state(source.id),
      totalCount: Number(this.db.prepare('SELECT COUNT(*) AS n FROM prompts WHERE source_id = ?').get(source.id)?.n ?? 0) }));
  }
  startSync(sourceId: string) {
    if (!PROMPT_SOURCES.some((source) => source.id === sourceId)) throw new PromptCenterError(404, '提示词来源不存在');
    if (!this.completions.has(sourceId)) {
      this.saveState(sourceId, { ...this.state(sourceId), status: 'syncing', lastAttemptAt: now(), lastCount: 0, addedCount: 0, updatedCount: 0, failedCount: 0, error: '' });
      let resolve!: () => void;
      this.completions.set(sourceId, { promise: new Promise<void>((done) => { resolve = done; }), resolve });
      this.pending.push(sourceId);
      setImmediate(() => this.drain());
    }
    return this.listSources().find((source) => source.id === sourceId)!;
  }
  startAll() { return PROMPT_SOURCES.map((source) => this.startSync(source.id)); }
  async waitForSync(sourceId: string) { await this.completions.get(sourceId)?.promise; }
  private drain() {
    while (this.active.size < 2 && this.pending.length) {
      const sourceId = this.pending.shift()!; this.active.add(sourceId);
      this.syncSource(sourceId).catch((error) => {
        const state = this.state(sourceId); const successful = state.lastCount > 0;
        this.saveState(sourceId, { ...state, status: successful ? 'partial' : 'failed',
          lastSuccessAt: successful ? now() : state.lastSuccessAt, lastSuccessCount: successful ? state.lastCount : state.lastSuccessCount,
          error: error instanceof Error ? error.message : '拉取失败' });
      }).finally(() => {
        this.active.delete(sourceId); const completion = this.completions.get(sourceId);
        this.completions.delete(sourceId); completion?.resolve(); this.drain();
      });
    }
  }

  private async syncSource(sourceId: string) {
    const snapshot = await this.loader(sourceId, this.fetcher);
    const sourceFailures = (snapshot as SourceSnapshot & { failedCount?: number }).failedCount;
    this.saveState(sourceId, { ...this.state(sourceId), failedCount: Number.isFinite(sourceFailures) ? Math.max(0, Math.floor(sourceFailures!)) : 0 });
    if (!Array.isArray(snapshot.entries) || !snapshot.entries.length) throw new Error(snapshot.warnings?.join('；') || '来源没有返回可导入的提示词，请核对来源数据或稍后重试。');
    const unique = new Map<string, SourceEntry>();
    let invalidEntries = 0;
    for (const entry of snapshot.entries) {
      if (entry.externalId && entry.content?.trim()) unique.set(entry.externalId, entry);
      else invalidEntries += 1;
    }
    if (invalidEntries) this.saveState(sourceId, { ...this.state(sourceId), failedCount: this.state(sourceId).failedCount + invalidEntries });
    if (!unique.size) throw new Error('来源没有返回有效的提示词内容。');
    const failures: string[] = [...(snapshot.warnings ?? [])];
    const checkedImages = new Map<string, Promise<string>>();
    for (const entry of unique.values()) {
      const images: string[] = []; let complete = true;
      const remoteImages = [...new Set(entry.images ?? [])];
      for (let i = 0; i < remoteImages.length; i += 4) {
        const batch = await Promise.allSettled(remoteImages.slice(i, i + 4).map((url) => {
          if (!checkedImages.has(url)) checkedImages.set(url, this.cacheImage(url, true));
          return checkedImages.get(url)!;
        }));
        for (const result of batch) {
          if (result.status === 'fulfilled') images.push(result.value);
          else { complete = false; if (failures.length < 5) failures.push(`${entry.title}：${result.reason instanceof Error ? result.reason.message : '图片下载失败'}`); }
        }
      }
      const change = this.upsertSource(sourceId, entry, images, complete);
      const state = this.state(sourceId);
      this.saveState(sourceId, { ...state, lastCount: state.lastCount + (complete ? 1 : 0),
        addedCount: state.addedCount + (change === 'added' ? 1 : 0), updatedCount: state.updatedCount + (change === 'updated' ? 1 : 0), failedCount: state.failedCount + (complete ? 0 : 1) });
    }
    const state = this.state(sourceId);
    const successful = state.lastCount > 0;
    this.saveState(sourceId, { ...state, status: successful ? (failures.length || state.failedCount ? 'partial' : 'success') : 'failed',
      lastSuccessAt: successful ? now() : state.lastSuccessAt, lastSuccessCount: successful ? state.lastCount : state.lastSuccessCount,
      error: failures.slice(0, 5).join('；') });
  }

  private upsertSource(sourceId: string, entry: SourceEntry, images: string[], complete: boolean): 'added' | 'updated' | 'unchanged' {
    let old: any = this.db.prepare('SELECT * FROM prompts WHERE source_id = ? AND external_id = ?').get(sourceId, entry.externalId);
    let migrateIdentity = false;
    // Adopt a URL-based identity only when exactly one unchanged legacy item can be identified.
    // Ambiguous same-title variants and locally changed text remain separate records.
    if (!old && entry.externalId.startsWith('url:')) {
      const legacy = this.db.prepare("SELECT * FROM prompts WHERE source_id=? AND title=? AND content=? AND external_id NOT LIKE 'url:%' LIMIT 2")
        .all(sourceId, entry.title, entry.content);
      if (legacy.length === 1) { old = legacy[0]; migrateIdentity = true; }
    }
    const remoteHash = hash(JSON.stringify({ title: entry.title, content: entry.content, negative: entry.negative ?? '', category: entry.category ?? '', images: entry.images, author: entry.author ?? '', sourceUrl: entry.sourceUrl }));
    const stamp = now();
    return this.transaction(() => {
      if (migrateIdentity) this.db.prepare('UPDATE prompts SET external_id=? WHERE id=?').run(entry.externalId, old.id);
      if (!old) {
        const promptId = id('p_');
        this.db.prepare(`INSERT INTO prompts (id,title,category,content,negative,images,source_id,external_id,source_url,author,imported_at,remote_hash,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(promptId, entry.title || '未命名提示词', entry.category ?? '', entry.content, entry.negative ?? '', JSON.stringify(images), sourceId, entry.externalId, entry.sourceUrl ?? '', entry.author ?? '', stamp, remoteHash, stamp, stamp);
        this.version(promptId, entry.content, entry.negative ?? '', '从内置来源导入', stamp);
        return 'added';
      }
      if (old.local_edited) return 'unchanged';
      const oldImages = json<string[]>(old.images, []);
      // A temporarily unavailable image must not remove a previously cached example.
      const mergedImages = complete ? images : [...new Set([...images, ...oldImages])];
      if (old.remote_hash === remoteHash && JSON.stringify(oldImages) === JSON.stringify(mergedImages)) return 'unchanged';
      this.db.prepare(`UPDATE prompts SET title=?,category=?,content=?,negative=?,images=?,source_url=?,author=?,imported_at=?,remote_hash=?,updated_at=? WHERE id=?`)
        .run(entry.title || '未命名提示词', entry.category ?? '', entry.content, entry.negative ?? '', JSON.stringify(mergedImages), entry.sourceUrl ?? '', entry.author ?? '', stamp, remoteHash, stamp, old.id);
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
  async cacheImage(url: string, revalidate = false): Promise<string> {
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
      const headers: Record<string, string> = {};
      if (cachedExists) {
        if (cached.etag) headers['If-None-Match'] = cached.etag;
        if (cached.last_modified) headers['If-Modified-Since'] = cached.last_modified;
      }
      const response = await this.fetcher(url, { headers });
      if (response.status === 304 && cachedExists) return cached.local_url;
      if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`);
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
        .run(promptId, String(body.title ?? '').trim() || '未命名提示词', String(body.category ?? '默认'), content, String(body.negative ?? ''), JSON.stringify(body.params ?? {}), body.favorite ? 1 : 0, JSON.stringify(images), stamp, stamp);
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
  app.post('/api/prompt-sources/sync-all', wrap((_req, res) => res.json({ items: center.startAll() })));
  app.post('/api/prompt-sources/:id/sync', wrap((req, res) => res.json({ item: center.startSync(String(req.params.id)) })));
  app.get('/api/prompts', wrap((req, res) => res.json(center.listPrompts({ q: String(req.query.q ?? ''), category: String(req.query.category ?? ''), source: String(req.query.source ?? ''), favorite: req.query.favorite === '1' || req.query.favorite === 'true', limit: req.query.limit === undefined ? undefined : Number(req.query.limit), offset: Number(req.query.offset ?? 0) }))));
  app.post('/api/prompts', wrap(async (req, res) => res.json({ item: await center.createPrompt(req.body ?? {}) })));
  app.patch('/api/prompts/:id', wrap(async (req, res) => res.json({ item: await center.patchPrompt(String(req.params.id), req.body ?? {}) })));
  app.delete('/api/prompts/:id', wrap((req, res) => { center.removePrompt(String(req.params.id)); res.json({ ok: true }); }));
  app.get('/api/prompts/:id/versions', wrap((req, res) => res.json({ items: center.versions(String(req.params.id)) })));
  app.post('/api/prompt-images', wrap((req, res) => res.json(center.uploadImage(String(req.body?.data ?? '')))));
  app.get('/files/prompt-images/:name', wrap((req, res) => { const file = center.imageFile(String(req.params.name)); res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); res.sendFile(file); }));
  return center;
}

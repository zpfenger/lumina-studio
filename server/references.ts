import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dataUrlToBuffer, extFromMime, imageDimensions, sniffMime } from './util.ts';

export interface ReferenceInput { kind: 'image' | 'ref' | 'url'; assetId?: string; file?: string; url?: string; name?: string; sourceType?: string }
export interface ReferenceAsset {
  id: string; hash: string; file: string; url: string; name: string; sourceType: string; sourceFile: string;
  sourceUrl: string; favorite: boolean; tags: string[]; width: number; height: number; bytes: number;
  useCount: number; lastUsedAt: string | null; createdAt: string; deletedAt: string | null; missing: boolean;
}
export interface ReferenceOptions { db: DatabaseSync; refsDir: string; outDir: string }
export class ReferenceError extends Error { status = 400; }
const parse = <T>(value: unknown, fallback: T): T => { try { return typeof value === 'string' ? JSON.parse(value) : fallback; } catch { return fallback; } };
function safeName(value: string): string {
  if (!value || value !== path.basename(value) || /[\\/:\x00-\x1f]/.test(value) || value.startsWith('.')) throw new ReferenceError('参考图文件名无效');
  return value;
}

/** Reference images retain their own content snapshot, independently of generated-image lifetime. */
export class ReferenceLibrary {
  private options: ReferenceOptions;
  constructor(options: ReferenceOptions) {
    this.options = options;
    fs.mkdirSync(options.refsDir, { recursive: true });
    options.db.exec(`CREATE TABLE IF NOT EXISTS reference_assets (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, file TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'upload', source_file TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '',
      favorite INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
      deleted_at TEXT, missing INTEGER NOT NULL DEFAULT 0
    ); CREATE TABLE IF NOT EXISTS reference_usage (
      usage_key TEXT NOT NULL, asset_id TEXT NOT NULL REFERENCES reference_assets(id), task_id TEXT,
      created_at TEXT NOT NULL, PRIMARY KEY(usage_key,asset_id)
    ); CREATE INDEX IF NOT EXISTS idx_reference_usage_asset ON reference_usage(asset_id,created_at);`);
  }
  private asset(row: any): ReferenceAsset {
    const usage = this.options.db.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM reference_usage WHERE asset_id=?').get(row.id) as any;
    return { id: row.id, hash: row.hash, file: row.file, url: `/files/refs/${encodeURIComponent(row.file)}`, name: row.name || row.file,
      sourceType: row.source_type, sourceFile: row.source_file, sourceUrl: row.source_url, favorite: Boolean(row.favorite), tags: parse(row.tags, []),
      width: row.width, height: row.height, bytes: row.bytes, useCount: Number(usage?.n || 0), lastUsedAt: usage?.latest || null,
      createdAt: row.created_at, deletedAt: row.deleted_at, missing: Boolean(row.missing) || !fs.existsSync(path.join(this.options.refsDir, row.file)) };
  }
  get(id: string): ReferenceAsset | null {
    const row = this.options.db.prepare('SELECT * FROM reference_assets WHERE id=?').get(id);
    return row ? this.asset(row) : null;
  }
  list(query: { q?: string; favorite?: boolean; recent?: boolean; trash?: boolean; limit?: number; offset?: number } = {}) {
    const conditions = [query.trash ? 'a.deleted_at IS NOT NULL' : 'a.deleted_at IS NULL']; const args: (string | number)[] = [];
    if (query.q?.trim()) { conditions.push('(a.name LIKE ? OR a.source_file LIKE ? OR a.tags LIKE ?)'); args.push(...Array(3).fill(`%${query.q.trim()}%`)); }
    if (query.favorite) conditions.push('a.favorite=1');
    if (query.recent) conditions.push('EXISTS(SELECT 1 FROM reference_usage u WHERE u.asset_id=a.id)');
    const where = conditions.join(' AND '); const total = (this.options.db.prepare(`SELECT COUNT(*) AS n FROM reference_assets a WHERE ${where}`).get(...args) as any).n as number;
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(query.limit) || 48))); const offset = Math.max(0, Math.trunc(Number(query.offset) || 0));
    const order = query.recent ? '(SELECT MAX(created_at) FROM reference_usage u WHERE u.asset_id=a.id) DESC' : 'a.created_at DESC';
    const items = this.options.db.prepare(`SELECT a.* FROM reference_assets a WHERE ${where} ORDER BY ${order},a.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(row => this.asset(row));
    return { items, total, hasMore: offset + items.length < total };
  }
  registerBuffer(buf: Buffer, source: { name?: string; type?: string; file?: string; url?: string; createdAt?: string } = {}): ReferenceAsset {
    if (!buf.length || buf.length > 100 * 1024 * 1024) throw new ReferenceError('参考图须为非空图片，且不超过 100 MB');
    const mime = sniffMime(buf); const dims = imageDimensions(buf.subarray(0, 262144));
    if (!dims || dims.width < 1 || dims.height < 1 || !/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new ReferenceError('参考图仅支持有效的 PNG、JPEG、WebP 或 GIF');
    const hash = crypto.createHash('sha256').update(buf).digest('hex'); const id = `r_${hash}`; const file = `${hash}.${extFromMime(mime)}`;
    const full = path.join(this.options.refsDir, file); if (!fs.existsSync(full)) fs.writeFileSync(full, buf);
    this.options.db.prepare(`INSERT INTO reference_assets(id,hash,file,name,source_type,source_file,source_url,width,height,bytes,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(hash) DO UPDATE SET missing=0`).run(id, hash, file, source.name || source.file || file,
      source.type || 'upload', source.file || '', source.url || '', dims.width, dims.height, buf.length, source.createdAt || new Date().toISOString());
    return this.get(id)!;
  }
  upload(data: string, name?: string) { return this.registerBuffer(dataUrlToBuffer(data).buf, { name, type: 'upload' }); }
  toRef(asset: ReferenceAsset): ReferenceInput & { url: string } { return { kind: 'ref', assetId: asset.id, file: asset.file, url: asset.url, name: asset.name, sourceType: asset.sourceType }; }
  /** 图片库作品：删除参考图条目时只移除参考图显示，不删除作品图库里的原图。 */
  static isGalleryAsset(asset: Pick<ReferenceAsset, 'sourceType'>) { return asset.sourceType === 'gallery' || asset.sourceType === 'image'; }
  /** 永久删除参考图条目；删除记录、使用记录和 refs 目录中的快照文件（图片库原图位于 out/，不受影响）。 */
  remove(id: string): { asset: ReferenceAsset; mode: 'display' | 'deleted' } {
    const asset = this.get(id); if (!asset) throw new ReferenceError('参考图不存在');
    const mode = ReferenceLibrary.isGalleryAsset(asset) ? 'display' : 'deleted';
    const db = this.options.db; db.exec('SAVEPOINT reference_remove');
    try {
      db.prepare('DELETE FROM reference_usage WHERE asset_id=?').run(id);
      db.prepare('DELETE FROM reference_assets WHERE id=?').run(id);
      if (asset.file && asset.file === path.basename(asset.file) && /^[a-f0-9]{64}\.[a-z0-9]+$/i.test(asset.file)) {
        const remaining = db.prepare('SELECT COUNT(*) AS n FROM reference_assets WHERE file=?').get(asset.file) as any;
        if (!Number(remaining?.n)) fs.rmSync(path.join(this.options.refsDir, asset.file), { force: true });
      }
      db.exec('RELEASE reference_remove');
      return { asset, mode };
    } catch (error) { db.exec('ROLLBACK TO reference_remove'); db.exec('RELEASE reference_remove'); throw error; }
  }
  normalize(input: ReferenceInput, options: { allowMissing?: boolean; allowDeleted?: boolean } = {}): ReferenceInput & { url: string } {
    if (input.assetId) {
      const asset = this.get(String(input.assetId)); if (!asset) throw new ReferenceError('参考图不存在，请重新选择');
      if (asset.deletedAt && !options.allowDeleted) throw new ReferenceError('参考图已在回收站，请先恢复');
      if (asset.missing && !options.allowMissing) throw new ReferenceError(`参考图文件缺失：${asset.name}`);
      return this.toRef(asset);
    }
    let kind = input.kind; let file = input.file;
    if (!file && input.url) {
      const local = /^\/files\/(out|refs)\/([^/?#]+)(?:[?#].*)?$/.exec(input.url);
      if (local) { kind = local[1] === 'out' ? 'image' : 'ref'; try { file = decodeURIComponent(local[2]!); } catch { throw new ReferenceError('参考图地址无效'); } }
    }
    if (!file && input.url && /^https?:\/\//i.test(input.url) && options.allowMissing) {
      const hash = crypto.createHash('sha256').update(`missing:url:${input.url}`).digest('hex'); const id = `r_${hash}`;
      this.options.db.prepare(`INSERT OR IGNORE INTO reference_assets(id,hash,file,name,source_type,source_file,source_url,created_at,missing) VALUES (?,?,?,?,?,?,?,?,1)`)
        .run(id, hash, `${hash}.png`, input.name || '历史外部参考图', 'url', '', input.url, new Date().toISOString());
      return this.toRef(this.get(id)!);
    }
    if (!file || !['image', 'ref'].includes(kind)) throw new ReferenceError('请先将外部图片保存到参考图库');
    safeName(file);
    let full = path.join(kind === 'image' ? this.options.outDir : this.options.refsDir, file);
    if (!fs.existsSync(full) && kind === 'image') {
      const image = this.options.db.prepare('SELECT trash_path FROM images WHERE file=?').get(file) as any;
      if (image?.trash_path) { const candidate = path.resolve(this.options.outDir, image.trash_path); const relative = path.relative(path.join(this.options.outDir, '.trash'), candidate); if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) full = candidate; }
    }
    if (!fs.existsSync(full)) {
      if (!options.allowMissing) throw new ReferenceError(`参考图文件缺失：${input.name || file}`);
      const hash = crypto.createHash('sha256').update(`missing:${kind}:${file}`).digest('hex'); const id = `r_${hash}`;
      this.options.db.prepare(`INSERT OR IGNORE INTO reference_assets(id,hash,file,name,source_type,source_file,source_url,created_at,missing) VALUES (?,?,?,?,?,?,?,?,1)`)
        .run(id, hash, file, input.name || file, kind, file, input.url || '', new Date().toISOString());
      return this.toRef(this.get(id)!);
    }
    const asset = this.registerBuffer(fs.readFileSync(full), { name: input.name, type: kind === 'image' ? 'gallery' : 'upload', file, url: input.url });
    if (asset.deletedAt && !options.allowDeleted) throw new ReferenceError('该参考图已在回收站，请先恢复');
    return this.toRef(asset);
  }
  recordUsage(refs: ReferenceInput[], usageKey: string, taskId: string | null, stamp = new Date().toISOString()) {
    for (const ref of refs) if (ref.assetId && this.get(ref.assetId)) this.options.db.prepare('INSERT OR IGNORE INTO reference_usage(usage_key,asset_id,task_id,created_at) VALUES (?,?,?,?)').run(usageKey, ref.assetId, taskId, stamp);
  }
  patch(id: string, body: { favorite?: boolean; name?: string; tags?: string[]; trash?: boolean }): ReferenceAsset {
    if (!this.get(id)) throw new ReferenceError('参考图不存在');
    if (body.favorite !== undefined && typeof body.favorite !== 'boolean' || body.trash !== undefined && typeof body.trash !== 'boolean') throw new ReferenceError('参考图状态无效');
    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 240)) throw new ReferenceError('名称须为 1 到 240 个字符');
    if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some(tag => typeof tag !== 'string' || tag.length > 80))) throw new ReferenceError('标签无效');
    if (body.favorite !== undefined) this.options.db.prepare('UPDATE reference_assets SET favorite=? WHERE id=?').run(body.favorite ? 1 : 0, id);
    if (body.name !== undefined) { const name = String(body.name).trim(); if (!name || name.length > 240) throw new ReferenceError('名称须为 1 到 240 个字符'); this.options.db.prepare('UPDATE reference_assets SET name=? WHERE id=?').run(name, id); }
    if (body.tags !== undefined) { if (!Array.isArray(body.tags) || body.tags.some(tag => typeof tag !== 'string' || tag.length > 80)) throw new ReferenceError('标签无效'); this.options.db.prepare('UPDATE reference_assets SET tags=? WHERE id=?').run(JSON.stringify([...new Set(body.tags.map(t => t.trim()).filter(Boolean))].slice(0, 30)), id); }
    if (body.trash !== undefined) this.options.db.prepare('UPDATE reference_assets SET deleted_at=? WHERE id=?').run(body.trash ? new Date().toISOString() : null, id);
    return this.get(id)!;
  }
  history(id: string) { return this.options.db.prepare('SELECT usage_key AS usageKey,task_id AS taskId,created_at AS createdAt FROM reference_usage WHERE asset_id=? ORDER BY created_at DESC LIMIT 100').all(id); }
  /** Repair a URL placeholder and remap historical users to the real content identity. */
  repair(id: string, buffer: Buffer): ReferenceAsset {
    const previous = this.get(id); if (!previous) throw new ReferenceError('参考图不存在');
    const db = this.options.db; db.exec('SAVEPOINT reference_repair');
    try {
      const current = this.registerBuffer(buffer, { name: previous.name, type: previous.sourceType, file: previous.sourceFile, url: previous.sourceUrl, createdAt: previous.createdAt });
      const tags = [...new Set([...current.tags, ...previous.tags])];
      db.prepare('UPDATE reference_assets SET name=?,favorite=MAX(favorite,?),tags=?,deleted_at=? WHERE id=?').run(previous.name, previous.favorite ? 1 : 0, JSON.stringify(tags), previous.deletedAt, current.id);
      if (current.id !== previous.id) {
        db.prepare('INSERT OR IGNORE INTO reference_usage(usage_key,asset_id,task_id,created_at) SELECT usage_key,?,task_id,created_at FROM reference_usage WHERE asset_id=?').run(current.id, previous.id);
        db.prepare('DELETE FROM reference_usage WHERE asset_id=?').run(previous.id);
        for (const table of ['tasks', 'images']) if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)) for (const row of db.prepare(`SELECT id,refs FROM ${table}`).all() as any[]) {
          const refs = parse<ReferenceInput[]>(row.refs, []); let changed = false;
          for (let i = 0; i < refs.length; i += 1) if (refs[i]?.assetId === previous.id) { refs[i] = this.toRef(current); changed = true; }
          if (changed) db.prepare(`UPDATE ${table} SET refs=? WHERE id=?`).run(JSON.stringify(refs), row.id);
        }
        if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='canvases'").get()) for (const row of db.prepare('SELECT id,data FROM canvases').all() as any[]) {
          const data = parse<{ nodes?: any[] }>(row.data, {}); let changed = false;
          for (const node of data.nodes || []) if (node.referenceAssetId === previous.id) { node.referenceAssetId = current.id; if (!node.imageId) { node.file = current.file; node.url = current.url; node.refKind = 'ref'; } changed = true; }
          if (changed) db.prepare('UPDATE canvases SET data=? WHERE id=?').run(JSON.stringify(data), row.id);
        }
        db.prepare('DELETE FROM reference_assets WHERE id=?').run(previous.id);
      }
      db.exec('RELEASE reference_repair'); return this.get(current.id)!;
    } catch (error) { db.exec('ROLLBACK TO reference_repair'); db.exec('RELEASE reference_repair'); throw error; }
  }
  /** Repeatable legacy indexing: references from results and tasks share the same task usage key. */
  backfill() {
    const exists = (table: string) => Boolean(this.options.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table));
    let indexed = 0; let missing = 0;
    for (const table of ['tasks', 'images']) if (exists(table)) for (const row of this.options.db.prepare(`SELECT * FROM ${table}`).all() as any[]) {
      const refs = parse<ReferenceInput[]>(row.refs, []); if (!Array.isArray(refs)) continue;
      const normalized: ReferenceInput[] = [];
      for (const ref of refs) { try { const next = this.normalize(ref, { allowMissing: true, allowDeleted: true }); normalized.push(next); indexed += 1; if (this.get(next.assetId!)?.missing) missing += 1; } catch { normalized.push(ref); } }
      const taskId = table === 'tasks' ? row.id : row.task_id || null;
      const task = table === 'images' && taskId && exists('tasks') ? this.options.db.prepare('SELECT meta FROM tasks WHERE id=?').get(taskId) as { meta: string } | undefined : undefined;
      const meta = parse<Record<string, any>>(table === 'tasks' ? row.meta : task?.meta, {});
      const batch = taskId && exists('generation_batch_items') ? this.options.db.prepare('SELECT batch_id FROM generation_batch_items WHERE task_id=? LIMIT 1').get(taskId) as { batch_id: string } | undefined : undefined;
      const previous = taskId ? this.options.db.prepare('SELECT usage_key FROM reference_usage WHERE task_id=? ORDER BY created_at LIMIT 1').get(taskId) as { usage_key: string } | undefined : undefined;
      const key = String(meta.batchId || meta.generationBatchId || batch?.batch_id || previous?.usage_key || taskId || `legacy-image:${row.id}`);
      if (taskId && key !== taskId) for (const ref of normalized) if (ref.assetId) this.options.db.prepare('DELETE FROM reference_usage WHERE usage_key=? AND asset_id=? AND task_id=?').run(taskId, ref.assetId, taskId);
      this.recordUsage(normalized, key, taskId, row.created_at);
      this.options.db.prepare(`UPDATE ${table} SET refs=? WHERE id=?`).run(JSON.stringify(normalized), row.id);
    }
    if (exists('canvases')) for (const row of this.options.db.prepare('SELECT id,data FROM canvases').all() as any[]) {
      const data = parse<{ nodes?: any[] }>(row.data, {}); let changed = false;
      for (const node of data.nodes || []) if (node.type === 'image' && (node.file || node.url)) { try { const ref = this.normalize({ kind: node.refKind || (node.imageId ? 'image' : 'ref'), file: node.file, url: node.url, name: node.title }, { allowMissing: true, allowDeleted: true }); node.referenceAssetId = ref.assetId; if (!node.imageId) { node.refKind = 'ref'; node.file = ref.file; node.url = ref.url; } changed = true; } catch { /* unavailable external references remain unchanged */ } }
      if (changed) this.options.db.prepare('UPDATE canvases SET data=? WHERE id=?').run(JSON.stringify(data), row.id);
    }
    for (const file of fs.readdirSync(this.options.refsDir)) if (/\.(png|jpe?g|webp|gif)$/i.test(file)) { try { this.normalize({ kind: 'ref', file }, { allowDeleted: true }); } catch { /* index valid uploaded images only */ } }
    return { indexed, missing };
  }
}

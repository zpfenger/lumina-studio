import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, run, insert, parseJson, nowIso } from './db.ts';
import { OUT_DIR, TRASH_DIR, THUMB_DIR, REFS_DIR, IMAGE_EXT } from './config.ts';
import { imageDimensions, ratioLabel, ratioOfName, timeStamp, extFromMime, dataUrlToBuffer, sniffMime } from './util.ts';
import type { GenImage, RefItem } from './providers.ts';
import { references } from './reference-store.ts';

export interface ImageRow {
  id: number;
  file: string;
  url: string;
  thumb: string;
  projectId: string | null;
  taskId: string | null;
  prompt: string;
  negativePrompt: string;
  revisedPrompt: string;
  model: string;
  modelId: string | null;
  provider: string;
  mode: string;
  size: string;
  width: number;
  height: number;
  ratio: string;
  bytes: number;
  favorite: boolean;
  tags: string[];
  elapsed: number;
  note: string;
  createdAt: string;
  deletedAt: string | null;
}

export const fileUrl = (file: string) => `/files/out/${encodeURIComponent(file)}`;
export const thumbUrl = (file: string) => `/files/thumb/${encodeURIComponent(file)}`;
export const refUrl = (ref: RefItem) => {
  if (ref.kind === 'ref' && ref.file) return `/files/refs/${encodeURIComponent(ref.file)}`;
  if (ref.kind === 'image' && ref.file) return fileUrl(ref.file);
  return ref.url || '';
};

const IMAGE_LIST_COLS = `
  id, file, project_id, task_id, prompt, negative_prompt, revised_prompt,
  model, model_id, provider, mode, size, width, height, ratio, bytes,
  favorite, elapsed, note, created_at, deleted_at
`.trim();

function tagMap(ids?: number[]): Map<number, string[]> {
  if (ids && !ids.length) return new Map();
  const rows = ids && ids.length <= 500
    ? all<{ image_id: number; tag: string }>(`SELECT image_id, tag FROM image_tags WHERE image_id IN (${ids.map(() => '?').join(',')})`, ...ids)
    : all<{ image_id: number; tag: string }>('SELECT image_id, tag FROM image_tags');
  const map = new Map<number, string[]>();
  for (const r of rows) {
    const list = map.get(r.image_id) || [];
    list.push(r.tag);
    map.set(r.image_id, list);
  }
  return map;
}

export function rowToImage(r: any, tags: string[] = []): ImageRow {
  return {
    id: r.id,
    file: r.file,
    url: fileUrl(r.file),
    thumb: thumbUrl(r.file),
    projectId: r.project_id,
    taskId: r.task_id,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    revisedPrompt: r.revised_prompt,
    model: r.model,
    modelId: r.model_id,
    provider: r.provider,
    mode: r.mode,
    size: r.size,
    width: r.width,
    height: r.height,
    ratio: r.ratio,
    bytes: r.bytes,
    favorite: Boolean(r.favorite),
    tags,
    elapsed: r.elapsed,
    note: r.note,
    createdAt: r.created_at,
    deletedAt: r.deleted_at,
  };
}

export function getImage(id: number) {
  const r = get('SELECT * FROM images WHERE id = ?', id);
  if (!r) return null;
  const tags = tagMap([id]).get(id) || [];
  const refs = parseJson<RefItem[]>(r.refs, []).map((ref) => ({ ...ref, url: refUrl(ref) }));
  return {
    ...rowToImage(r, tags),
    params: parseJson<Record<string, unknown>>(r.params, {}),
    response: parseJson<unknown>(r.response, {}),
    refs,
  };
}

export function imagesByIds(ids: number[]): ImageRow[] {
  if (!ids.length) return [];
  const unique = [...new Set(ids)];
  const rows: any[] = [];
  for (let i = 0; i < unique.length; i += 400) {
    const chunk = unique.slice(i, i + 400);
    rows.push(...all(`SELECT ${IMAGE_LIST_COLS} FROM images WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk));
  }
  const tags = tagMap(unique);
  return rows.map((r) => rowToImage(r, tags.get(r.id) || []));
}

export interface ImageQuery {
  q?: string;
  model?: string;
  provider?: string;
  project?: string;
  ratio?: string;
  tag?: string;
  favorite?: boolean;
  trash?: boolean;
  hasPrompt?: boolean;
  from?: string;
  to?: string;
  sort?: string;
  limit?: number;
  offset?: number;
}

export function queryImagesPage(f: ImageQuery): { items: ImageRow[]; total: number; hasMore: boolean } {
  const where: string[] = [f.trash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'];
  const params: unknown[] = [];
  if (f.q) {
    where.push('(prompt LIKE ? OR file LIKE ? OR note LIKE ? OR revised_prompt LIKE ?)');
    const like = `%${f.q}%`;
    params.push(like, like, like, like);
  }
  if (f.model) { where.push('model = ?'); params.push(f.model); }
  if (f.provider) { where.push('provider = ?'); params.push(f.provider); }
  if (f.project === '__none') where.push('project_id IS NULL');
  else if (f.project) { where.push('project_id = ?'); params.push(f.project); }
  if (f.ratio) { where.push('ratio = ?'); params.push(f.ratio); }
  if (f.favorite) where.push('favorite = 1');
  if (f.hasPrompt) where.push("prompt != ''");
  if (f.tag) { where.push('id IN (SELECT image_id FROM image_tags WHERE tag = ?)'); params.push(f.tag); }
  if (f.from) { where.push('created_at >= ?'); params.push(f.from); }
  if (f.to) { where.push('created_at <= ?'); params.push(f.to); }
  const whereSql = where.join(' AND ');
  const order = f.sort === 'oldest' ? 'created_at ASC' : f.sort === 'largest' ? 'bytes DESC' : 'created_at DESC';

  const hasLimit = typeof f.limit === 'number' && Number.isFinite(f.limit) && f.limit > 0;
  const limit = hasLimit ? Math.min(500, Math.max(1, Math.floor(f.limit!))) : 0;
  const offset = typeof f.offset === 'number' && Number.isFinite(f.offset) && f.offset > 0 ? Math.floor(f.offset) : 0;

  let total = 0;
  let rows: any[];
  if (hasLimit) {
    total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM images WHERE ${whereSql}`, ...params)?.n || 0;
    rows = all(`SELECT ${IMAGE_LIST_COLS} FROM images WHERE ${whereSql} ORDER BY ${order}, id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
  } else {
    rows = all(`SELECT ${IMAGE_LIST_COLS} FROM images WHERE ${whereSql} ORDER BY ${order}, id DESC`, ...params);
    total = rows.length;
  }

  const ids = rows.map((r) => r.id as number);
  const tags = tagMap(ids);
  const items = rows.map((r) => rowToImage(r, tags.get(r.id) || []));
  return { items, total, hasMore: offset + items.length < total };
}

export function queryImages(f: ImageQuery): ImageRow[] {
  return queryImagesPage(f).items;
}

export function facets() {
  const count = (col: string) => all<{ v: string; n: number }>(`SELECT ${col} AS v, COUNT(*) AS n FROM images WHERE deleted_at IS NULL AND ${col} != '' GROUP BY ${col} ORDER BY n DESC`);
  const agg = get<{ total: number; favorites: number; trash: number; totalBytes: number }>(`
    SELECT
      SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS total,
      SUM(CASE WHEN deleted_at IS NULL AND favorite = 1 THEN 1 ELSE 0 END) AS favorites,
      SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash,
      COALESCE(SUM(CASE WHEN deleted_at IS NULL THEN bytes ELSE 0 END), 0) AS totalBytes
    FROM images
  `);
  return {
    models: count('model'),
    providers: count('provider'),
    ratios: count('ratio'),
    tags: all<{ v: string; n: number }>('SELECT t.tag AS v, COUNT(*) AS n FROM image_tags t JOIN images i ON i.id = t.image_id WHERE i.deleted_at IS NULL GROUP BY t.tag ORDER BY n DESC'),
    total: agg?.total || 0,
    favorites: agg?.favorites || 0,
    trash: agg?.trash || 0,
    totalBytes: agg?.totalBytes || 0,
  };
}

/* ------------------------------------------------------------------
 * 保存生成结果
 * ------------------------------------------------------------------ */
export interface SaveMeta {
  taskId: string | null;
  projectId: string | null;
  prompt: string;
  negativePrompt: string;
  model: string;
  modelId: string | null;
  provider: string;
  mode: string;
  size: string;
  params: Record<string, unknown>;
  response: unknown;
  refs: RefItem[];
  elapsed: number;
}

export function saveGenerated(images: GenImage[], meta: SaveMeta): number[] {
  const stamp = timeStamp();
  const tag = String(meta.size || 'img').replace(/[*×]/g, 'x').replace(/[^0-9a-zA-Z]/g, '') || 'img';
  const ids: number[] = [];
  const savedFiles: string[] = [];
  images.forEach((img, i) => {
    const ext = extFromMime(img.type);
    const base = `${stamp}_${tag}_${i + 1}`;
    let name = `${base}.${ext}`;
    let n = 1;
    while (fs.existsSync(path.join(OUT_DIR, name))) name = `${base}-${++n}.${ext}`;
    fs.writeFileSync(path.join(OUT_DIR, name), img.buf);
    savedFiles.push(name);
    const dims = imageDimensions(img.buf.subarray(0, 262144));
    const res = insert('images', {
      file: name,
      project_id: meta.projectId,
      task_id: meta.taskId,
      prompt: meta.prompt,
      negative_prompt: meta.negativePrompt,
      revised_prompt: img.revisedPrompt || '',
      model: meta.model,
      model_id: meta.modelId,
      provider: meta.provider,
      mode: meta.mode,
      size: meta.size,
      width: dims?.width || 0,
      height: dims?.height || 0,
      ratio: ratioLabel(dims?.width, dims?.height),
      bytes: img.buf.length,
      favorite: 0,
      params: meta.params,
      response: meta.response ?? {},
      refs: meta.refs,
      elapsed: meta.elapsed,
      created_at: nowIso(),
    });
    ids.push(Number(res.lastInsertRowid));
  });
  // 后台异步预热常用缩略图，图库和画布首屏直接命中缓存
  for (const name of savedFiles) {
    thumbnailFor(name, 512).catch(() => {});
    thumbnailFor(name, 256).catch(() => {});
  }
  return ids;
}

/* ------------------------------------------------------------------
 * 同步 out/ 目录（启动时执行；把手动放进来的图片也收录）
 * ------------------------------------------------------------------ */
async function readHead(file: string): Promise<Buffer> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(262144);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export interface LegacyMeta {
  prompt?: string; revisedPrompt?: string; model?: string; provider?: string; mode?: string;
  size?: string; ratio?: string; elapsed?: number; createdAt?: string;
}

export async function syncOutDir(legacy: Record<string, LegacyMeta> = {}, defaultProject: string | null = null) {
  const entries = await fs.promises.readdir(OUT_DIR, { withFileTypes: true }).catch(() => []);
  const files = entries.filter((e) => e.isFile() && !e.name.startsWith('.') && IMAGE_EXT.test(e.name)).map((e) => e.name);
  const known = new Set(all<{ file: string }>('SELECT file FROM images WHERE deleted_at IS NULL').map((r) => r.file));
  let added = 0;
  for (const name of files) {
    if (known.has(name)) continue;
    const full = path.join(OUT_DIR, name);
    const st = await fs.promises.stat(full).catch(() => null);
    if (!st) continue;
    const dims = imageDimensions(await readHead(full).catch(() => Buffer.alloc(0)));
    const m = legacy[name] || {};
    const exists = get('SELECT id FROM images WHERE file = ?', name);
    if (exists) {
      // 文件名冲突（回收站里有同名旧记录）：让旧记录让位
      run('UPDATE images SET file = ? WHERE id = ?', `${name}.trashed-${exists.id}`, exists.id);
    }
    insert('images', {
      file: name,
      project_id: defaultProject,
      prompt: m.prompt || '',
      revised_prompt: m.revisedPrompt || '',
      model: m.model || '',
      provider: m.provider || '',
      mode: m.mode || (m.prompt ? 'generate' : 'import'),
      size: m.size || '',
      width: dims?.width || 0,
      height: dims?.height || 0,
      ratio: ratioLabel(dims?.width, dims?.height) || m.ratio || ratioOfName(name),
      bytes: st.size,
      params: m.size ? { size: m.size, legacy: true } : {},
      elapsed: m.elapsed || 0,
      created_at: m.createdAt || new Date(st.mtimeMs).toISOString(),
    });
    added += 1;
  }
  // 记录还在但文件被手动删了：清掉记录
  const alive = new Set(files);
  let removed = 0;
  for (const r of all<{ id: number; file: string }>('SELECT id, file FROM images WHERE deleted_at IS NULL')) {
    if (!alive.has(r.file)) {
      run('DELETE FROM images WHERE id = ?', r.id);
      removed += 1;
    }
  }
  return { scanned: files.length, added, removed };
}

/* ------------------------------------------------------------------
 * 回收站
 * ------------------------------------------------------------------ */
export function trashImages(ids: number[]) {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const bin = path.join(TRASH_DIR, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
  fs.mkdirSync(bin, { recursive: true });
  let ok = 0;
  for (const id of ids) {
    const r = get<{ file: string; deleted_at: string | null }>('SELECT file, deleted_at FROM images WHERE id = ?', id);
    if (!r || r.deleted_at) continue;
    const src = path.join(OUT_DIR, r.file);
    const ext = path.extname(r.file);
    const base = path.basename(r.file, ext);
    let target = path.join(bin, r.file);
    let n = 1;
    while (fs.existsSync(target)) target = path.join(bin, `${base}-${++n}${ext}`);
    try {
      if (fs.existsSync(src)) fs.renameSync(src, target);
      run('UPDATE images SET deleted_at = ?, trash_path = ? WHERE id = ?', nowIso(), path.relative(OUT_DIR, target), id);
      ok += 1;
    } catch (err: any) {
      console.warn(`  [trash] ${r.file} 移动失败：${err.message}`);
    }
  }
  return ok;
}

export function restoreImages(ids: number[]) {
  let ok = 0;
  for (const id of ids) {
    const r = get<{ file: string; trash_path: string | null }>('SELECT file, trash_path FROM images WHERE id = ? AND deleted_at IS NOT NULL', id);
    if (!r) continue;
    const src = r.trash_path ? path.join(OUT_DIR, r.trash_path) : '';
    let name = r.file.replace(/\.trashed-\d+$/, '');
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let n = 1;
    while (fs.existsSync(path.join(OUT_DIR, name)) || get('SELECT id FROM images WHERE file = ? AND id != ?', name, id)) name = `${base}-${++n}${ext}`;
    try {
      if (src && fs.existsSync(src)) fs.renameSync(src, path.join(OUT_DIR, name));
      else continue;
      run('UPDATE images SET deleted_at = NULL, trash_path = NULL, file = ? WHERE id = ?', name, id);
      ok += 1;
    } catch (err: any) {
      console.warn(`  [restore] ${r.file} 恢复失败：${err.message}`);
    }
  }
  return ok;
}

export function purgeImages(ids: number[]) {
  let ok = 0;
  for (const id of ids) {
    const r = get<{ trash_path: string | null }>('SELECT trash_path FROM images WHERE id = ? AND deleted_at IS NOT NULL', id);
    if (!r) continue;
    if (r.trash_path) fs.rmSync(path.join(OUT_DIR, r.trash_path), { force: true });
    run('DELETE FROM images WHERE id = ?', id);
    ok += 1;
  }
  return ok;
}

/* ------------------------------------------------------------------
 * 缩略图（sharp 可选：装不上就直接回原图）
 * ------------------------------------------------------------------ */
let sharpMod: any = undefined;
async function loadSharp() {
  if (sharpMod !== undefined) return sharpMod;
  try {
    sharpMod = (await import('sharp')).default;
  } catch (err: any) {
    console.warn(`  [thumb] sharp 不可用，图库将直接加载原图：${err.message}`);
    sharpMod = null;
  }
  return sharpMod;
}

const pendingThumbs = new Map<string, Promise<string | null>>();
const MAX_THUMB_CONCURRENCY = 4;
let activeThumbs = 0;
const thumbWaiters: (() => void)[] = [];

function acquireThumbSlot(): Promise<void> {
  if (activeThumbs < MAX_THUMB_CONCURRENCY) {
    activeThumbs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    thumbWaiters.push(() => {
      activeThumbs += 1;
      resolve();
    });
  });
}

function releaseThumbSlot() {
  activeThumbs = Math.max(0, activeThumbs - 1);
  const next = thumbWaiters.shift();
  if (next) next();
}

async function createThumbnail(src: string, out: string, label: string, w: number): Promise<string | null> {
  if (fs.existsSync(out)) return out;
  const k = out;
  if (pendingThumbs.has(k)) return pendingThumbs.get(k)!;
  const job = (async () => {
    await acquireThumbSlot();
    try {
      if (fs.existsSync(out)) return out;
      const sharp = await loadSharp();
      if (!sharp || !fs.existsSync(src)) return null;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;
      try {
        await sharp(src, { failOn: 'none', sequentialRead: true })
          .rotate()
          .resize({ width: w, withoutEnlargement: true })
          .webp({ quality: 80, effort: 4 })
          .toFile(tmp);
        fs.renameSync(tmp, out);
        return out;
      } catch (err: any) {
        fs.rmSync(tmp, { force: true });
        console.warn(`  [thumb] ${label} 生成失败：${err.message}`);
        return null;
      }
    } finally {
      releaseThumbSlot();
      pendingThumbs.delete(k);
    }
  })();
  pendingThumbs.set(k, job);
  return job;
}

export async function thumbnailFor(name: string, width: number): Promise<string | null> {
  const w = [256, 512, 768, 1024].find((x) => x >= width) || 1024;
  return createThumbnail(path.join(OUT_DIR, name), path.join(THUMB_DIR, `${name}.${w}.webp`), name, w);
}

/** 参考图库缩略图：从 data/refs 生成并缓存到 out/.thumbs/refs，避免列表直接解码原图导致滚动卡顿。 */
export async function refThumbnailFor(name: string, width: number): Promise<string | null> {
  const safe = path.basename(name);
  if (!safe || safe !== name || safe.startsWith('.') || !IMAGE_EXT.test(safe)) return null;
  const w = [256, 512, 768, 1024].find((x) => x >= width) || 1024;
  return createThumbnail(path.join(REFS_DIR, safe), path.join(THUMB_DIR, 'refs', `${safe}.${w}.webp`), `refs/${safe}`, w);
}

/* ------------------------------------------------------------------
 * 参考图上传（内容寻址，重复上传不占空间）
 * ------------------------------------------------------------------ */
export function saveRef(dataUrl: string, name?: string): RefItem & { url: string } {
  return references.toRef(references.upload(dataUrl, name));
}

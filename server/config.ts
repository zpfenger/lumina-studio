import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 项目根目录（server/ 的上一级） */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PORT = Number(process.env.PORT) || 4173;
export const HOST = process.env.HOST || '127.0.0.1';

/** 生成的图片仍然存放在 out/（老数据原地保留，不搬动、不改名） */
export const OUT_DIR = path.join(ROOT, 'out');
export const TRASH_DIR = path.join(OUT_DIR, '.trash');
export const THUMB_DIR = path.join(OUT_DIR, '.thumbs');

/** 新增的数据目录：SQLite、参考图、背景图 */
export const DATA_DIR = path.join(ROOT, 'data');
export const DB_FILE = path.join(DATA_DIR, 'studio.db');
export const REFS_DIR = path.join(DATA_DIR, 'refs');
export const BG_DIR = path.join(DATA_DIR, 'backgrounds');

export const WEB_DIST = path.join(ROOT, 'web', 'dist');
export const LEGACY_DIR = path.join(ROOT, 'legacy');

export const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
export const MAX_BODY = '200mb';
export const UPSTREAM_TIMEOUT = 8 * 60 * 1000;

for (const dir of [OUT_DIR, DATA_DIR, REFS_DIR, BG_DIR, THUMB_DIR]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
}

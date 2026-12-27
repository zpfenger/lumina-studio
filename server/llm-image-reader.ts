import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { LlmError, type LlmImageSource } from './llm.ts';
import type { ReferenceLibrary } from './references.ts';
import { sniffMime } from './util.ts';

export interface LlmImageReaderOptions {
  db: DatabaseSync;
  directories: { out: string; refs: string; 'prompt-images': string };
  references?: Pick<ReferenceLibrary, 'get'>;
}

/** Only local image assets are readable. External URLs and arbitrary filesystem paths are never fetched. */
export function createLlmImageReader(options: LlmImageReaderOptions) {
  const directories = options.directories;
  return async (source: LlmImageSource): Promise<{ buffer: Buffer; mime: string }> => {
    let kind: keyof typeof directories, filename: string;
    if (source.assetId) {
      const asset = options.references?.get(String(source.assetId)) ?? options.db.prepare('SELECT file,deleted_at AS deletedAt FROM reference_assets WHERE id=?').get(String(source.assetId)) as { file: string; deletedAt?: string | null; missing?: boolean } | null | undefined;
      if (!asset || asset.deletedAt || asset.missing) throw new LlmError(404, '参考图不存在、已删除或文件缺失');
      kind = 'refs'; filename = asset.file;
    } else if (source.imageId !== undefined) {
      if (!Number.isSafeInteger(source.imageId) || Number(source.imageId) < 1) throw new LlmError(400, '图片 ID 无效');
      const image = options.db.prepare('SELECT file,deleted_at FROM images WHERE id=?').get(source.imageId) as { file: string; deleted_at?: string | null } | undefined;
      if (!image || image.deleted_at) throw new LlmError(404, '图片不存在或已在回收站');
      kind = 'out'; filename = image.file;
    } else if (source.url) {
      const match = /^\/files\/(out|refs|prompt-images)\/([^/?#]+)(?:[?#].*)?$/.exec(source.url);
      if (!match) throw new LlmError(400, '反推仅支持本地图库、参考图或已缓存示例图片，请先上传外部图片');
      kind = match[1] as keyof typeof directories;
      try { filename = decodeURIComponent(match[2]!); } catch { throw new LlmError(400, '图片地址编码无效'); }
    } else if (source.file && ['image', 'ref'].includes(source.kind || '')) {
      kind = source.kind === 'image' ? 'out' : 'refs'; filename = source.file;
    } else throw new LlmError(400, '请选择本地图片或上传图片');
    if (!filename || filename.length > 400 || filename !== path.basename(filename) || /[\\/:\x00-\x1f]/.test(filename) || filename.startsWith('.') || !/\.(png|jpe?g|webp|gif)$/i.test(filename)) throw new LlmError(400, '图片文件名无效');
    const root = path.resolve(directories[kind]); const requested = path.join(root, filename);
    let file: string;
    try {
      const resolvedRoot = fs.realpathSync(root); file = fs.realpathSync(requested);
      const relative = path.relative(resolvedRoot, file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new LlmError(400, '图片不在允许的素材目录内');
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0 || stat.size > 20 * 1024 * 1024) throw new LlmError(400, '反推图片须为 20 MB 以内的非空文件');
    } catch (failure) { if (failure instanceof LlmError) throw failure; throw new LlmError(404, '本地图片文件不存在或无法读取'); }
    const buffer = fs.readFileSync(file);
    if (buffer.length > 20 * 1024 * 1024) throw new LlmError(400, '反推图片超过 20 MB');
    return { buffer, mime: sniffMime(buffer) };
  };
}

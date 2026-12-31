import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import { zipSync, unzipSync } from 'fflate';
import { ReferenceLibrary } from './references.ts';
import { initializeLlmSchema, isLocalLlmAddress } from './llm-schema.ts';
import { ZipStream, acquireExportSlot } from './stream-export.ts';

export type TransferType = 'config' | 'images' | 'prompts' | 'canvases';
type Row = Record<string, any>;
type Kind = 'out' | 'refs' | 'backgrounds' | 'prompt-images';
interface Asset { path: string; sha256: string }
interface Manifest { format: string; version: number; type: TransferType; tables: Record<string, Row[]>; assets: Asset[]; warnings?: string[] }
interface Options { db: DatabaseSync; dirs: Record<Kind, string>; thumbDir?: string; onImported?: (type: TransferType) => void; partBudget?: number }
export interface ExportRange { from?: string; to?: string }
interface ExportPart { tables: Record<string, Row[]>; paths: Set<string>; records: number; bytes: number; sources: Map<string, string>; warnings: string[] }
interface Operation { table: string; row: Row; existing?: Row; skipped: boolean }
const TABLES: Record<TransferType, string[]> = {
  config: ['providers', 'models', 'model_endpoints', 'presets', 'prompt_sources', 'settings', 'llm_connections', 'llm_models', 'llm_preferences'],
  images: ['projects', 'reference_assets', 'images'], prompts: ['prompts', 'prompt_versions', 'prompt_localizations'], canvases: ['projects', 'reference_assets', 'images', 'canvases'],
};
const LABELS: Record<string, string> = { settings: '系统设置', providers: '供应商', models: '模型', model_endpoints: '模型路由', presets: '参数预设', prompt_sources: '提示词来源', projects: '图片项目', reference_assets: '参考图资产', images: '图片', prompts: '提示词', prompt_versions: '提示词版本', prompt_localizations: '提示词译文', llm_connections: 'LLM 服务', llm_models: 'LLM 模型', llm_preferences: 'LLM 默认模型', canvases: '画布' };
const OPTIONAL_TABLES = new Set(['reference_assets', 'llm_connections', 'llm_models', 'llm_preferences', 'prompt_localizations']);
function keyColumns(table: string): string[] {
  if (table === 'settings' || table === 'llm_preferences') return ['key'];
  if (table === 'llm_models') return ['connection_id', 'model_id'];
  if (table === 'prompt_localizations') return ['prompt_id', 'language'];
  return ['id'];
}
function rowKey(table: string, row: Row): string { return JSON.stringify(keyColumns(table).map(key => row[key])); }
const MAX_ZIP = 200 * 1024 * 1024;
const MAX_UNPACKED = 512 * 1024 * 1024;
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const LOCAL = /^\/files\/(out|thumb|refs|backgrounds|prompt-images)\/([^/?#]+)(?:[?#].*)?$/;
const JSON_COLUMNS = new Set(['value', 'options', 'caps', 'params', 'response', 'refs', 'images', 'data', 'config', 'state']);
function fail(message: string): never { throw new TransferError(message); }
export class TransferError extends Error { status = 400; }
function filename(name: unknown): string {
  if (typeof name !== 'string' || !name || name.startsWith('.') || /[\\/:\x00-\x1f<>"|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || !IMAGE.test(name)) fail('数据包包含不合法的图片文件名');
  return name;
}
function assetParts(assetPath: string): [Kind, string] {
  const match = /^files\/(out|refs|backgrounds|prompt-images)\/([^/]+)$/.exec(assetPath);
  if (!match) fail('数据包包含不合法的附件路径');
  const kind = match[1] as Kind; const name = filename(match[2]);
  if (kind === 'prompt-images' && !/^[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(name)) fail('提示词图片文件名不合法');
  return [kind, name];
}
function parsed(value: string, label: string): any {
  try { return JSON.parse(value); } catch { return fail(`${label} 包含无效 JSON`); }
}
function localPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const match = LOCAL.exec(value); if (!match) return;
  let name: string;
  try { name = decodeURIComponent(match[2]!); } catch { return fail('图片地址编码不合法'); }
  return `files/${match[1] === 'thumb' ? 'out' : match[1]}/${filename(name)}`;
}
function mediaValue(table: string, column: string, row: Row, fn: (value: string) => string): any {
  const data = parsed(row[column], LABELS[table]!);
  // Only media fields are links. Text notes and prompts may contain the same literal strings.
  if (table === 'settings' && column === 'value' && row.key === 'theme' && data && typeof data.bgImage === 'string') data.bgImage = fn(data.bgImage);
  if (table === 'prompts' && column === 'images' && Array.isArray(data)) return data.map((value) => typeof value === 'string' ? fn(value) : value);
  if (table === 'images' && column === 'refs' && Array.isArray(data)) for (const ref of data) if (ref && typeof ref.url === 'string') ref.url = fn(ref.url);
  if (table === 'canvases' && column === 'data' && Array.isArray(data?.nodes)) for (const node of data.nodes) if (node && typeof node === 'object') {
    for (const key of ['url', 'thumb']) if (typeof node[key] === 'string') node[key] = fn(node[key]);
  }
  return data;
}

/** Portable, typed packages. Validation and planning do not mutate SQLite or media. */
export class DataTransfer {
  private options: Options;
  constructor(options: Options) { this.options = options; new ReferenceLibrary({ db: options.db, refsDir: options.dirs.refs, outDir: options.dirs.out }); initializeLlmSchema(options.db); }
  private rows(table: string): Row[] { return this.options.db.prepare(`SELECT * FROM ${table}`).all() as Row[]; }
  private full(assetPath: string): string { const [kind, name] = assetParts(assetPath); return path.join(this.options.dirs[kind], name); }

  private timeRange(filter?: ExportRange): { from?: number; to?: number } {
    const parse = (value: string | undefined, label: string) => {
      if (value === undefined || value === '') return undefined;
      const time = Date.parse(value);
      if (!Number.isFinite(time)) fail(`${label}格式不合法`);
      return time;
    };
    const from = parse(filter?.from, '开始时间'); const to = parse(filter?.to, '结束时间');
    if (from !== undefined && to !== undefined && from > to) fail('开始时间不能晚于结束时间');
    return { from, to };
  }

  private exportParts(type: TransferType, includeSecrets: boolean, filter?: ExportRange): ExportPart[] {
    this.type(type);
    const tables: Record<string, Row[]> = Object.fromEntries(TABLES[type].map((table) => [table, this.rows(table)]));
    const warnings = new Set<string>(); const sources = new Map<string, string>();
    const regular = (full: string) => { try { return fs.statSync(full).isFile(); } catch { return false; } };
    const resolve = (assetPath: string, allowTrash = false): string | undefined => {
      if (sources.has(assetPath)) return sources.get(assetPath);
      const full = this.full(assetPath); if (regular(full)) { sources.set(assetPath, full); return full; }
      if (allowTrash && assetPath.startsWith('files/out/')) {
        const name = assetParts(assetPath)[1];
        const row = this.options.db.prepare('SELECT trash_path FROM images WHERE file=? AND deleted_at IS NOT NULL').get(name) as Row | undefined;
        if (typeof row?.trash_path === 'string') {
          const trashRoot = path.join(this.options.dirs.out, '.trash'); const candidate = path.resolve(this.options.dirs.out, row.trash_path);
          const relative = path.relative(trashRoot, candidate);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative) && regular(candidate)) { sources.set(assetPath, candidate); return candidate; }
        }
      }
      return;
    };
    if (type === 'config') {
      tables.settings = tables.settings!.filter((row) => !/^migrated|^sources_seeded|^prompt_categories/.test(row.key) && (includeSecrets || !row.key.startsWith('account.')));
      if (!includeSecrets) tables.providers = tables.providers!.map(({ api_key: _key, ...rest }) => rest);
      if (!includeSecrets) tables.llm_connections = tables.llm_connections!.map(({ api_key: _key, ...rest }) => rest);
      tables.prompt_sources = tables.prompt_sources!.map((row) => ({ ...row, state: JSON.stringify({ status: 'idle' }) }));
    }
    if (type === 'images' || type === 'canvases') {
      tables.images = tables.images!.filter((row) => !row.deleted_at);
      if (type === 'images') {
        const { from, to } = this.timeRange(filter);
        if (from !== undefined || to !== undefined) {
          const total = tables.images.length;
          tables.images = tables.images.filter((row) => {
            const time = Date.parse(row.created_at);
            return Number.isFinite(time) && (from === undefined || time >= from) && (to === undefined || time <= to);
          });
          if (!tables.images.length) fail(total ? '所选时间范围内没有图片' : '图库中没有可导出的图片');
        }
      }
      if (type === 'images') tables.images = tables.images.filter((row) => {
        if (!resolve(`files/out/${filename(row.file)}`)) { warnings.add(`图片 ${row.file} 的原图缺失，已跳过该图片。`); return false; }
        row.refs = JSON.stringify(parsed(row.refs, '参考图').filter((ref: Row) => {
          const refs = new Set<string>();
          if (ref.file && ['ref', 'image'].includes(ref.kind)) refs.add(`files/${ref.kind === 'ref' ? 'refs' : 'out'}/${filename(ref.file)}`);
          const urlPath = localPath(ref.url); if (urlPath) refs.add(urlPath);
          for (const assetPath of refs) if (!resolve(assetPath, true)) { warnings.add(`图片 ${row.file} 的参考附件 ${assetParts(assetPath)[1]} 缺失，导出包已移除此引用，本地记录保持不变。`); return false; }
          return true;
        }));
        return true;
      });
      if (type === 'canvases') {
        const ids = new Set<number>();
        for (const row of tables.canvases!) {
          const data = parsed(row.data, '画布');
          for (const node of data.nodes ?? []) if (typeof node.imageId === 'number') ids.add(node.imageId);
        }
        tables.images = tables.images!.filter((row) => ids.has(row.id));
      }
      const tags = new Map<number, string[]>();
      for (const row of this.rows('image_tags')) tags.set(row.image_id, [...(tags.get(row.image_id) ?? []), row.tag]);
      for (const row of tables.images!) row.tags = tags.get(row.id) ?? [];
      const projects = new Set(tables.images!.map((row) => row.project_id));
      tables.projects = tables.projects!.filter((row) => projects.has(row.id));
    }
    const primary = type === 'config' ? '' : type;
    const referenceAssets = new Map<string, Row>((tables.reference_assets || []).map(row => [row.id, row]));
    const referencesFor = (rows: Row[]) => {
      const ids = new Set<string>(); const files = new Set<string>();
      for (const row of rows) {
        for (const ref of parsed(row.refs || '[]', '参考图')) { if (ref.assetId) ids.add(ref.assetId); if (ref.kind === 'ref' && ref.file) files.add(ref.file); }
        for (const node of row.data ? parsed(row.data, '画布').nodes || [] : []) { if (node.referenceAssetId) ids.add(node.referenceAssetId); if (node.refKind === 'ref' && node.file) files.add(node.file); }
      }
      return [...referenceAssets.values()].filter(row => ids.has(row.id) || files.has(row.file));
    };
    const usedReferences = new Set(referencesFor(tables.images || []).map(row => row.id));
    const primaryRows: (Row | null)[] = primary ? [...tables[primary]!, ...(type === 'images' ? [...referenceAssets.values()].filter(row => !usedReferences.has(row.id)).map(row => ({ __referenceAsset: row })) : [])] : [null];
    const images = new Map((tables.images ?? []).map((row) => [row.id, row]));
    const projects = new Map((tables.projects ?? []).map((row) => [row.id, row]));
    const versions = new Map<string, Row[]>();
    for (const row of tables.prompt_versions ?? []) versions.set(row.prompt_id, [...(versions.get(row.prompt_id) ?? []), row]);
    const localizations = new Map<string, Row[]>();
    for (const row of tables.prompt_localizations ?? []) localizations.set(row.prompt_id, [...(localizations.get(row.prompt_id) ?? []), row]);
    const sizes = new Map<string, number>();
    const fileSize = (assetPath: string) => {
      if (!sizes.has(assetPath)) {
        const full = resolve(assetPath);
        if (!full) fail(`无法导出：本地附件缺失（${assetParts(assetPath)[1]}）`);
        let stat: fs.Stats;
        try { stat = fs.statSync(full); } catch { return fail(`无法导出：本地附件缺失（${path.basename(full)}）`); }
        if (!stat.isFile()) fail(`无法导出：本地附件缺失（${path.basename(full)}）`);
        sizes.set(assetPath, stat.size + 256 + Buffer.byteLength(assetPath) * 4);
      }
      return sizes.get(assetPath)!;
    };
    const empty = (): ExportPart => ({ tables: Object.fromEntries(TABLES[type].map((table) => [table, []])), paths: new Set(), records: 0, bytes: 512, sources, warnings: [] });
    const budget = this.options.partBudget ?? 190 * 1024 * 1024;
    if (!Number.isSafeInteger(budget) || budget < 1024 || budget > 190 * 1024 * 1024) fail('导出分包预算不合法');
    const parts: ExportPart[] = []; let current = empty(); let currentKeys = new Map<string, Set<any>>(); let metadataBytes = 0;
    for (const primaryRow of primaryRows) {
      const atom = empty();
      if (type === 'config') atom.tables = tables;
      else if (type === 'prompts') { atom.tables.prompts = [primaryRow!]; atom.tables.prompt_versions = versions.get(primaryRow!.id) ?? []; atom.tables.prompt_localizations = localizations.get(primaryRow!.id) ?? []; }
      else if (primaryRow!.__referenceAsset) { atom.tables.reference_assets = [primaryRow!.__referenceAsset]; }
      else {
        atom.tables[primary] = [primaryRow!];
        if (type === 'canvases') {
          const ids = new Set<number>((parsed(primaryRow!.data, '画布').nodes ?? []).map((node: Row) => node.imageId).filter((id: unknown) => typeof id === 'number'));
          atom.tables.images = [...ids].map((id) => { const row = images.get(id); if (!row) fail('画布引用的图库图片不存在或已在回收站'); return row; });
        }
        const projectIds = new Set(atom.tables.images!.map((row) => row.project_id).filter(Boolean));
        atom.tables.projects = [...projectIds].map((id) => { const row = projects.get(id); if (!row) fail('图片引用的项目不存在'); return row; });
        atom.tables.reference_assets = referencesFor([...(atom.tables.images || []), ...(atom.tables.canvases || [])]);
      }
      for (const [table, rows] of Object.entries(atom.tables)) for (const row of rows) {
        if (table === 'images') atom.paths.add(`files/out/${filename(row.file)}`);
        if (table === 'reference_assets' && !row.missing) {
          const assetPath = `files/refs/${filename(row.file)}`;
          if (resolve(assetPath)) atom.paths.add(assetPath); else { row.missing = 1; warnings.add(`参考图 ${row.name || row.file} 文件缺失，仅导出资产信息。`); }
        }
        for (const key of JSON_COLUMNS) if (typeof row[key] === 'string') mediaValue(table, key, row, (value) => { const assetPath = localPath(value); if (assetPath) atom.paths.add(assetPath); return value; });
        if (table === 'images') for (const ref of parsed(row.refs, '参考图')) if (ref.file && ['ref', 'image'].includes(ref.kind)) atom.paths.add(`files/${ref.kind === 'ref' ? 'refs' : 'out'}/${filename(ref.file)}`);
        if (table === 'canvases') for (const node of parsed(row.data, '画布').nodes ?? []) if (node.file && ['ref', 'image'].includes(node.refKind)) atom.paths.add(`files/${node.refKind === 'ref' ? 'refs' : 'out'}/${filename(node.file)}`);
      }
      const additions = () => {
        let bytes = 0; let metadata = 0;
        for (const [table, rows] of Object.entries(atom.tables)) for (const row of rows) if (!currentKeys.get(table)?.has(rowKey(table, row))) {
          const size = Buffer.byteLength(JSON.stringify(row)) + 8; bytes += size; metadata += size;
        }
        for (const assetPath of atom.paths) if (!current.paths.has(assetPath)) bytes += fileSize(assetPath);
        return { bytes, metadata };
      };
      let extra = additions();
      if (current.records && (current.bytes + extra.bytes > budget || metadataBytes + extra.metadata > 30 * 1024 * 1024)) {
        parts.push(current); current = empty(); currentKeys = new Map(); metadataBytes = 0; extra = additions();
      }
      if (current.bytes + extra.bytes > budget || extra.metadata > 30 * 1024 * 1024) fail(`单条${primary ? LABELS[primary] : '配置'}及附件超过分包限制，请减少该记录的附件后重试`);
      current.bytes += extra.bytes; metadataBytes += extra.metadata; current.records += type === 'config' ? Object.values(tables).reduce((n, rows) => n + rows.length, 0) : 1;
      for (const [table, rows] of Object.entries(atom.tables)) {
        const keys = currentKeys.get(table) ?? new Set(); currentKeys.set(table, keys);
        for (const row of rows) if (!keys.has(rowKey(table, row))) { current.tables[table]!.push(row); keys.add(rowKey(table, row)); }
      }
      for (const assetPath of atom.paths) current.paths.add(assetPath);
    }
    if (current.records || !parts.length) parts.push(current);
    for (const part of parts) part.warnings = [...warnings];
    return parts;
  }

  exportPlan(type: TransferType, includeSecrets = false, filter?: ExportRange) {
    const parts = this.exportParts(type, includeSecrets, filter);
    return { type, parts: parts.map((part, index) => ({ part: index + 1, records: part.records, bytes: part.bytes })), totalParts: parts.length, warnings: parts[0]?.warnings ?? [] };
  }

  private prepareExport(type: TransferType, includeSecrets: boolean, part?: number, filter?: ExportRange) {
    const parts = this.exportParts(type, includeSecrets, filter);
    if (part === undefined && parts.length > 1) fail(`内容较多，已拆分为 ${parts.length} 个数据包，请选择分包下载`);
    if (part !== undefined && (!Number.isSafeInteger(part) || part < 1 || part > parts.length)) fail('导出分包编号不合法');
    const selected = parts[(part ?? 1) - 1]!;
    const entries: { assetPath: string; full: string; size: number }[] = [];
    let bytes = 0;
    for (const assetPath of selected.paths) {
      const full = selected.sources.get(assetPath) ?? this.full(assetPath);
      let stat: fs.Stats;
      try { stat = fs.statSync(full); } catch { fail(`无法导出：本地附件缺失（${path.basename(full)}）`); }
      if (!stat!.isFile()) fail('附件在导出期间发生变化，请重新生成导出计划');
      bytes += stat!.size;
      if (bytes > MAX_ZIP) fail('附件在导出期间发生变化，请重新生成导出计划');
      entries.push({ assetPath, full, size: stat!.size });
    }
    if (bytes > MAX_UNPACKED) fail('导出内容超过 512 MB，请减少数据后重试');
    const estimate = Buffer.byteLength(JSON.stringify({
      format: 'lumina-studio', version: 1, type, tables: selected.tables,
      assets: entries.map((entry) => ({ path: entry.assetPath, sha256: '0'.repeat(64) })), warnings: selected.warnings,
    }));
    if (estimate > 32 * 1024 * 1024) fail('数据清单超过 32 MB，请减少数据后重试');
    return { selected, entries };
  }

  private manifest(type: TransferType, tables: Record<string, Row[]>, warnings: string[], assets: Asset[]): Buffer {
    const manifest: Manifest = { format: 'lumina-studio', version: 1, type, tables, assets, warnings };
    const data = Buffer.from(JSON.stringify(manifest));
    if (data.length > 32 * 1024 * 1024) fail('数据清单超过 32 MB，请减少数据后重试');
    return data;
  }

  /** 流式导出：逐块读取附件并直接写入 HTTP 响应，避免整包和全部原图同时驻留内存。 */
  async streamExport(type: TransferType, includeSecrets: boolean, part: number | undefined, filter: ExportRange | undefined, res: Response, filename: string) {
    const { selected, entries } = this.prepareExport(type, includeSecrets, part, filter);
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const zip = new ZipStream(res);
    const assets: Asset[] = [];
    try {
      for (const entry of entries) {
        const hasher = createHash('sha256');
        const size = await zip.addFile(entry.assetPath, entry.full, (chunk) => hasher.update(chunk));
        if (size !== entry.size) throw new TransferError('附件在导出期间发生变化，请重新生成导出计划');
        assets.push({ path: entry.assetPath, sha256: hasher.digest('hex') });
      }
      await zip.addData('manifest.json', this.manifest(type, selected.tables, selected.warnings, assets));
      await zip.end();
    } catch (error) {
      if (!res.destroyed) res.destroy();
      throw error;
    }
  }

  /** 同步内存打包，保留给小数据与测试；HTTP 下载路径使用 streamExport。 */
  export(type: TransferType, includeSecrets = false, part?: number, filter?: ExportRange): Uint8Array {
    const { selected, entries } = this.prepareExport(type, includeSecrets, part, filter);
    const files: Record<string, Uint8Array> = Object.create(null);
    const assets: Asset[] = [];
    let bytes = 0;
    for (const entry of entries) {
      let data: Buffer;
      try { data = fs.readFileSync(entry.full); } catch { fail('附件在导出期间发生变化，请重新生成导出计划'); }
      bytes += data!.length;
      if (bytes > MAX_ZIP) fail('附件在导出期间发生变化，请重新生成导出计划');
      files[entry.assetPath] = data!;
      assets.push({ path: entry.assetPath, sha256: hash(data!) });
    }
    files['manifest.json'] = this.manifest(type, selected.tables, selected.warnings, assets);
    if (Object.values(files).reduce((total, file) => total + file.length, 0) > MAX_UNPACKED) fail('导出内容超过 512 MB，请减少数据后重试');
    const zip = zipSync(files, { level: 0 });
    if (zip.length > MAX_ZIP) fail('导出包超过 200 MB，请减少数据后重试');
    return zip;
  }

  private type(type: string): asserts type is TransferType { if (!Object.hasOwn(TABLES, type)) fail('不支持的数据类型'); }
  private decode(type: TransferType, zip: Uint8Array): { manifest: Manifest; files: Record<string, Uint8Array> } {
    this.type(type);
    if (!(zip instanceof Uint8Array) || !zip.length || zip.length > MAX_ZIP) fail('请选择不超过 200 MB 的 ZIP 数据包');
    let total = 0; const names = new Set<string>(); let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(zip, { filter: (file) => {
        if (names.has(file.name)) fail('数据包包含重复附件路径'); names.add(file.name);
        if (names.size > 100000) fail('数据包文件数量过多');
        if (file.name !== 'manifest.json') assetParts(file.name);
        total += file.originalSize;
        if (total > MAX_UNPACKED || file.originalSize > MAX_ZIP) fail('数据包解压大小超过限制');
        return true;
      } });
    } catch (error) { if (error instanceof TransferError) throw error; return fail('无法读取 ZIP 数据包，文件可能已损坏'); }
    if (!files['manifest.json'] || files['manifest.json'].length > 32 * 1024 * 1024) fail('缺少或过大的 manifest.json');
    const manifest = parsed(Buffer.from(files['manifest.json']).toString('utf8'), '数据包');
    if (!manifest || manifest.format !== 'lumina-studio' || manifest.version !== 1 || manifest.type !== type) fail('数据包类型或版本不匹配，请在对应类型中导入');
    if (!manifest.tables || typeof manifest.tables !== 'object' || Array.isArray(manifest.tables) || !Array.isArray(manifest.assets)) fail('数据包结构不合法');
    if (Object.keys(manifest.tables).some((table) => !TABLES[type].includes(table))) fail('数据包包含不属于此类型的数据表');
    for (const table of TABLES[type]) {
      const rows = manifest.tables[table] ?? (OPTIONAL_TABLES.has(table) ? [] : undefined);
      if (OPTIONAL_TABLES.has(table) && !manifest.tables[table]) manifest.tables[table] = rows;
      if (!Array.isArray(rows) || rows.length > 100000) fail(`${LABELS[table]} 数据列表不合法`);
      const schema = this.options.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      if (!schema.length) fail('本地数据库版本不支持此数据包');
      const columns = new Map(schema.map((col) => [col.name, col]));
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) fail(`${LABELS[table]} 数据记录不合法`);
        for (const [key, value] of Object.entries(row)) {
          if (table === 'images' && key === 'tags') { if (!Array.isArray(value) || value.some((tag) => typeof tag !== 'string')) fail('图片标签不合法'); continue; }
          const col = columns.get(key); if (!col) fail(`${LABELS[table]} 包含未知字段：${key}`);
          if (value !== null && !['string', 'number'].includes(typeof value)) fail(`${LABELS[table]} 字段类型不合法：${key}`);
          if (value === null && (col.notnull || col.pk)) fail(`${LABELS[table]} 必填字段不能为空：${key}`);
          if (typeof value === 'number' && (!Number.isFinite(value) || !Number.isSafeInteger(value))) fail(`${LABELS[table]} 数值不合法：${key}`);
          if (value !== null && (col.type === 'INTEGER' ? typeof value !== 'number' : typeof value !== 'string')) fail(`${LABELS[table]} 字段类型不合法：${key}`);
          if (JSON_COLUMNS.has(key) && typeof value === 'string') parsed(value, LABELS[table]!);
        }
        for (const col of schema) if ((col.pk || (col.notnull && col.dflt_value === null)) && row[col.name] === undefined) fail(`${LABELS[table]} 缺少必填字段：${col.name}`);
        if (table !== 'images' && keyColumns(table).some(key => !String(row[key]).trim())) fail(`${LABELS[table]} 记录标识不能为空`);
        if (table === 'providers' && (!row.name.trim() || !/^https?:\/\//i.test(row.base_url) || row.concurrency < 1)) fail('供应商名称、地址或并发数不合法');
        if (table === 'reference_assets') {
          filename(row.file); if (!/^[a-f0-9]{64}$/.test(row.hash) || !['0', '1'].includes(String(row.missing)) || !['0', '1'].includes(String(row.favorite)) || !Array.isArray(parsed(row.tags, '参考图标签'))) fail('参考图资产字段不合法');
          if (!row.missing && hash(files[`files/refs/${row.file}`] || new Uint8Array()) !== row.hash) fail('参考图内容哈希不匹配');
        }
        for (const column of ['options', 'caps', 'params', 'config']) if (typeof row[column] === 'string') {
          const value = parsed(row[column], LABELS[table]!);
          if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${LABELS[table]} 的 ${column} 必须为 JSON 对象`);
        }
        if (table === 'settings' && ['theme', 'queue', 'proxy'].includes(row.key)) {
          const value = parsed(row.value, '系统设置'); if (!value || typeof value !== 'object' || Array.isArray(value)) fail('系统设置必须为 JSON 对象');
        }
        if (table === 'llm_connections') {
          let validUrl = false; try { const url = new URL(row.base_url); validUrl = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash; } catch { /* reject below */ }
          if (!String(row.name).trim() || !['openai-compatible','glm','deepseek','ollama'].includes(row.protocol) || !validUrl || (row.timeout ?? 120) < 10 || (row.timeout ?? 120) > 1800 || (row.concurrency ?? 2) < 1 || (row.concurrency ?? 2) > 16) fail('LLM 服务名称、地址、协议或并发参数不合法');
          if (['api_prefix','chat_path','models_path'].some(key => /[?#\\]|\.\.|^\/\/|^[a-z][a-z0-9+.-]*:/i.test(row[key] ?? ''))) fail('LLM 接口路径不合法');
          if (/[\r\n]/.test(row.api_key ?? '') || ![0,1].includes(row.enabled ?? 1) || ![0,1].includes(row.use_proxy ?? 0) || ![0,1].includes(row.allow_no_key ?? 0) || !['unknown','local','cloud'].includes(row.location ?? 'unknown')) fail('LLM 服务配置不合法');
        }
        if (table === 'llm_models' && (!['unknown','supported','unsupported'].includes(row.text_capability ?? 'unknown') || !['unknown','supported','unsupported'].includes(row.vision_capability ?? 'unknown'))) fail('LLM 模型能力不合法');
        if (table === 'llm_preferences') {
          const value = parsed(row.value, 'LLM 默认模型');
          if (row.key !== 'defaults' || !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['text','vision','translate','optimize','generate','concurrency'].includes(key)) || !Number.isSafeInteger(value.concurrency) || value.concurrency < 1 || value.concurrency > 16) fail('LLM 默认模型配置不合法');
          for (const purpose of ['text','vision','translate','optimize','generate']) if (value[purpose] !== null && value[purpose] !== undefined && (!value[purpose] || typeof value[purpose] !== 'object' || Array.isArray(value[purpose]) || typeof value[purpose].connectionId !== 'string' || !value[purpose].connectionId || typeof value[purpose].modelId !== 'string' || !value[purpose].modelId || Object.keys(value[purpose]).some(key => !['connectionId','modelId'].includes(key)))) fail('LLM 默认模型绑定不合法');
        }
        if (table === 'prompt_localizations' && (!String(row.content).trim() || !/^[a-z]{2}(?:-[A-Za-z0-9]{2,8})*$/.test(row.language) || !/^[a-f0-9]{64}$/.test(row.original_hash))) fail('提示词译文内容、语言或原文哈希不合法');
        if (table === 'images') {
          filename(row.file);
          if (row.deleted_at) fail('图片包不支持导入回收站记录');
          if (!Array.isArray(row.tags) || !Array.isArray(parsed(row.refs, '图片参考图'))) fail('图片标签或参考图格式不合法');
        }
        if (table === 'prompts' && (!String(row.content).trim() || !Array.isArray(parsed(row.images, '提示词图片')) || parsed(row.images, '提示词图片').some((value: unknown) => typeof value !== 'string'))) fail('提示词内容或示例图片格式不合法');
        if (table === 'canvases') {
          const data = parsed(row.data, '画布');
          if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.nodes) || data.nodes.some((node: any) => !node || typeof node !== 'object' || Array.isArray(node) || (node.imageId !== undefined && node.imageId !== null && (!Number.isSafeInteger(node.imageId) || node.imageId < 1)))) fail('画布数据格式不合法');
        }
      }
    }
    const assets = new Set<string>();
    for (const asset of manifest.assets) {
      if (!asset || typeof asset.path !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) fail('附件校验信息不合法');
      assetParts(asset.path);
      if (assets.has(asset.path)) fail('附件清单包含重复路径'); assets.add(asset.path);
      const data = files[asset.path]; if (!data || hash(data) !== asset.sha256) fail(`附件缺失或校验失败：${asset.path}`);
      if (asset.path.startsWith('files/prompt-images/') && path.basename(asset.path).split('.')[0] !== asset.sha256) fail('提示词图片内容与文件名不匹配');
      const b = Buffer.from(data);
      const valid = (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) || (b.length >= 12 && b.toString('ascii', 0, 3) === 'GIF') || (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') || (b.length >= 4 && b[0] === 255 && b[1] === 216 && b[2] === 255);
      if (!valid) fail(`附件不是支持的图片：${asset.path}`);
    }
    if (Object.keys(files).some((name) => name !== 'manifest.json' && !assets.has(name))) fail('数据包包含未声明附件');
    const required = (assetPath: string) => { assetParts(assetPath); if (!assets.has(assetPath)) fail(`数据包缺少引用附件：${assetPath}`); };
    for (const [table, rows] of Object.entries(manifest.tables) as [string, Row[]][]) for (const row of rows) {
      if (table === 'images') required(`files/out/${row.file}`);
      if (table === 'reference_assets' && !row.missing) required(`files/refs/${row.file}`);
      for (const key of JSON_COLUMNS) if (typeof row[key] === 'string') mediaValue(table, key, row, (value) => { const assetPath = localPath(value); if (assetPath) required(assetPath); return value; });
      if (table === 'canvases') for (const node of parsed(row.data, '画布').nodes) if (node.file && ['ref', 'image'].includes(node.refKind)) required(`files/${node.refKind === 'ref' ? 'refs' : 'out'}/${filename(node.file)}`);
      if (table === 'images') for (const ref of parsed(row.refs, '参考图')) {
        if (!ref || typeof ref !== 'object') fail('图片参考图格式不合法');
        if (ref.file && ['ref', 'image'].includes(ref.kind)) required(`files/${ref.kind === 'ref' ? 'refs' : 'out'}/${filename(ref.file)}`);
      }
    }
    return { manifest, files };
  }

  private plan(manifest: Manifest, files: Record<string, Uint8Array>, strategy: 'skip' | 'overwrite') {
    const operations: Operation[] = []; const maps = new Map<string, Map<any, any>>();
    const remaps = new Map<string, string>();
    for (const asset of manifest.assets) {
      const [kind, name] = assetParts(asset.path); let target = asset.path;
      const full = this.full(target);
      if (fs.existsSync(full) && (!fs.statSync(full).isFile() || hash(fs.readFileSync(full)) !== asset.sha256)) {
        if (!fs.statSync(full).isFile()) fail(`附件路径已被目录占用：${name}`);
        target = `files/${kind}/${asset.sha256}${path.extname(name).toLowerCase()}`;
      }
      remaps.set(asset.path, target);
    }
    const rewrite = (table: string, row: Row) => {
      if (table === 'canvases') {
        const data = parsed(row.data, '画布');
        for (const node of data.nodes) if (node.file && !node.imageId) {
          const source = localPath(node.url) ?? (['ref', 'image'].includes(node.refKind) ? `files/${node.refKind === 'ref' ? 'refs' : 'out'}/${filename(node.file)}` : undefined);
          const target = source && remaps.get(source);
          if (target) node.file = assetParts(target)[1];
        }
        row.data = JSON.stringify(data);
      }
      for (const key of JSON_COLUMNS) if (typeof row[key] === 'string') row[key] = JSON.stringify(mediaValue(table, key, row, (value) => {
        const old = localPath(value); const target = old && remaps.get(old); if (!target || old === target) return value;
        const [kind, name] = assetParts(target); return `/files/${kind}/${encodeURIComponent(name)}`;
      }));
      return row;
    };
    let nextImage = Number((this.options.db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM images').get() as Row).n) + 1;
    const hashes = new Map<string, Row[]>();
    const localImages = TABLES[manifest.type].includes('images') ? this.rows('images') : [];
    for (const row of localImages) if (!row.deleted_at) {
      const full = this.full(`files/out/${filename(row.file)}`);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) { const digest = hash(fs.readFileSync(full)); hashes.set(digest, [...(hashes.get(digest) ?? []), row]); }
    }
    const states = new Map(TABLES[manifest.type].map((table) => [table, table === 'images' ? localImages : this.rows(table)]));
    for (const table of TABLES[manifest.type]) {
      const state = states.get(table)!; const mapping = new Map<any, any>(); maps.set(table, mapping);
      for (const original of manifest.tables[table]!) {
        const row = structuredClone(original);
        if (table === 'model_endpoints') {
          row.model_id = maps.get('models')?.get(row.model_id) ?? row.model_id;
          row.provider_id = maps.get('providers')?.get(row.provider_id) ?? row.provider_id;
          if (!states.get('models')!.some((entry) => entry.id === row.model_id) || !states.get('providers')!.some((entry) => entry.id === row.provider_id)) fail('模型路由引用了不存在的模型或供应商');
        }
        if (table === 'presets') row.model_id = maps.get('models')?.get(row.model_id) ?? row.model_id;
        if (table === 'settings' && row.key.startsWith('account.')) row.key = `account.${maps.get('providers')?.get(row.key.slice(8)) ?? row.key.slice(8)}`;
        if (table === 'images' && row.project_id) {
          row.project_id = maps.get('projects')?.get(row.project_id) ?? row.project_id;
          if (!states.get('projects')!.some((entry) => entry.id === row.project_id)) fail('图片引用了不存在的项目');
        }
        if (table === 'prompt_versions') { row.prompt_id = maps.get('prompts')?.get(row.prompt_id) ?? row.prompt_id; if (!states.get('prompts')!.some((entry) => entry.id === row.prompt_id)) fail('提示词版本引用了不存在的提示词'); }
        if (table === 'prompt_localizations') { row.prompt_id = maps.get('prompts')?.get(row.prompt_id) ?? row.prompt_id; if (!states.get('prompts')!.some(entry => entry.id === row.prompt_id)) fail('提示词译文引用了不存在的提示词'); }
        if (table === 'llm_models') { row.connection_id = maps.get('llm_connections')?.get(row.connection_id) ?? row.connection_id; if (!states.get('llm_connections')!.some(entry => entry.id === row.connection_id)) fail('LLM 模型引用了不存在的服务'); }
        if (table === 'llm_preferences') {
          const value = parsed(row.value, 'LLM 默认模型');
          for (const purpose of ['text','vision','translate','optimize','generate']) if (value[purpose]) { const binding = value[purpose]; binding.connectionId = maps.get('llm_connections')?.get(binding.connectionId) ?? binding.connectionId; if (!states.get('llm_connections')!.some(entry => entry.id === binding.connectionId) || !states.get('llm_models')!.some(entry => entry.connection_id === binding.connectionId && entry.model_id === binding.modelId)) fail('LLM 默认模型引用了不存在的服务或模型'); }
          row.value = JSON.stringify(value);
        }
        const identityMatches = state.filter((entry) => table === 'images' ? entry.file.toLowerCase() === row.file.toLowerCase() : rowKey(table, entry) === rowKey(table, row));
        let matches = [...identityMatches];
        if (table === 'providers') matches.push(...state.filter((entry) => entry.name === row.name && entry.base_url.replace(/\/+$/, '') === row.base_url.replace(/\/+$/, '') && entry.api_path === row.api_path));
        if (table === 'prompt_sources') matches.push(...state.filter((entry) => entry.adapter === row.adapter && entry.url === row.url && entry.config === row.config));
        if (['projects', 'presets', 'canvases'].includes(table)) matches.push(...state.filter((entry) => entry.name === row.name));
        if (table === 'model_endpoints') matches.push(...state.filter((entry) => entry.model_id === row.model_id && entry.provider_id === row.provider_id && entry.upstream_model === row.upstream_model));
        if (table === 'prompts') matches.push(...state.filter((entry) => (row.source_id && entry.source_id === row.source_id && entry.external_id === row.external_id) || (entry.content.trim() === row.content.trim() && entry.negative.trim() === row.negative.trim())));
        if (table === 'reference_assets') matches.push(...state.filter((entry) => entry.hash === row.hash));
        if (table === 'llm_connections') matches.push(...state.filter(entry => entry.name === row.name && entry.protocol === row.protocol && entry.base_url.replace(/\/+$/, '') === row.base_url.replace(/\/+$/, '') && entry.api_prefix === row.api_prefix));
        let digest = '';
        if (table === 'images') { digest = hash(files[`files/out/${row.file}`]!); matches.push(...(hashes.get(digest) ?? [])); }
        matches = identityMatches.length ? identityMatches : [...new Set(matches)];
        if (matches.length > 1 && strategy === 'overwrite') fail(`${LABELS[table]} 存在多个重复匹配，请先整理冲突数据或选择跳过`);
        const existing = matches[0]; const skipped = Boolean(existing && strategy === 'skip');
        if (table === 'llm_connections' && row.allow_no_key === undefined) row.allow_no_key = existing?.allow_no_key ?? (isLocalLlmAddress(row.base_url) ? 1 : 0);
        const identity = keyColumns(table); const sourceId = identity.length === 1 ? original[identity[0]!] : rowKey(table, original);
        if (table === 'images') {
          row.id = existing?.id ?? nextImage++;
          const originalPath = `files/out/${row.file}`;
          const existingFile = existing && this.full(`files/out/${existing.file}`);
          const different = existingFile && fs.existsSync(existingFile) && hash(fs.readFileSync(existingFile)) !== digest;
          row.file = existing && !different ? existing.file : assetParts(remaps.get(originalPath)!)[1];
          if (!skipped) remaps.set(originalPath, `files/out/${row.file}`);
          row.deleted_at = null; row.trash_path = null; row.task_id = null; row.bytes = files[originalPath]!.length;
        } else if (identity.length === 1 && identity[0] === 'id') row.id = existing?.id ?? row.id;
        if (table === 'reference_assets' && !row.missing) row.file = assetParts(remaps.get(`files/refs/${original.file}`)!)[1];
        if (table === 'prompt_sources') {
          if (existing && parsed(existing.state, '提示词来源状态').status === 'syncing') fail('提示词来源正在拉取，请结束拉取后再导入配置');
          row.state = existing?.state ?? JSON.stringify({ status: 'idle' });
        }
        mapping.set(sourceId, identity.length === 1 ? row[identity[0]!] : rowKey(table, row));
        if (table === 'canvases') {
          const data = parsed(row.data, '画布');
          for (const node of data.nodes) if (typeof node.imageId === 'number') { const mapped = maps.get('images')?.get(node.imageId); if (mapped === undefined) fail('画布引用的图库图片未包含在数据包中'); node.imageId = mapped; }
          row.data = JSON.stringify(data);
        }
        const parentSkipped = table === 'prompt_versions' && operations.some((op) => op.table === 'prompts' && op.row.id === row.prompt_id && op.skipped);
        const op = { table, row, existing, skipped: skipped || parentSkipped }; operations.push(op);
        if (!op.skipped) {
          if (existing) Object.assign(existing, row); else state.push(row);
          if (table === 'images') {
            if (existing) for (const [key, entries] of hashes) hashes.set(key, entries.filter((entry) => entry !== existing));
            hashes.set(digest, [...(hashes.get(digest) ?? []), existing ?? row]);
          }
        }
      }
    }
    for (const op of operations) {
      if (op.table === 'images') op.row.refs = JSON.stringify(parsed(op.row.refs, '参考图').map((ref: Row) => {
        if (ref.assetId) ref.assetId = maps.get('reference_assets')?.get(ref.assetId) ?? ref.assetId;
        if (ref.file && ['ref', 'image'].includes(ref.kind)) { const target = remaps.get(`files/${ref.kind === 'ref' ? 'refs' : 'out'}/${ref.file}`); if (target) ref.file = assetParts(target)[1]; }
        return ref;
      }));
      rewrite(op.table, op.row);
      if (op.table === 'canvases') {
        const data = parsed(op.row.data, '画布');
        for (const node of data.nodes) if (node.referenceAssetId) node.referenceAssetId = maps.get('reference_assets')?.get(node.referenceAssetId) ?? node.referenceAssetId;
        for (const node of data.nodes) if (node.imageId) {
          const image = operations.find((item) => item.table === 'images' && item.row.id === node.imageId);
          const file = image?.skipped ? image.existing?.file : image?.row.file;
          if (file) { node.file = file; node.url = `/files/out/${encodeURIComponent(file)}`; node.thumb = `/files/thumb/${encodeURIComponent(file)}`; }
        }
        op.row.data = JSON.stringify(data);
      }
    }
    return { operations, remaps };
  }

  preview(type: TransferType, zip: Uint8Array) {
    const { manifest, files } = this.decode(type, zip); const { operations } = this.plan(manifest, files, 'skip');
    const details = TABLES[type].map((table) => {
      const ops = operations.filter((op) => op.table === table); const duplicates = ops.filter((op) => op.skipped).length;
      return { label: LABELS[table], total: ops.length, newItems: ops.length - duplicates, duplicates };
    });
    const duplicates = operations.filter((op) => op.skipped).length;
    return { type, total: operations.length, newItems: operations.length - duplicates, duplicates, details };
  }

  import(type: TransferType, zip: Uint8Array, strategy: 'skip' | 'overwrite') {
    if (!['skip', 'overwrite'].includes(strategy)) fail('请选择重复数据处理方式：跳过或覆盖');
    const { manifest, files } = this.decode(type, zip);
    const { operations, remaps } = this.plan(manifest, files, strategy);
    const needed = new Set<string>(); const add = (target: string) => needed.add(target);
    for (const op of operations) if (!op.skipped) {
      if (op.table === 'images') add(`files/out/${op.row.file}`);
      if (op.table === 'reference_assets' && !op.row.missing) add(`files/refs/${op.row.file}`);
      for (const key of JSON_COLUMNS) if (typeof op.row[key] === 'string') mediaValue(op.table, key, op.row, (value) => { const target = localPath(value); if (target) add(target); return value; });
      if (op.table === 'images') for (const ref of parsed(op.row.refs, '参考图')) if (ref.file && ['ref', 'image'].includes(ref.kind)) add(`files/${ref.kind === 'ref' ? 'refs' : 'out'}/${ref.file}`);
      if (op.table === 'canvases') for (const node of parsed(op.row.data, '画布').nodes) if (node.file && ['ref', 'image'].includes(node.refKind)) add(`files/${node.refKind === 'ref' ? 'refs' : 'out'}/${node.file}`);
    }
    const backups: { full: string; data: Buffer | null }[] = []; const db = this.options.db;
    let committed = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const op of operations) if (!op.skipped) {
        const { tags, ...imageRow } = op.row; const row = op.table === 'images' ? imageRow : op.row; const identity = keyColumns(op.table);
        const keys = Object.keys(row);
        if (op.existing) {
          const fields = keys.filter((column) => !identity.includes(column));
          if (fields.length) db.prepare(`UPDATE ${op.table} SET ${fields.map((column) => `${column}=?`).join(',')} WHERE ${identity.map(key => `${key}=?`).join(' AND ')}`).run(...fields.map((column) => row[column] as SQLInputValue), ...identity.map(key => row[key] as SQLInputValue));
        } else db.prepare(`INSERT INTO ${op.table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((column) => row[column] as SQLInputValue));
        if (op.table === 'images') {
          db.prepare('DELETE FROM image_tags WHERE image_id=?').run(row.id);
          for (const tag of new Set<string>(tags)) db.prepare('INSERT INTO image_tags(image_id,tag) VALUES (?,?)').run(row.id, tag);
        }
      }
      const changedImages = operations.filter((op) => op.table === 'images' && !op.skipped);
      if (changedImages.length) for (const canvas of this.rows('canvases')) {
        const data = parsed(canvas.data, '画布'); let changed = false;
        for (const node of data.nodes ?? []) {
          const image = changedImages.find((op) => op.row.id === node.imageId);
          if (image) { node.file = image.row.file; node.url = `/files/out/${encodeURIComponent(image.row.file)}`; node.thumb = `/files/thumb/${encodeURIComponent(image.row.file)}`; changed = true; }
        }
        if (changed) db.prepare('UPDATE canvases SET data=? WHERE id=?').run(JSON.stringify(data), canvas.id);
      }
      const written = new Set<string>();
      for (const asset of manifest.assets) {
        const target = remaps.get(asset.path)!; if (!needed.has(target) || written.has(target)) continue; written.add(target);
        const full = this.full(target); const data = Buffer.from(files[asset.path]!);
        if (fs.existsSync(full) && hash(fs.readFileSync(full)) === hash(data)) continue;
        backups.push({ full, data: fs.existsSync(full) ? fs.readFileSync(full) : null });
        fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, data);
      }
      db.exec('COMMIT'); committed = true;
    } catch (error) {
      if (!committed) db.exec('ROLLBACK');
      for (const backup of backups.reverse()) { if (backup.data) fs.writeFileSync(backup.full, backup.data); else fs.rmSync(backup.full, { force: true }); }
      if (error instanceof TransferError) throw error;
      return fail(`导入失败，已回滚数据：${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.options.thumbDir) for (const op of operations) if (op.table === 'images' && !op.skipped) for (const width of [128, 256, 512, 1024]) {
      try { fs.rmSync(path.join(this.options.thumbDir, `${op.row.file}.${width}.webp`), { force: true }); } catch { /* regeneration can retry later */ }
    }
    this.options.onImported?.(type);
    return { type, total: operations.length, inserted: operations.filter((op) => !op.skipped && !op.existing).length, updated: operations.filter((op) => !op.skipped && op.existing).length, skipped: operations.filter((op) => op.skipped).length };
  }
}

export function registerDataTransfer(app: Express, options: Options) {
  const transfer = new DataTransfer(options);
  const sendError = (res: Response, next: NextFunction, error: any) => {
    if (res.destroyed || res.headersSent) { if (!res.destroyed) res.destroy(); return; }
    const status = Number(error?.status);
    if (error instanceof TransferError || (Number.isInteger(status) && status >= 400 && status < 500)) {
      res.status(status || 400).json({ error: { message: error.message || '导出失败' } });
    } else next(error);
  };
  const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try { fn(req, res); } catch (error) { sendError(res, next, error); }
  };
  const parser = express.raw({ type: 'application/octet-stream', limit: '200mb' });
  const raw = (req: Request, res: Response, next: NextFunction) => parser(req, res, (error?: any) => {
    if (error) { res.status(error.status === 413 ? 413 : 400).json({ error: { message: error.status === 413 ? '数据包超过 200 MB 限制' : '无法读取上传的数据包' } }); return; }
    next();
  });
  const range = (req: Request): ExportRange | undefined => {
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : undefined;
    return from || to ? { from, to } : undefined;
  };
  app.get('/api/data-transfer/:type/export-plan', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(transfer.exportPlan(String(req.params.type) as TransferType, req.query.includeSecrets === '1', range(req)));
  }));
  app.get('/api/data-transfer/:type/export', (req, res, next) => {
    let release: (() => void) | undefined;
    try { release = acquireExportSlot(); } catch (error) { sendError(res, next, error); return; }
    const type = String(req.params.type) as TransferType;
    const part = req.query.part === undefined ? undefined : Number(req.query.part);
    const filename = `lumina-${type}-${new Date().toISOString().slice(0, 10)}${part === undefined ? '' : `-part-${part}`}.zip`;
    transfer.streamExport(type, req.query.includeSecrets === '1', part, range(req), res, filename)
      .catch((error) => sendError(res, next, error))
      .finally(() => release?.());
  });
  app.post('/api/data-transfer/:type/preview', raw, wrap((req, res) => res.json(transfer.preview(String(req.params.type) as TransferType, req.body))));
  app.post('/api/data-transfer/:type/import', raw, wrap((req, res) => res.json(transfer.import(String(req.params.type) as TransferType, req.body, String(req.query.strategy) as 'skip' | 'overwrite'))));
  return transfer;
}

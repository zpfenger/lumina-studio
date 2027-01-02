import fs from 'node:fs';
import path from 'node:path';
import { all, get, parseJson } from './db.ts';
import { upstreamFetch, upstreamError } from './net.ts';
import { OUT_DIR, REFS_DIR } from './config.ts';
import { MIME, cleanKey, dataUrlToBuffer, extFromMime, ratioSize, sleep, sniffMime } from './util.ts';
import { runComfyGeneration, probeComfyProvider, discoverComfyModels, COMFY_PRESETS as COMFY_WORKFLOW_PRESETS } from './comfyui.ts';

/* ------------------------------------------------------------------
 * 类型
 * ------------------------------------------------------------------ */
export interface ProviderOptions {
  type?: 'openai-compatible' | 'comfyui';
  modelsPath?: string;
  probePath?: string;
  quotaPath?: string;
  tasksPath?: string;
  /** pixel: 发 1024x1024；ratio: 归约成 16*9 并按白名单校验 */
  sizeStyle?: 'pixel' | 'ratio';
  sizeWhitelist?: string[];
  /** multipart: 标准 /images/edits；image-field: generations 里带 image 字段；none: 不支持参考图 */
  editMode?: 'multipart' | 'image-field' | 'none';
  sendModel?: boolean;
  sendN?: boolean;
  maxN?: number;
  /** 账号型通道（登录 / 签到 / 余额） */
  account?: string;
  quotaText?: string;
  /** 单张参考图上传体积上限（字节）；PixelGate 默认自动压缩至安全阈值（<3MB） */
  maxRefBytes?: number;
  extraBody?: Record<string, unknown>;
}

export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  apiPath: string;
  apiKey: string;
  enabled: boolean;
  concurrency: number;
  useProxy: boolean;
  options: ProviderOptions;
  note: string;
  sort: number;
  createdAt: string;
  updatedAt: string;
}

export interface SizeOption { value: string; label: string; group?: string; w?: number; h?: number }

export interface ModelCaps {
  sizes: SizeOption[];
  customSize?: boolean;
  qualities?: string[];
  formats?: string[];
  backgrounds?: string[];
  maxCount?: number;
  edit?: boolean;
  maxRefs?: number;
  negativePrompt?: boolean;
  requireRefs?: boolean;
  seed?: boolean;
  loras?: boolean;
  comfyResolution?: { defaultAspectRatio: string; defaultMegapixels: number };
}

export interface Endpoint {
  id: string;
  modelId: string;
  providerId: string;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
}

export interface Model {
  id: string;
  name: string;
  description: string;
  tag: string;
  group: string;
  enabled: boolean;
  sort: number;
  caps: ModelCaps;
  endpoints: Endpoint[];
  createdAt: string;
}

export interface RefItem { kind: 'image' | 'ref' | 'url'; assetId?: string; file?: string; url?: string; name?: string; sourceType?: string }

export interface GenParams {
  size?: string;
  aspectRatio?: string;
  megapixels?: number;
  quality?: string;
  format?: string;
  background?: string;
  n?: number;
  seed?: number;
  loras?: { name: string; strength: number }[];
  /** ComfyUI：覆盖工作流默认的底模（UNETLoader.unet_name） */
  unet?: string;
  /** ComfyUI：覆盖工作流默认的文本编码器（CLIPLoader.clip_name） */
  clip?: string;
  /** ComfyUI：采样步数（KSampler.steps） */
  steps?: number;
  /** ComfyUI：提示词引导强度（KSampler.cfg） */
  cfg?: number;
  /** ComfyUI：采样器名称（KSampler.sampler_name） */
  sampler?: string;
  /** ComfyUI：调度器名称（KSampler.scheduler） */
  scheduler?: string;
  /** ComfyUI：降噪强度（KSampler.denoise） */
  denoise?: number;
}

export interface GenInput {
  prompt: string;
  negativePrompt?: string;
  params: GenParams;
  refs: RefItem[];
  upstreamModel: string;
  caps: ModelCaps;
  signal?: AbortSignal;
  onSubmitted?: (id: string, request: Record<string, unknown>) => void;
  resumeTaskId?: string;
  resumeRequest?: Record<string, unknown>;
}

export interface GenImage { buf: Buffer; type: string; revisedPrompt: string; sourceUrl?: string }

export interface GenResult {
  images: GenImage[];
  request: Record<string, unknown>;
  response: unknown;
  recovered?: boolean;
  upstreamTaskId?: string | null;
}

/* ------------------------------------------------------------------
 * 读取
 * ------------------------------------------------------------------ */
export function rowToProvider(r: any): Provider {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    apiPath: r.api_path,
    apiKey: r.api_key,
    enabled: Boolean(r.enabled),
    concurrency: r.concurrency,
    useProxy: Boolean(r.use_proxy),
    options: parseJson<ProviderOptions>(r.options, {}),
    note: r.note,
    sort: r.sort,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const listProviders = () => all('SELECT * FROM providers ORDER BY sort, created_at').map(rowToProvider);
export function getProvider(id: string): Provider | null {
  const r = get('SELECT * FROM providers WHERE id = ?', id);
  return r ? rowToProvider(r) : null;
}

export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return `${key.slice(0, 2)}****`;
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

/** 给前端：密钥打码 */
export function publicProvider(p: Provider) {
  const { apiKey, ...rest } = p;
  return { ...rest, keyMasked: maskKey(apiKey), hasKey: Boolean(apiKey) };
}

export function rowToEndpoint(r: any): Endpoint {
  return {
    id: r.id,
    modelId: r.model_id,
    providerId: r.provider_id,
    upstreamModel: r.upstream_model,
    priority: r.priority,
    enabled: Boolean(r.enabled),
  };
}

export function listModels(): Model[] {
  const eps = all('SELECT * FROM model_endpoints ORDER BY priority').map(rowToEndpoint);
  const providers = new Map(listProviders().map((provider) => [provider.id, provider]));
  return all('SELECT * FROM models ORDER BY sort, created_at').map((r) => {
    const endpoints = eps.filter((e) => e.modelId === r.id);
    const caps: ModelCaps = { sizes: [], ...parseJson<Partial<ModelCaps>>(r.caps, {}) };
    const comfyEndpoint = endpoints.find((endpoint) => endpoint.enabled
      && providers.get(endpoint.providerId)?.enabled
      && providers.get(endpoint.providerId)?.options.type === 'comfyui'
      && COMFY_WORKFLOW_PRESETS.some((preset) => preset.id === endpoint.upstreamModel));
    const preset = comfyEndpoint && COMFY_WORKFLOW_PRESETS.find((preset) => preset.id === comfyEndpoint.upstreamModel);
    if (preset) caps.comfyResolution = { defaultAspectRatio: preset.defaultAspectRatio, defaultMegapixels: preset.defaultMegapixels };
    return {
    id: r.id,
    name: r.name,
    description: r.description,
    tag: r.tag,
    group: r.group_name,
    enabled: Boolean(r.enabled),
    sort: r.sort,
    caps,
    endpoints,
    createdAt: r.created_at,
    };
  });
}

export function getModel(id: string): Model | null {
  return listModels().find((m) => m.id === id) || null;
}

/* ------------------------------------------------------------------
 * 参考图读取与按通道自动压缩（如 PixelGate ChatGPT 上游单张 ≤ 3MB）
 * ------------------------------------------------------------------ */
// 2.10 MiB：无论上游按原始二进制还是 Base64 Data URL（约 1.33x ≈ 2.80 MiB）计体积，均严格低于 3MB
const PIXELGATE_MAX_REF_BYTES = 2_200_000;
const STANDARD_UPLOAD_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

let sharpMod: any = undefined;
async function loadSharp() {
  if (sharpMod !== undefined) return sharpMod;
  try {
    sharpMod = (await import('sharp')).default;
  } catch (err: any) {
    console.warn(`  [ref-compress] sharp 不可用，跳过参考图压缩：${err.message}`);
    sharpMod = null;
  }
  return sharpMod;
}

export function isPixelGateProvider(p: Provider): boolean {
  const acc = (p.options.account || '').toLowerCase();
  const id = (p.id || '').toLowerCase();
  const name = (p.name || '').toLowerCase();
  const host = (p.baseUrl || '').toLowerCase();
  return acc === 'pixelgate'
    || id === 'pixelgate'
    || name.includes('pixelgate')
    || host.includes('nel.de5.net');
}

/**
 * PixelGate 的账号模型清单返回 slug（gpt-image-2.6-flare），
 * 而 OpenAI 兼容接口实际识别的模型名是展示名（Image-Pro）。
 * 生成请求前把已知 slug 映射为可调用的模型名，已填展示名时保持原样。
 */
const PIXELGATE_MODEL_ALIASES: Record<string, string> = {
  'gpt-image-2': 'auto',
  'gpt-image-2.6-flare': 'Image-Pro',
  'gpt-image-2.6-sunburst': 'Image-Ultra',
};

export function resolveUpstreamModel(p: Provider, upstreamModel: string): string {
  const model = String(upstreamModel || '').trim();
  if (!model || !isPixelGateProvider(p)) return model;
  return PIXELGATE_MODEL_ALIASES[model.toLowerCase()] || model;
}

function resolveRefLimit(p: Provider, asDataUrl: boolean): { maxBytes: number | null; forceDataUrl: boolean; normalizeMime: boolean } {
  const isPg = isPixelGateProvider(p);
  const explicit = Number(p.options.maxRefBytes);
  if (Number.isFinite(explicit) && explicit > 0) {
    // 若用户手动配置了上限且走 Base64 Data URL，为编码膨胀留出余量
    const rawLimit = asDataUrl ? Math.floor(explicit * 0.72) : Math.floor(explicit);
    return { maxBytes: Math.max(64 * 1024, rawLimit), forceDataUrl: isPg, normalizeMime: isPg };
  }
  if (isPg) {
    return { maxBytes: PIXELGATE_MAX_REF_BYTES, forceDataUrl: true, normalizeMime: true };
  }
  return { maxBytes: null, forceDataUrl: false, normalizeMime: false };
}

function fmtSizeMB(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)}MB` : `${Math.round(bytes / 1024)}KB`;
}

export async function compressImageToLimit(
  buf: Buffer,
  mime: string,
  maxBytes: number,
  normalizeMime = false,
): Promise<{ buf: Buffer; type: string; compressed: boolean }> {
  const cleanMime = (mime || sniffMime(buf)).split(';')[0].trim().toLowerCase();
  const needsFormatConvert = normalizeMime && !STANDARD_UPLOAD_MIMES.has(cleanMime);
  if (buf.length <= maxBytes && !needsFormatConvert) {
    return { buf, type: cleanMime, compressed: false };
  }

  const sharp = await loadSharp();
  if (!sharp) {
    return { buf, type: cleanMime, compressed: false };
  }

  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const origMaxEdge = Math.max(meta.width || 0, meta.height || 0);
  let keepAlpha = false;
  if (meta.hasAlpha) {
    try {
      const stats = await sharp(buf, { failOn: 'none' }).stats();
      keepAlpha = stats.isOpaque === false;
    } catch {
      keepAlpha = false;
    }
  }

  let best: { buf: Buffer; type: string } = { buf, type: cleanMime };
  const record = (candidate: Buffer, type: string) => {
    if (candidate.length < best.buf.length || (needsFormatConvert && best.type === cleanMime)) {
      best = { buf: candidate, type };
    }
    return candidate.length <= maxBytes;
  };

  const makeBase = (edge?: number) => {
    let pipe = sharp(buf, { failOn: 'none' }).rotate();
    if (edge && (!origMaxEdge || origMaxEdge > edge)) {
      pipe = pipe.resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });
    }
    return pipe;
  };

  if (!keepAlpha) {
    // 不透明图：优先原尺寸（或 2560px 内）高画质 mozjpeg，必要时逐级降质和缩边
    const firstEdges = origMaxEdge > 2560 ? [undefined, 2560] : [undefined];
    for (const edge of firstEdges) {
      for (const quality of [92, 85, 78, 68]) {
        const out = await makeBase(edge).jpeg({ quality, mozjpeg: true }).toBuffer();
        if (record(out, 'image/jpeg')) return { buf: out, type: 'image/jpeg', compressed: true };
      }
    }
    for (const edge of [2048, 1600, 1280, 1024, 768]) {
      if (origMaxEdge && origMaxEdge <= edge) continue;
      for (const quality of [84, 75, 65]) {
        const out = await makeBase(edge).jpeg({ quality, mozjpeg: true }).toBuffer();
        if (record(out, 'image/jpeg')) return { buf: out, type: 'image/jpeg', compressed: true };
      }
    }
    for (const quality of [58, 48, 38]) {
      const out = await makeBase(768).jpeg({ quality, mozjpeg: true }).toBuffer();
      if (record(out, 'image/jpeg')) return { buf: out, type: 'image/jpeg', compressed: true };
    }
  } else {
    // 含真实透明通道：优先保透明的调色板压缩 PNG，再尝试缩边与 WebP，兜底白底 JPEG
    const pngEdges: (number | undefined)[] = [undefined, 2048, 1536, 1280, 1024, 768];
    for (const edge of pngEdges) {
      if (edge && origMaxEdge && origMaxEdge <= edge) continue;
      const out = await makeBase(edge).png({ compressionLevel: 9, palette: true, quality: edge ? 85 : 92, effort: 7 }).toBuffer();
      if (record(out, 'image/png')) return { buf: out, type: 'image/png', compressed: true };
    }
    for (const edge of [1536, 1280, 1024, 768]) {
      const out = await makeBase(edge).webp({ quality: 82, alphaQuality: 90 }).toBuffer();
      if (record(out, 'image/webp')) return { buf: out, type: 'image/webp', compressed: true };
    }
    const fallback = await makeBase(1024).flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
    if (record(fallback, 'image/jpeg')) return { buf: fallback, type: 'image/jpeg', compressed: true };
  }

  return { buf: best.buf, type: best.type, compressed: best.buf !== buf || best.type !== cleanMime };
}

export function refFilePath(ref: RefItem): string | null {
  if (!ref.file) return null;
  const name = path.basename(String(ref.file));
  const dir = ref.kind === 'ref' ? REFS_DIR : OUT_DIR;
  const full = path.join(dir, name);
  return fs.existsSync(full) ? full : null;
}

async function refToRawBuffer(ref: RefItem, useProxy: boolean): Promise<{ buf: Buffer; type: string }> {
  if (ref.url?.startsWith('data:')) {
    return dataUrlToBuffer(ref.url);
  }
  const file = refFilePath(ref);
  if (file) {
    const buf = await fs.promises.readFile(file);
    return { buf, type: MIME[path.extname(file).toLowerCase()] || sniffMime(buf) };
  }
  if (ref.url && /^https?:\/\//i.test(ref.url)) {
    const resp = await upstreamFetch(ref.url, {}, { label: '参考图拉取', useProxy });
    if (!resp.ok) throw new Error(`参考图拉取失败（${resp.status}）`);
    const buf = Buffer.from(await resp.arrayBuffer());
    const ct = resp.headers.get('content-type')?.split(';')[0]?.trim();
    return { buf, type: ct || sniffMime(buf) };
  }
  throw new Error('参考图不存在或已被删除');
}

async function prepareRefForProvider(
  ref: RefItem,
  p: Provider,
  asDataUrl: boolean,
): Promise<{ buf: Buffer; type: string; origBytes: number; compressed: boolean }> {
  const { buf, type } = await refToRawBuffer(ref, p.useProxy);
  const { maxBytes, normalizeMime } = resolveRefLimit(p, asDataUrl);
  if (!maxBytes) return { buf, type, origBytes: buf.length, compressed: false };

  const res = await compressImageToLimit(buf, type, maxBytes, normalizeMime);
  if (res.compressed) {
    console.log(`  [ref-compress] ${p.id}: ${ref.file || ref.name || 'image'} ${fmtSizeMB(buf.length)} -> ${fmtSizeMB(res.buf.length)} (${res.type})`);
  }
  if (res.buf.length > maxBytes) {
    throw new GenError(`参考图压缩后仍超过 ${p.name} 单张体积限制（${fmtSizeMB(res.buf.length)}）`);
  }
  return { buf: res.buf, type: res.type, origBytes: buf.length, compressed: res.compressed };
}

function refUploadFilename(ref: RefItem, index: number, mime: string): string {
  const ext = extFromMime(mime);
  const raw = ref.file ? path.basename(ref.file) : (ref.name ? path.basename(ref.name) : '');
  const stem = raw
    .replace(/\.(png|jpe?g|webp|gif|bmp|tiff?|avif|heic)$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return `${stem || `reference-${index + 1}`}.${ext}`;
}

async function refToBlob(ref: RefItem, p: Provider): Promise<{ blob: Blob; type: string; origBytes: number; compressed: boolean }> {
  const res = await prepareRefForProvider(ref, p, false);
  return {
    blob: new Blob([new Uint8Array(res.buf)], { type: res.type }),
    type: res.type,
    origBytes: res.origBytes,
    compressed: res.compressed,
  };
}

async function refToValue(ref: RefItem, p: Provider): Promise<string> {
  const { forceDataUrl, maxBytes } = resolveRefLimit(p, true);
  if (!forceDataUrl && !maxBytes && ref.url && /^https?:\/\//i.test(ref.url)) return ref.url;
  const res = await prepareRefForProvider(ref, p, true);
  return `data:${res.type || 'image/png'};base64,${res.buf.toString('base64')}`;
}

/* ------------------------------------------------------------------
 * 请求 / 解析
 * ------------------------------------------------------------------ */
export const authHeaders = (p: Provider, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${cleanKey(p.apiKey)}`,
  ...extra,
});

export const apiUrl = (p: Provider, tail: string) => `${p.baseUrl.replace(/\/+$/, '')}${p.apiPath || ''}${tail}`;
export const absUrl = (p: Provider, pathname: string) => `${p.baseUrl.replace(/\/+$/, '')}${pathname}`;

/** 把上游返回的相对/协议相对结果图路径补全为可请求的绝对 URL */
export function resolveImageUrl(rawUrl: string, baseUrl?: string | null): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (s.startsWith('data:') || /^https?:\/\//i.test(s)) return s;
  const base = String(baseUrl || '').trim();
  if (!base) {
    if (s.startsWith('//')) return `https:${s}`;
    return s;
  }
  try {
    return new URL(s, base.endsWith('/') ? base : `${base}/`).toString();
  } catch {
    if (s.startsWith('//')) return `https:${s}`;
    return `${base.replace(/\/+$/, '')}/${s.replace(/^\/+/, '')}`;
  }
}

/** 响应体里的 b64 太大，存档时裁掉 */
function stripBase64(json: any): any {
  if (!json || typeof json !== 'object') return json;
  if (Array.isArray(json)) return json.map(stripBase64);
  const out: any = {};
  for (const [k, v] of Object.entries(json)) {
    if (typeof v === 'string' && (k === 'b64_json' || v.length > 4000)) out[k] = `[已省略 ${v.length} 字符]`;
    else out[k] = stripBase64(v);
  }
  return out;
}

export async function fetchImage(
  url: string,
  useProxy: boolean,
  signal?: AbortSignal,
  opts?: { baseUrl?: string | null; headers?: Record<string, string>; label?: string },
): Promise<{ buf: Buffer; type: string; resolvedUrl: string }> {
  const resolvedUrl = resolveImageUrl(url, opts?.baseUrl);
  if (resolvedUrl.startsWith('data:')) {
    return { ...dataUrlToBuffer(resolvedUrl), resolvedUrl };
  }
  if (!/^https?:\/\//i.test(resolvedUrl)) {
    throw new Error(`无效的结果图地址：${resolvedUrl || '(空)'}`);
  }
  const resp = await upstreamFetch(
    resolvedUrl,
    { headers: opts?.headers, signal },
    { label: opts?.label || '结果图下载', useProxy },
  );
  if (!resp.ok) throw new Error(`结果图下载失败（HTTP ${resp.status}）`);
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length) throw new Error('结果图响应内容为空');
  if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) {
    const isRealImage = (buf.length >= 12 && (
      buf.readUInt32BE(0) === 0x89504e47
      || (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
      || buf.toString('latin1', 0, 3) === 'GIF'
    )) || (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8);
    if (!isRealImage) {
      throw new Error(`地址返回的不是图片内容（${ct.split(';')[0]}）`);
    }
  }
  return { buf, type: sniffMime(buf), resolvedUrl };
}

async function fetchImageWithAuthFallback(
  url: string,
  p: Provider | null,
  useProxy: boolean,
  signal?: AbortSignal,
  label = '结果图下载',
): Promise<{ buf: Buffer; type: string; resolvedUrl: string }> {
  const baseUrl = p?.baseUrl || null;
  const resolvedUrl = resolveImageUrl(url, baseUrl);
  try {
    return await fetchImage(resolvedUrl, useProxy, signal, { baseUrl, label });
  } catch (err: any) {
    // 某些上游的结果图路径需要鉴权，遇到 401/403 且同源时补 Bearer Key 重试一次
    const isAuthErr = /HTTP (401|403)/.test(String(err?.message || ''));
    if (isAuthErr && p && p.apiKey) {
      let sameOrigin = false;
      try { sameOrigin = new URL(resolvedUrl).origin === new URL(p.baseUrl).origin; } catch { /* ignore */ }
      if (sameOrigin) {
        return await fetchImage(resolvedUrl, useProxy, signal, { baseUrl, headers: authHeaders(p), label });
      }
    }
    throw err;
  }
}

export async function downloadRemoteImage(
  url: string,
  opts?: { provider?: Provider | null; baseUrl?: string | null; useProxy?: boolean; signal?: AbortSignal; label?: string },
): Promise<{ buf: Buffer; type: string; resolvedUrl: string }> {
  const p = opts?.provider || null;
  const useProxy = opts?.useProxy ?? (p ? p.useProxy : true);
  if (p) {
    return fetchImageWithAuthFallback(url, p, useProxy, opts?.signal, opts?.label || '手动拉取图片');
  }
  return fetchImage(url, useProxy, opts?.signal, { baseUrl: opts?.baseUrl || null, label: opts?.label || '手动拉取图片' });
}

async function parseImages(json: any, p: Provider, signal?: AbortSignal): Promise<GenImage[]> {
  const data = Array.isArray(json?.data) ? json.data : [];
  const out: GenImage[] = [];
  for (const item of data) {
    if (!item) continue;
    if (item.b64_json) {
      const buf = Buffer.from(item.b64_json, 'base64');
      out.push({ buf, type: sniffMime(buf), revisedPrompt: item.revised_prompt || '' });
    } else if (item.url) {
      const { buf, type, resolvedUrl } = await fetchImageWithAuthFallback(item.url, p, p.useProxy, signal, '结果图下载');
      out.push({ buf, type, revisedPrompt: item.revised_prompt || '', sourceUrl: resolvedUrl.startsWith('data:') ? undefined : resolvedUrl });
    }
  }
  return out;
}

/** 上游任务时间是 UTC+8 字符串 */
function taskStamp(date = new Date()) {
  const t = new Date(date.getTime() + 8 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`;
}

/** 图已生成但响应没回来：从上游任务记录兜底取回（lupi 有这个接口） */
async function recoverFromTasks(p: Provider, since: string, signal?: AbortSignal): Promise<any | null> {
  const tasksPath = p.options.tasksPath;
  if (!tasksPath) return null;
  const deadline = Date.now() + 45000;
  let taskId: string | null = null;
  while (Date.now() < deadline && !signal?.aborted) {
    try {
      const url = taskId ? `${absUrl(p, tasksPath)}?ids=${encodeURIComponent(taskId)}` : absUrl(p, tasksPath);
      const resp = await upstreamFetch(url, { headers: authHeaders(p) }, { label: `${p.id} 任务记录`, attempts: 1, useProxy: p.useProxy });
      if (resp.ok) {
        const json: any = await resp.json().catch(() => null);
        const items: any[] = Array.isArray(json?.items) ? json.items : [];
        const task: any = taskId
          ? items.find((t) => t.id === taskId)
          : items.filter((t) => typeof t.created_at === 'string' && t.created_at >= since).pop();
        if (task) {
          taskId = task.id;
          if (task.terminal) return task;
        }
      }
    } catch { /* 继续轮询 */ }
    await sleep(2500);
  }
  return null;
}

export class GenError extends Error {
  response: unknown;
  request: unknown;
  constructor(message: string, request?: unknown, response?: unknown) {
    super(message);
    this.request = request;
    this.response = response;
  }
}

/** 统一入口：按通道配置把参数翻译成上游请求 */
export async function runGeneration(p: Provider, input: GenInput): Promise<GenResult> {
  if (p.options.type === 'comfyui') {
    try {
      return await runComfyGeneration(p, input);
    } catch (err: any) {
      if (input.signal?.aborted || err?.name === 'AbortError') throw err;
      throw new GenError(err?.message || 'ComfyUI 生成失败', err?.request, err?.response);
    }
  }
  const o = p.options;
  const { prompt, params, refs, signal, caps } = input;
  const editMode = o.editMode || 'multipart';
  const useEdits = refs.length > 0 && editMode === 'multipart';
  if (refs.length && editMode === 'none') throw new GenError(`${p.name} 不支持参考图生图`);

  const isMuseImage = /^muse-image/i.test(String(input.upstreamModel || ''));
  const n = isMuseImage ? 1 : Math.min(Math.max(Number(params.n) || 1, 1), o.maxN || caps.maxCount || 4);

  // 尺寸
  let size = String(params.size || '').trim();
  if (o.sizeStyle === 'ratio' && size) {
    const allowed = o.sizeWhitelist || [];
    const want = allowed.includes(size) ? size : ratioSize(size);
    if (allowed.length && (!want || !allowed.includes(want))) {
      throw new GenError(`${p.name} 只支持这些尺寸：${allowed.join(' / ')}`);
    }
    size = want || size;
  }

  const fields: Record<string, unknown> = { prompt };
  if (o.sendModel !== false && input.upstreamModel) fields.model = resolveUpstreamModel(p, input.upstreamModel);
  if (o.sendN !== false) fields.n = n;
  if (size) fields.size = size;
  if (params.quality && params.quality !== 'auto') fields.quality = params.quality;
  if (params.format && params.format !== 'auto') fields.output_format = params.format;
  if (params.background && params.background !== 'auto') fields.background = params.background;
  if (input.negativePrompt && caps.negativePrompt) fields.negative_prompt = input.negativePrompt;
  Object.assign(fields, o.extraBody || {});

  let url: string;
  let init: RequestInit;
  const requestLog: Record<string, unknown> = { ...fields };

  if (useEdits) {
    url = apiUrl(p, '/images/edits');
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === 'string' ? v : String(v));
    const list = refs.slice(0, caps.maxRefs || 6);
    const field = list.length === 1 ? 'image' : 'image[]';
    const imageLogs: string[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const { blob, type, origBytes, compressed } = await refToBlob(list[i], p);
      const filename = refUploadFilename(list[i], i, type);
      form.append(field, blob, filename);
      const baseLabel = list[i].file || list[i].url?.slice(0, 80) || filename;
      imageLogs.push(compressed ? `${baseLabel} (已压缩 ${fmtSizeMB(origBytes)}→${fmtSizeMB(blob.size)})` : baseLabel);
    }
    requestLog.images = imageLogs;
    init = { method: 'POST', headers: authHeaders(p), body: form, signal };
  } else {
    url = apiUrl(p, '/images/generations');
    const body: Record<string, unknown> = { ...fields };
    if (refs.length && editMode === 'image-field') {
      const list = refs.slice(0, caps.maxRefs || 1);
      const values = await Promise.all(list.map((r) => refToValue(r, p)));
      body.image = values.length === 1 ? values[0] : values;
      requestLog.image = list.map((r) => r.file || r.url?.slice(0, 80));
    }
    init = {
      method: 'POST',
      headers: authHeaders(p, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      signal,
    };
  }
  requestLog.endpoint = url;

  const since = taskStamp();
  let failure = '';
  let rawResponse: unknown;
  try {
    const resp = await upstreamFetch(url, init, { label: `${p.id} 生图`, attempts: 1, useProxy: p.useProxy });
    if (resp.ok) {
      const json: any = await resp.json().catch(() => null);
      rawResponse = stripBase64(json);
      if (json) {
        const images = await parseImages(json, p, signal);
        if (images.length) {
          return { images, request: requestLog, response: rawResponse, upstreamTaskId: json?.task_id || json?.id || null };
        }
        failure = '接口未返回图片数据';
      } else {
        failure = '上游返回了无法解析的内容';
      }
    } else {
      const e = await upstreamError(resp);
      failure = e.message;
      rawResponse = { status: e.status, body: e.raw };
    }
  } catch (err: any) {
    if (signal?.aborted) throw new GenError('任务已取消', requestLog);
    failure = err?.name === 'AbortError' ? '请求已超时或中断' : err?.message || '请求上游失败';
  }

  if (o.tasksPath && !signal?.aborted) {
    console.warn(`  [recover] ${p.id} 没拿到图片（${failure}），查上游任务记录…`);
    const task = await recoverFromTasks(p, since, signal);
    if (task) {
      const results = (task.results || []).filter((r: any) => r && (r.url || r.b64_json));
      if (results.length) {
        const images = await parseImages({ data: results }, p, signal);
        if (images.length) {
          return { images, request: requestLog, response: stripBase64(task), recovered: true, upstreamTaskId: task.id };
        }
      }
      const detail = String(task.public_error || '').trim();
      failure = `${task.stage_label || task.status || '任务失败'}${detail ? `：${detail}` : ''}`;
      rawResponse = stripBase64(task);
    }
  }
  throw new GenError(failure || '生成失败', requestLog, rawResponse);
}

/* ------------------------------------------------------------------
 * 连接测试 / 模型发现 / 额度
 * ------------------------------------------------------------------ */
export async function testProvider(p: Provider) {
  if (p.options.type === 'comfyui') return probeComfyProvider(p);
  const probe = p.options.probePath ? absUrl(p, p.options.probePath) : apiUrl(p, '/models');
  const started = Date.now();
  try {
    const resp = await upstreamFetch(probe, { headers: authHeaders(p), signal: AbortSignal.timeout(15000) }, { label: `${p.id} 连通性`, attempts: 1, useProxy: p.useProxy });
    const text = await resp.text().catch(() => '');
    let message = '';
    try {
      const json = JSON.parse(text);
      message = json?.error?.message || json?.message || '';
      if (json?.pool_usable_accounts != null) message = `账号池可用 ${json.pool_usable_accounts} · 剩余额度 ${json.pool_usable_credits}`;
      if (!message && Array.isArray(json?.data)) message = `接口正常，返回 ${json.data.length} 个模型`;
    } catch {
      message = text.slice(0, 200);
    }
    return {
      ok: resp.ok,
      status: resp.status,
      authOk: resp.status !== 401 && resp.status !== 403,
      latency: Date.now() - started,
      message: typeof message === 'string' ? message : JSON.stringify(message),
      url: probe,
    };
  } catch (err: any) {
    return { ok: false, status: 0, authOk: false, latency: Date.now() - started, message: err?.message || '探测失败', url: probe };
  }
}

export async function discoverModels(p: Provider): Promise<{ models: string[]; source: string; error?: string }> {
  if (p.options.type === 'comfyui') return discoverComfyModels(p);
  const source = p.options.modelsPath ? absUrl(p, p.options.modelsPath) : apiUrl(p, '/models');
  try {
    const resp = await upstreamFetch(source, { headers: authHeaders(p), signal: AbortSignal.timeout(15000) }, { label: `${p.id} 模型列表`, attempts: 1, useProxy: p.useProxy });
    if (!resp.ok) return { models: [], source, error: (await upstreamError(resp)).message };
    const json: any = await resp.json().catch(() => null);
    const ids = (json?.data || json?.models || [])
      .map((m: any) => (typeof m === 'string' ? m : m?.id || m?.slug))
      .filter((id: unknown) => typeof id === 'string' && id);
    return { models: [...new Set<string>(ids)], source };
  } catch (err: any) {
    return { models: [], source, error: err?.message || '拉取失败' };
  }
}

function formatQuotaRaw(p: Provider, json: any): {
  balance?: number;
  currencyPrefix?: string;
  unit?: string;
  summary?: string;
  detail?: Record<string, unknown>;
} {
  if (!json || typeof json !== 'object') return {};
  const data = json.data && typeof json.data === 'object' && !Array.isArray(json.data) ? json.data : json;
  const rawBal = data.balance ?? data.remaining_balance ?? data.points ?? data.total_available ?? data.hard_limit_usd;
  if (rawBal !== undefined && rawBal !== null && !Number.isNaN(Number(rawBal))) {
    const balance = Number(rawBal);
    const isMengma = (p.options.account || '').toLowerCase() === 'mengmaai' || (p.baseUrl || '').toLowerCase().includes('mengmaai.pro');
    const currencyPrefix = isMengma ? '¥' : (data.hard_limit_usd !== undefined || data.total_available !== undefined ? '$' : '');
    const unit = currencyPrefix ? '' : (data.points !== undefined ? '积分' : '');
    const balText = currencyPrefix
      ? `${currencyPrefix}${balance.toFixed(2)}`
      : `${Number(balance.toFixed(2))}${unit ? ` ${unit}` : ''}`;

    const extras: string[] = [];
    let recentRequests = 0;
    let recentCost = 0;
    if (Array.isArray(data.daily_usage) && data.daily_usage.length) {
      for (const d of data.daily_usage) {
        recentRequests += Number(d?.requests) || 0;
        recentCost += Number(d?.actual_cost ?? d?.cost) || 0;
      }
      if (recentRequests > 0) {
        extras.push(`近期 ${recentRequests} 次请求`);
      }
      if (recentCost > 0) {
        extras.push(`消耗 ${currencyPrefix}${recentCost.toFixed(2)}`);
      }
    }
    const summary = `余额 ${balText}${extras.length ? `（${extras.join(' · ')}）` : ''}`;
    return {
      balance: Number(balance.toFixed(4)),
      currencyPrefix,
      unit,
      summary,
      detail: recentRequests || recentCost ? { recentRequests, recentCost: Number(recentCost.toFixed(4)) } : undefined,
    };
  }
  return {};
}

export async function queryQuota(p: Provider): Promise<any> {
  if (!p.options.quotaPath) return { supported: false, text: p.options.quotaText || '' };
  const resp = await upstreamFetch(absUrl(p, p.options.quotaPath), { headers: authHeaders(p), signal: AbortSignal.timeout(15000) }, { label: `${p.id} 额度`, attempts: 1, useProxy: p.useProxy });
  if (!resp.ok) throw new Error((await upstreamError(resp)).message);
  const json = await resp.json().catch(() => null);
  const parsed = formatQuotaRaw(p, json);
  return {
    supported: true,
    text: p.options.quotaText || '',
    ...parsed,
    raw: json,
    fetchedAt: new Date().toISOString(),
  };
}

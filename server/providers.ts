import fs from 'node:fs';
import path from 'node:path';
import { all, get, parseJson } from './db.ts';
import { upstreamFetch, upstreamError } from './net.ts';
import { OUT_DIR, REFS_DIR } from './config.ts';
import { MIME, cleanKey, dataUrlToBuffer, ratioSize, sleep, sniffMime } from './util.ts';

/* ------------------------------------------------------------------
 * 类型
 * ------------------------------------------------------------------ */
export interface ProviderOptions {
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

export interface RefItem { kind: 'image' | 'ref' | 'url'; file?: string; url?: string; name?: string }

export interface GenParams {
  size?: string;
  quality?: string;
  format?: string;
  background?: string;
  n?: number;
}

export interface GenInput {
  prompt: string;
  negativePrompt?: string;
  params: GenParams;
  refs: RefItem[];
  upstreamModel: string;
  caps: ModelCaps;
  signal?: AbortSignal;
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
  return all('SELECT * FROM models ORDER BY sort, created_at').map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    tag: r.tag,
    group: r.group_name,
    enabled: Boolean(r.enabled),
    sort: r.sort,
    caps: { sizes: [], ...parseJson<Partial<ModelCaps>>(r.caps, {}) },
    endpoints: eps.filter((e) => e.modelId === r.id),
    createdAt: r.created_at,
  }));
}

export function getModel(id: string): Model | null {
  return listModels().find((m) => m.id === id) || null;
}

/* ------------------------------------------------------------------
 * 参考图读取
 * ------------------------------------------------------------------ */
export function refFilePath(ref: RefItem): string | null {
  if (!ref.file) return null;
  const name = path.basename(String(ref.file));
  const dir = ref.kind === 'ref' ? REFS_DIR : OUT_DIR;
  const full = path.join(dir, name);
  return fs.existsSync(full) ? full : null;
}

async function refToBlob(ref: RefItem, useProxy: boolean): Promise<Blob> {
  if (ref.url?.startsWith('data:')) {
    const { buf, type } = dataUrlToBuffer(ref.url);
    return new Blob([new Uint8Array(buf)], { type });
  }
  const file = refFilePath(ref);
  if (file) {
    const buf = await fs.promises.readFile(file);
    return new Blob([new Uint8Array(buf)], { type: MIME[path.extname(file).toLowerCase()] || sniffMime(buf) });
  }
  if (ref.url && /^https?:\/\//i.test(ref.url)) {
    const resp = await upstreamFetch(ref.url, {}, { label: '参考图拉取', useProxy });
    if (!resp.ok) throw new Error(`参考图拉取失败（${resp.status}）`);
    const buf = Buffer.from(await resp.arrayBuffer());
    return new Blob([new Uint8Array(buf)], { type: resp.headers.get('content-type') || sniffMime(buf) });
  }
  throw new Error('参考图不存在或已被删除');
}

async function refToValue(ref: RefItem, useProxy: boolean): Promise<string> {
  if (ref.url && /^https?:\/\//i.test(ref.url)) return ref.url;
  const blob = await refToBlob(ref, useProxy);
  const buf = Buffer.from(await blob.arrayBuffer());
  return `data:${blob.type || 'image/png'};base64,${buf.toString('base64')}`;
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

async function fetchImage(url: string, useProxy: boolean, signal?: AbortSignal): Promise<{ buf: Buffer; type: string }> {
  if (url.startsWith('data:')) return dataUrlToBuffer(url);
  const resp = await upstreamFetch(url, { signal }, { label: '结果图下载', useProxy });
  if (!resp.ok) throw new Error(`结果图下载失败（${resp.status}）`);
  const buf = Buffer.from(await resp.arrayBuffer());
  return { buf, type: sniffMime(buf) };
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
      const { buf, type } = await fetchImage(item.url, p.useProxy, signal);
      out.push({ buf, type, revisedPrompt: item.revised_prompt || '', sourceUrl: item.url.startsWith('data:') ? undefined : item.url });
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
  const o = p.options;
  const { prompt, params, refs, signal, caps } = input;
  const editMode = o.editMode || 'multipart';
  const useEdits = refs.length > 0 && editMode === 'multipart';
  if (refs.length && editMode === 'none') throw new GenError(`${p.name} 不支持参考图生图`);

  const n = Math.min(Math.max(Number(params.n) || 1, 1), o.maxN || caps.maxCount || 4);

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
  if (o.sendModel !== false && input.upstreamModel) fields.model = input.upstreamModel;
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
    for (let i = 0; i < list.length; i += 1) {
      const blob = await refToBlob(list[i], p.useProxy);
      form.append(field, blob, list[i].name || `reference-${i + 1}.${(blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`);
    }
    requestLog.images = list.map((r) => r.file || r.url?.slice(0, 80));
    init = { method: 'POST', headers: authHeaders(p), body: form, signal };
  } else {
    url = apiUrl(p, '/images/generations');
    const body: Record<string, unknown> = { ...fields };
    if (refs.length && editMode === 'image-field') {
      const list = refs.slice(0, caps.maxRefs || 1);
      const values = await Promise.all(list.map((r) => refToValue(r, p.useProxy)));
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

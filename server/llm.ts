import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request, Response as ExpressResponse, NextFunction } from 'express';
import sharp from 'sharp';
import { initializeLlmSchema, isLocalLlmAddress } from './llm-schema.ts';

export type LlmProtocol = 'openai-compatible' | 'glm' | 'deepseek' | 'ollama';
export type LlmCapability = 'supported' | 'unsupported' | 'unknown';
export type LlmOperation = 'optimize' | 'translate' | 'generate' | 'reverse';
export interface LlmModelBinding { connectionId: string; modelId: string }
export interface LlmPreferences {
  text: LlmModelBinding | null; vision: LlmModelBinding | null;
  translate: LlmModelBinding | null; optimize: LlmModelBinding | null; generate: LlmModelBinding | null;
  concurrency: number;
}
type Row = Record<string, any>;
export interface LlmImageSource { assetId?: string; imageId?: number; file?: string; kind?: string; url?: string; dataUrl?: string }
export interface LlmOptions {
  db: DatabaseSync;
  mediaDir: string;
  fetcher?: (url: string, init?: RequestInit, options?: { useProxy: boolean; attempts: number; label: string }) => Promise<Response>;
  readImage?: (source: LlmImageSource) => Promise<{ buffer: Buffer; mime?: string }>;
  broadcast?: (event: string, payload: unknown) => void;
  autoStart?: boolean;
}
export class LlmError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const stamp = () => new Date().toISOString();
const uid = (prefix: string) => prefix + crypto.randomUUID().replaceAll('-', '');
const hash = (text: string | Buffer) => crypto.createHash('sha256').update(text).digest('hex');
const json = <T>(value: unknown, fallback: T): T => { try { return JSON.parse(String(value)) as T; } catch { return fallback; } };
const capability = (value: unknown): LlmCapability => ['supported', 'unsupported', 'unknown'].includes(String(value)) ? value as LlmCapability : 'unknown';
const maxImageBytes = 20 * 1024 * 1024;
const protocols = new Set(['openai-compatible', 'glm', 'deepseek', 'ollama']);
const operations = new Set(['optimize', 'translate', 'generate', 'reverse']);
const purposes = ['text', 'vision', 'translate', 'optimize', 'generate'] as const;
const CHAT_TITLE_DEFAULT = '新对话';
const CHAT_SYSTEM_PROMPT = '你是 Lumina Studio 的 AI 助手，帮助用户进行图像创作相关的对话、提示词优化与翻译、创意构思、图片反推和一般问答。请使用与用户相同的语言回答，表达清晰、简洁，可使用简单的列表，避免冗长客套。不要虚构已经执行的操作或工具结果。当用户发送图片时，请根据图片中实际可见的主体、场景、构图、色彩、光线和风格进行分析或反推提示词；不确定的细节不要当作事实，不能声称恢复原始提示词、种子、模型或 LoRA。';
const CHAT_MESSAGE_MAX = 20000;
const CHAT_HISTORY_LIMIT = 40;
const CHAT_HISTORY_CHARS = 28000;
const CHAT_IMAGES_MAX = 4;
const CHAT_HISTORY_IMAGE_LIMIT = 6;
const CHAT_IMAGE_DEFAULT_PROMPT = '请分析这张图片，并反推为可直接用于生图的提示词；如果画面有多个主体或复杂场景，请分点说明。';
const CHAT_IMAGE_TITLE = '图片反推';
export const LLM_PRESETS = {
  'openai-compatible': { baseUrl: 'https://api.openai.com', apiPrefix: '/v1' },
  glm: { baseUrl: 'https://open.bigmodel.cn', apiPrefix: '/api/paas/v4' },
  deepseek: { baseUrl: 'https://api.deepseek.com', apiPrefix: '' },
  ollama: { baseUrl: 'http://127.0.0.1:11434', apiPrefix: '' },
} as const;

/** The base may already include the API prefix; do not append it twice. */
export function llmEndpoint(connection: Row, route: 'chat' | 'models' | 'show'): string {
  const base = String(connection.base_url ?? connection.baseUrl).replace(/\/+$/, '');
  const prefix = String(connection.api_prefix ?? connection.apiPrefix ?? '').replace(/^\/+|\/+$/g, '');
  const root = prefix && !base.endsWith('/' + prefix) ? base + '/' + prefix : base;
  const custom = route === 'chat' ? connection.chat_path ?? connection.chatPath : route === 'models' ? connection.models_path ?? connection.modelsPath : '';
  if (custom && String(custom).startsWith('/')) {
    if (String(custom).startsWith('//') || String(custom).includes('\\')) throw new LlmError(400, '接口路径格式错误');
    return new URL(base).origin + custom;
  }
  const tail = String(custom || (connection.protocol === 'ollama' ? { chat: 'api/chat', models: 'api/tags', show: 'api/show' }[route] : { chat: 'chat/completions', models: 'models', show: '' }[route])).replace(/^\/+/, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(tail)) throw new LlmError(400, '接口路径应为相对路径');
  return root + '/' + tail;
}

function instruction(input: Row): { system: string; user: string } {
  const language = input.language === 'en' ? '英文' : input.language === 'bilingual' ? '中文与英文分别输出' : '中文';
  const shared = `你是图像提示词编辑助手。输出${language}。只输出可直接使用的提示词，不添加解释、Markdown代码围栏或虚构生成参数。保留需要原样显示的画面文字、变量占位符、数值与专有名词。`;
  if (input.operation === 'translate') return { system: '你是图像提示词翻译助手。把英文提示词准确翻译为中文，保留原有信息、段落、{{变量名}}、数值、需要原样显示的文字和专有名词。只输出译文，不解释，不改写成其他内容。', user: input.text };
  if (input.operation === 'optimize') return { system: shared + '保留原文的主体、意图及限制，不能擅自改变用户要求。', user: `优化方式：${input.style || '保留原意，补充合理的构图和光影描述'}\n原提示词：\n${input.text}\n补充要求：${input.requirements || '无'}` };
  if (input.operation === 'reverse') return { system: shared + '根据图片描述实际可见的主体、场景、构图、颜色、光线和风格。不确定的细节不要当作事实。不能声称恢复原始提示词、种子、模型或LoRA。', user: `请从图片反推${input.focus || '完整图像提示词'}。${input.requirements ? '\n补充要求：' + input.requirements : ''}` };
  return { system: shared, user: `${input.random ? '随机构思不同的画面' : '按下列要求创作图像提示词'}。生成${input.count || 1}个候选，每个候选单独一段。\n主题/要求：${input.requirements || input.text || '自由创作'}\n分类：${input.category || '不限'}\n风格：${input.style || '不限'}` };
}

export class LlmService {
  private db: DatabaseSync;
  private mediaDir: string;
  private fetcher: NonNullable<LlmOptions['fetcher']>;
  private readImage?: LlmOptions['readImage'];
  private broadcast: NonNullable<LlmOptions['broadcast']>;
  private running = new Map<string, { controller: AbortController; connectionId: string }>();
  private activeChats = new Map<string, { controller: AbortController; connectionId: string }>();
  private enabled: boolean;
  private scheduled = false;

  constructor(options: LlmOptions) {
    this.db = options.db; this.mediaDir = path.resolve(options.mediaDir);
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    this.readImage = options.readImage; this.broadcast = options.broadcast ?? (() => {});
    this.enabled = options.autoStart !== false;
    fs.mkdirSync(this.mediaDir, { recursive: true });
    initializeLlmSchema(this.db);
    this.db.prepare("UPDATE llm_jobs SET status='failed',error='服务重启，LLM 调用中断；可手动重试',finished_at=? WHERE status='running'").run(stamp());
    this.db.prepare("UPDATE chat_messages SET status='failed',error='回复已中断，请重新发送',updated_at=? WHERE status='generating'").run(stamp());
    this.schedule();
  }

  private row(id: string): Row {
    const row = this.db.prepare('SELECT * FROM llm_connections WHERE id=?').get(id) as Row | undefined;
    if (!row) throw new LlmError(404, 'LLM 服务不存在');
    return row;
  }
  private models(id: string) {
    return (this.db.prepare('SELECT * FROM llm_models WHERE connection_id=? ORDER BY model_id').all(id) as Row[]).map(r => ({ id: r.model_id, text: r.text_capability, vision: r.vision_capability, source: r.capability_source, verifiedAt: r.verified_at }));
  }
  private publicConnection(r: Row) {
    return { id: r.id, name: r.name, protocol: r.protocol, baseUrl: r.base_url, apiPrefix: r.api_prefix, chatPath: r.chat_path, modelsPath: r.models_path,
      hasKey: Boolean(r.api_key), keyMasked: r.api_key ? '••••' + (r.api_key.length > 8 ? r.api_key.slice(-4) : '') : '', enabled: Boolean(r.enabled), useProxy: Boolean(r.use_proxy), allowNoKey: Boolean(r.allow_no_key),
      timeout: r.timeout, concurrency: r.concurrency, location: r.location, models: this.models(r.id), createdAt: r.created_at, updatedAt: r.updated_at };
  }
  listConnections() { return (this.db.prepare('SELECT * FROM llm_connections ORDER BY created_at,id').all() as Row[]).map(r => this.publicConnection(r)); }
  saveConnection(body: Row, id?: string) {
    const old = id ? this.row(id) : null;
    const protocol = String(body.protocol ?? old?.protocol ?? 'openai-compatible');
    if (!protocols.has(protocol)) throw new LlmError(400, '不支持的 LLM 协议');
    const preset = LLM_PRESETS[protocol as LlmProtocol];
    const baseUrl = String(body.baseUrl ?? old?.base_url ?? preset.baseUrl).trim().replace(/\/+$/, '');
    try { const url = new URL(baseUrl); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(); } catch { throw new LlmError(400, '服务地址须为不包含密钥、查询参数的 HTTP 或 HTTPS 地址'); }
    const name = String(body.name ?? old?.name ?? '').trim();
    if (!name) throw new LlmError(400, '请填写服务名称');
    const apiPrefix = String(body.apiPrefix ?? old?.api_prefix ?? preset.apiPrefix).trim();
    const chatPath = String(body.chatPath ?? old?.chat_path ?? '').trim();
    const modelsPath = String(body.modelsPath ?? old?.models_path ?? '').trim();
    if ([apiPrefix, chatPath, modelsPath].some(v => /[?#\\]|\.\.|^\/\/|^[a-z][a-z0-9+.-]*:/i.test(v))) throw new LlmError(400, '接口前缀和路径应为服务内路径，不能包含查询参数');
    const timeout = Number(body.timeout ?? old?.timeout ?? 120), concurrency = Number(body.concurrency ?? old?.concurrency ?? 2);
    if (!Number.isInteger(timeout) || timeout < 10 || timeout > 1800 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new LlmError(400, '超时须为 10–1800 秒，并发须为 1–16');
    const local = isLocalLlmAddress(baseUrl);
    if (body.allowNoKey !== undefined && typeof body.allowNoKey !== 'boolean') throw new LlmError(400, '允许无密钥调用须为开关值');
    const allowNoKey = body.allowNoKey ?? (old && isLocalLlmAddress(old.base_url) === local ? Boolean(old.allow_no_key) : local);
    const key = body.clearKey ? '' : String(body.apiKey ?? '').trim() || old?.api_key || '';
    if (/[\r\n]/.test(key)) throw new LlmError(400, '密钥格式错误');
    const connectionId = id || uid('lc_'), date = stamp();
    const location = ['local', 'cloud', 'unknown'].includes(String(body.location ?? old?.location)) ? String(body.location ?? old?.location) : 'unknown';
    this.db.prepare(`INSERT INTO llm_connections (id,name,protocol,base_url,api_prefix,chat_path,models_path,api_key,enabled,use_proxy,allow_no_key,timeout,concurrency,location,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,protocol=excluded.protocol,base_url=excluded.base_url,api_prefix=excluded.api_prefix,chat_path=excluded.chat_path,models_path=excluded.models_path,api_key=excluded.api_key,enabled=excluded.enabled,use_proxy=excluded.use_proxy,allow_no_key=excluded.allow_no_key,timeout=excluded.timeout,concurrency=excluded.concurrency,location=excluded.location,updated_at=excluded.updated_at`)
      .run(connectionId, name, protocol, baseUrl, apiPrefix, chatPath, modelsPath, key, (body.enabled ?? (old ? Boolean(old.enabled) : true)) ? 1 : 0,
        (body.useProxy ?? (old ? Boolean(old.use_proxy) : !local && protocol !== 'ollama')) ? 1 : 0, allowNoKey ? 1 : 0, timeout, concurrency, location, old?.created_at ?? date, date);
    if (old && [old.base_url, old.api_prefix, old.chat_path, old.protocol].join('|') !== [baseUrl, apiPrefix, chatPath, protocol].join('|')) this.db.prepare("UPDATE llm_models SET verified_at=NULL,capability_source='unknown',vision_capability='unknown',text_capability='unknown' WHERE connection_id=?").run(connectionId);
    this.schedule();
    return this.publicConnection(this.row(connectionId));
  }
  deleteConnection(id: string) {
    this.row(id);
    for (const r of this.db.prepare("SELECT id FROM llm_jobs WHERE connection_id=? AND status IN ('queued','running')").all(id) as Row[]) this.cancelJob(r.id);
    for (const active of this.activeChats.values()) if (active.connectionId === id) active.controller.abort(new LlmError(409, 'LLM 服务已删除，回复中断'));
    this.db.prepare('DELETE FROM llm_models WHERE connection_id=?').run(id);
    this.db.prepare('DELETE FROM llm_connections WHERE id=?').run(id);
    const settings = this.preferences();
    for (const purpose of purposes) if (settings[purpose]?.connectionId === id) settings[purpose] = null;
    this.setPreferences(settings);
    return { ok: true };
  }
  addModel(id: string, body: Row) {
    this.row(id); const modelId = String(body.id ?? body.modelId ?? '').trim();
    if (!modelId || modelId.length > 300) throw new LlmError(400, '请填写有效的模型 ID');
    this.db.prepare(`INSERT INTO llm_models (connection_id,model_id,text_capability,vision_capability,capability_source,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(connection_id,model_id) DO UPDATE SET text_capability=excluded.text_capability,vision_capability=excluded.vision_capability,capability_source=excluded.capability_source,verified_at=NULL,updated_at=excluded.updated_at`)
      .run(id, modelId, capability(body.text ?? 'supported'), capability(body.vision), 'manual', stamp());
    return this.models(id);
  }
  removeModel(id: string, modelId: string) {
    this.row(id); this.db.prepare('DELETE FROM llm_models WHERE connection_id=? AND model_id=?').run(id, modelId);
    const prefs = this.preferences();
    for (const purpose of purposes) if (prefs[purpose]?.connectionId === id && prefs[purpose]?.modelId === modelId) prefs[purpose] = null;
    this.setPreferences(prefs); return { ok: true };
  }
  preferences(): LlmPreferences {
    const row = this.db.prepare("SELECT value FROM llm_preferences WHERE key='defaults'").get() as Row | undefined;
    return { text: null, vision: null, translate: null, optimize: null, generate: null, concurrency: 2, ...json(row?.value, {}) };
  }
  setPreferences(body: Row) {
    const previous = this.preferences();
    const next = { ...previous, concurrency: body.concurrency === undefined ? previous.concurrency : body.concurrency };
    for (const purpose of purposes) {
      const item = body[purpose] === undefined ? previous[purpose] : body[purpose];
      if (item === null) { next[purpose] = null; continue; }
      if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.connectionId !== 'string' || !item.connectionId || typeof item.modelId !== 'string' || !item.modelId || Object.keys(item).some(key => !['connectionId', 'modelId'].includes(key))) throw new LlmError(400, '默认模型绑定须只包含有效的服务与模型 ID');
      const connection = this.row(String(item.connectionId));
      const model = this.models(connection.id).find(m => m.id === item.modelId);
      if (!model) throw new LlmError(400, '默认模型须先添加到服务模型列表');
      if ((purpose === 'vision' ? model.vision : model.text) === 'unsupported') throw new LlmError(400, purpose === 'vision' ? '该模型不支持图片输入' : '该模型不支持文本输入');
      next[purpose] = { connectionId: item.connectionId, modelId: item.modelId };
    }
    if (!Number.isInteger(next.concurrency) || next.concurrency < 1 || next.concurrency > 16) throw new LlmError(400, 'LLM 全局并发须为 1–16');
    this.db.prepare("INSERT INTO llm_preferences(key,value) VALUES ('defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(next));
    this.schedule(); return next;
  }
  private cleanError(error: unknown, secret = '') {
    let message = error instanceof Error ? error.message : 'LLM 请求失败';
    if (secret) message = message.split(secret).join('••••');
    return message.replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, '[图片数据]').replace(/[A-Za-z0-9+/=]{100,}/g, '[数据已隐藏]').slice(0, 500);
  }
  private async request(connection: Row, route: 'chat' | 'models' | 'show', body?: unknown, signal?: AbortSignal) {
    this.assertCredentials(connection);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('LLM 请求超时')), connection.timeout * 1000);
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (connection.api_key) headers.Authorization = `Bearer ${connection.api_key}`;
    try {
      const response = await this.fetcher(llmEndpoint(connection, route), { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal }, { useProxy: Boolean(connection.use_proxy), attempts: 1, label: 'LLM' });
      const raw = await response.text(); let result: any;
      try { result = JSON.parse(raw); } catch { throw new LlmError(response.ok ? 502 : response.status, `LLM 接口返回非 JSON 响应（HTTP ${response.status}）`); }
      if (!response.ok || result.error) {
        const reasons: Record<number, string> = { 401: 'LLM 鉴权失败，请检查密钥', 403: 'LLM 服务拒绝访问', 404: 'LLM 接口或模型不存在', 429: 'LLM 请求限流，请稍后重试' };
        const detail = this.cleanError(new Error(String(result.error?.message ?? result.error ?? result.message ?? '')), connection.api_key);
        throw new LlmError(response.ok ? 502 : response.status, (reasons[response.status] || `LLM 请求失败（HTTP ${response.status}）`) + (detail ? `：${detail}` : ''));
      }
      return result;
    } catch (error) {
      if (controller.signal.aborted) throw new LlmError(408, signal?.aborted ? 'LLM 请求已取消' : 'LLM 请求超时');
      if (error instanceof LlmError) throw error;
      throw new LlmError(502, this.cleanError(error, connection.api_key));
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
  }
  async discover(id: string) {
    const connection = this.row(id); const data = await this.request(connection, 'models');
    const entries: any[] = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    if (!entries.length) throw new LlmError(400, '接口未返回模型；可手动填写模型 ID，原有模型列表已保留');
    for (const entry of entries.slice(0, 2000)) {
      const modelId = String(entry.id ?? entry.name ?? entry.model ?? '').trim(); if (!modelId) continue;
      let modalities = entry.input_modalities;
      let text: LlmCapability = Array.isArray(modalities) ? modalities.includes('text') ? 'supported' : 'unsupported' : 'unknown';
      let vision: LlmCapability = Array.isArray(modalities) ? modalities.includes('image') ? 'supported' : 'unsupported' : 'unknown';
      if (connection.protocol === 'ollama' && entries.indexOf(entry) < 50) {
        try { const details = await this.request(connection, 'show', { model: modelId }); if (Array.isArray(details.capabilities)) { vision = details.capabilities.includes('vision') ? 'supported' : 'unsupported'; text = details.capabilities.includes('completion') ? 'supported' : 'unknown'; } } catch { /* Missing capability information does not discard a discovered model. */ }
      }
      this.db.prepare(`INSERT INTO llm_models(connection_id,model_id,text_capability,vision_capability,capability_source,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(connection_id,model_id) DO UPDATE SET text_capability=CASE WHEN llm_models.capability_source IN ('manual','tested') AND llm_models.text_capability!='unknown' THEN llm_models.text_capability ELSE excluded.text_capability END,
        vision_capability=CASE WHEN llm_models.capability_source IN ('manual','tested') AND llm_models.vision_capability!='unknown' THEN llm_models.vision_capability ELSE excluded.vision_capability END,
        capability_source=CASE WHEN llm_models.capability_source IN ('manual','tested') THEN llm_models.capability_source ELSE excluded.capability_source END,updated_at=excluded.updated_at`)
        .run(id, modelId, text, vision, text === 'unknown' && vision === 'unknown' ? 'unknown' : 'discovered', stamp());
    }
    return { items: this.models(id) };
  }
  private async imageSnapshot(source: LlmImageSource) {
    let buffer: Buffer;
    if (source.dataUrl) {
      const match = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(source.dataUrl);
      if (!match || match[1]!.length > maxImageBytes * 1.4) throw new LlmError(400, '请提供 20 MB 以内的 PNG、JPEG、WebP 或 GIF 图片');
      buffer = Buffer.from(match[1]!, 'base64');
    } else {
      if (!this.readImage) throw new LlmError(400, '当前未接入图片读取，请上传图片后反推');
      buffer = (await this.readImage(source)).buffer;
    }
    if (!buffer.length || buffer.length > maxImageBytes) throw new LlmError(400, '图片为空或超过 20 MB');
    let normalized: Buffer, meta: sharp.Metadata, info: sharp.OutputInfo;
    try {
      meta = await sharp(buffer, { failOn: 'error', limitInputPixels: 64000000 }).metadata();
      if (!['png', 'jpeg', 'webp', 'gif'].includes(meta.format || '')) throw new Error('unsupported format');
      const output = await sharp(buffer, { failOn: 'error', limitInputPixels: 64000000 }).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      normalized = output.data; info = output.info;
    } catch { throw new LlmError(400, '图片格式无效或像素过大，请使用 PNG、JPEG、WebP 或 GIF'); }
    if (normalized.length > 12 * 1024 * 1024) throw new LlmError(400, '缩放后的图片仍超过 12 MB，请使用更小的图片');
    const filename = hash(normalized) + '.png', full = path.join(this.mediaDir, filename);
    if (!fs.existsSync(full)) fs.writeFileSync(full, normalized);
    return { file: filename, mime: 'image/png', bytes: normalized.length, width: info.width, height: info.height, originalWidth: meta.width ?? 0, originalHeight: meta.height ?? 0, resized: (meta.width ?? 0) > 2048 || (meta.height ?? 0) > 2048 };
  }
  async createJob(body: Row) {
    const operation = String(body.operation); if (!operations.has(operation)) throw new LlmError(400, '不支持的 LLM 操作');
    const defaults = this.preferences();
    const preference = operation === 'reverse' ? defaults.vision : defaults[operation as 'translate' | 'optimize' | 'generate'] ?? defaults.text;
    const connectionId = String(body.connectionId || preference?.connectionId || '');
    const modelId = String(body.modelId || preference?.modelId || '').trim();
    if (!connectionId || !modelId) throw new LlmError(400, operation === 'reverse' ? '请在设置中配置默认视觉模型，或选择一个视觉模型' : '请在设置中配置默认文本模型，或选择一个模型');
    const connection = this.row(connectionId); if (!connection.enabled) throw new LlmError(400, '所选 LLM 服务已停用');
    this.assertCredentials(connection);
    const model = this.models(connectionId).find(m => m.id === modelId); if (!model) throw new LlmError(400, '模型未添加到该 LLM 服务');
    if ((operation === 'reverse' ? model.vision : model.text) === 'unsupported') throw new LlmError(400, operation === 'reverse' ? '该模型不支持图片输入，请选择视觉模型' : '该模型不支持文本输入');
    let text = String(body.text ?? '').trim();
    const promptId = body.promptId ? String(body.promptId) : null;
    if (operation === 'translate' && promptId) {
      const prompt = this.db.prepare('SELECT content FROM prompts WHERE id=?').get(promptId) as Row | undefined;
      if (!prompt) throw new LlmError(404, '提示词不存在'); text = prompt.content;
    }
    if (['optimize', 'translate'].includes(operation) && !text) throw new LlmError(400, '请先填写提示词');
    const requirements = String(body.requirements ?? '').trim();
    if (text.length > 50000 || requirements.length > 20000) throw new LlmError(400, '提示词或补充要求过长');
    const count = Number(body.count ?? 1); if (!Number.isInteger(count) || count < 1 || count > 5) throw new LlmError(400, '候选数量须为 1–5');
    const input: Row = { operation, text, promptId, language: body.language === 'en' || body.language === 'bilingual' ? body.language : 'zh', requirements,
      style: String(body.style ?? '').slice(0, 1000), category: String(body.category ?? '').slice(0, 200), focus: String(body.focus ?? '').slice(0, 200), random: Boolean(body.random), count,
      endpoint: llmEndpoint(connection, 'chat'), protocol: connection.protocol };
    if (operation === 'reverse') input.imageSnapshot = await this.imageSnapshot(body.image ?? {});
    return this.insertJob(connectionId, modelId, input);
  }
  private insertJob(connectionId: string, modelId: string, input: Row, retryOf: string | null = null) {
    const id = uid('lj_'); this.db.prepare('INSERT INTO llm_jobs(id,status,operation,connection_id,model_id,input,retry_of,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, 'queued', input.operation, connectionId, modelId, JSON.stringify(input), retryOf, stamp());
    this.emit(id); this.schedule(); return this.job(id);
  }
  job(id: string) {
    const row = this.db.prepare('SELECT * FROM llm_jobs WHERE id=?').get(id) as Row | undefined;
    if (!row) throw new LlmError(404, 'LLM 任务不存在');
    const input = json<Row>(row.input, {});
    return { id: row.id, status: row.status, operation: row.operation, connectionId: row.connection_id, modelId: row.model_id, input,
      result: row.result, error: row.error, retryOf: row.retry_of, createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at };
  }
  listJobs(limit = 30) { return (this.db.prepare('SELECT id FROM llm_jobs ORDER BY created_at DESC,id DESC LIMIT ?').all(Math.max(1, Math.min(200, limit))) as Row[]).map(r => this.job(r.id)); }
  imageFile(id: string) {
    const snapshot = this.job(id).input.imageSnapshot;
    if (!snapshot || !/^[a-f0-9]{64}\.png$/.test(String(snapshot.file))) throw new LlmError(404, '该任务没有图片输入');
    const file = path.join(this.mediaDir, snapshot.file);
    if (!fs.existsSync(file)) throw new LlmError(404, '图片输入快照不存在');
    return file;
  }
  private emit(id: string) { this.broadcast('llm-job', this.job(id)); }
  cancelJob(id: string) {
    const job = this.job(id); if (!['queued', 'running'].includes(job.status)) return job;
    this.db.prepare("UPDATE llm_jobs SET status='canceled',error='已取消',finished_at=? WHERE id=?").run(stamp(), id);
    this.running.get(id)?.controller.abort(); this.emit(id); return this.job(id);
  }
  retryJob(id: string) {
    const job = this.job(id); if (!['failed', 'canceled'].includes(job.status)) throw new LlmError(400, '只有失败或已取消的任务可以重试');
    const connection = this.row(job.connectionId); if (!connection.enabled) throw new LlmError(400, 'LLM 服务已停用');
    this.assertCredentials(connection);
    const model = this.models(connection.id).find(item => item.id === job.modelId);
    if (!model) throw new LlmError(400, '原任务模型已移除，请添加模型后重试');
    if ((job.operation === 'reverse' ? model.vision : model.text) === 'unsupported') throw new LlmError(400, '模型不支持该任务的输入类型');
    const input = { ...job.input, endpoint: llmEndpoint(connection, 'chat'), protocol: connection.protocol };
    return this.insertJob(job.connectionId, job.modelId, input, id);
  }
  private assertCredentials(connection: Row) {
    if (!connection.api_key && !connection.allow_no_key) throw new LlmError(400, '该服务尚未配置 API 密钥；无鉴权服务请在连接设置中明确开启「允许无密钥调用」');
  }
  translations(promptId: string) {
    const prompt = this.db.prepare('SELECT content FROM prompts WHERE id=?').get(promptId) as Row | undefined;
    if (!prompt) throw new LlmError(404, '提示词不存在');
    return (this.db.prepare('SELECT * FROM prompt_localizations WHERE prompt_id=?').all(promptId) as Row[]).map(r => ({ language: r.language, content: r.content, stale: r.original_hash !== hash(prompt.content), modelId: r.model_id, connectionId: r.connection_id, updatedAt: r.updated_at }));
  }
  private schedule() {
    if (!this.enabled || this.scheduled) return;
    this.scheduled = true; queueMicrotask(() => { this.scheduled = false; this.tick(); });
  }
  private tick() {
    const max = this.preferences().concurrency;
    for (const job of this.db.prepare("SELECT * FROM llm_jobs WHERE status='queued' ORDER BY created_at,rowid").all() as Row[]) {
      if (this.running.size >= max) break;
      let connection: Row;
      try { connection = this.row(job.connection_id); } catch { this.fail(job.id, 'LLM 服务已删除'); continue; }
      if (!connection.enabled) { this.fail(job.id, 'LLM 服务已停用'); continue; }
      const model = this.models(connection.id).find(item => item.id === job.model_id);
      if (!model) { this.fail(job.id, '所选模型已移除，请添加模型后重试'); continue; }
      if ((job.operation === 'reverse' ? model.vision : model.text) === 'unsupported') { this.fail(job.id, '所选模型不支持该任务的输入类型'); continue; }
      if ([...this.running.values()].filter(r => r.connectionId === connection.id).length >= connection.concurrency) continue;
      this.start(job, connection);
    }
  }
  private fail(id: string, message: string) { this.db.prepare("UPDATE llm_jobs SET status='failed',error=?,finished_at=? WHERE id=?").run(message, stamp(), id); this.emit(id); }
  private start(row: Row, connection: Row) {
    const controller = new AbortController(); this.running.set(row.id, { controller, connectionId: connection.id });
    this.db.prepare("UPDATE llm_jobs SET status='running',started_at=? WHERE id=?").run(stamp(), row.id); this.emit(row.id);
    void (async () => {
      try {
        const input = json<Row>(row.input, {});
        if (input.endpoint !== llmEndpoint(connection, 'chat') || input.protocol !== connection.protocol) throw new LlmError(400, 'LLM 服务地址或协议已修改，请检查后重试');
        const content = await this.chat(connection, row.model_id, input, controller.signal);
        if (controller.signal.aborted || this.job(row.id).status === 'canceled') return;
        this.db.prepare("UPDATE llm_jobs SET status='succeeded',result=?,error='',finished_at=? WHERE id=?").run(content, stamp(), row.id);
        const prompt = input.operation === 'translate' && input.promptId ? this.db.prepare('SELECT content FROM prompts WHERE id=?').get(input.promptId) as Row | undefined : undefined;
        const existingTranslation = prompt ? this.db.prepare("SELECT original_hash FROM prompt_localizations WHERE prompt_id=? AND language='zh'").get(input.promptId) as Row | undefined : undefined;
        // An old input may still finish, but must not replace a translation already made for the current original.
        if (prompt && (hash(prompt.content) === hash(input.text) || existingTranslation?.original_hash !== hash(prompt.content))) {
          this.db.prepare('INSERT INTO prompt_localizations(prompt_id,language,original_hash,content,connection_id,model_id,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(prompt_id,language) DO UPDATE SET original_hash=excluded.original_hash,content=excluded.content,connection_id=excluded.connection_id,model_id=excluded.model_id,updated_at=excluded.updated_at')
            .run(input.promptId, 'zh', hash(input.text), content, connection.id, row.model_id, stamp());
        }
        let currentConnection: Row | undefined;
        try { currentConnection = this.row(connection.id); } catch { /* The completed result remains associated with its original service snapshot. */ }
        if (currentConnection && llmEndpoint(currentConnection, 'chat') === input.endpoint && currentConnection.protocol === input.protocol && currentConnection.api_key === connection.api_key) {
          this.db.prepare(`UPDATE llm_models SET ${input.operation === 'reverse' ? "vision_capability='supported'" : "text_capability='supported'"},capability_source='tested',verified_at=?,updated_at=? WHERE connection_id=? AND model_id=?`).run(stamp(), stamp(), connection.id, row.model_id);
        }
        this.emit(row.id);
      } catch (error) { if (!controller.signal.aborted && this.job(row.id).status !== 'canceled') this.fail(row.id, this.cleanError(error, connection.api_key)); }
      finally { this.running.delete(row.id); this.schedule(); }
    })();
  }
  private async chat(connection: Row, modelId: string, input: Row, signal?: AbortSignal) {
    const instructions = instruction(input); const user: Row = { role: 'user', content: instructions.user };
    if (input.imageSnapshot) {
      const file = String(input.imageSnapshot.file);
      if (!/^[a-f0-9]{64}\.png$/.test(file)) throw new LlmError(400, '图片输入快照无效');
      const buffer = fs.readFileSync(path.join(this.mediaDir, file));
      if (connection.protocol === 'ollama') user.images = [buffer.toString('base64')];
      else user.content = [{ type: 'text', text: instructions.user }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + buffer.toString('base64') } }];
    }
    const body: Row = { model: modelId, messages: [{ role: 'system', content: instructions.system }, user], stream: false };
    const response = await this.request(connection, 'chat', body, signal);
    const raw = connection.protocol === 'ollama' ? response.message?.content : response.choices?.[0]?.message?.content;
    const result = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map(part => part.text ?? '').join('') : '';
    if (!result.trim()) throw new LlmError(502, 'LLM 未返回文本内容，请检查模型是否支持对话');
    return result.trim();
  }
  /* ------------------------------ AI 对话 ------------------------------ */
  private chatTitleFrom(content: string) {
    const clean = content.replace(/\s+/g, ' ').trim();
    if (!clean) return CHAT_TITLE_DEFAULT;
    return clean.length > 24 ? clean.slice(0, 24) + '…' : clean;
  }
  private chatImages(raw: unknown): Row[] {
    const list = Array.isArray(raw) ? raw : json<unknown[]>(raw, []);
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const value = item as Row;
      const file = String(value.file ?? '');
      if (!/^[a-f0-9]{64}\.png$/.test(file)) return [];
      return [{ file, name: String(value.name ?? '图片').slice(0, 120), width: Number(value.width) || 0, height: Number(value.height) || 0 }];
    });
  }
  private chatSummary(row: Row) {
    const connection = this.db.prepare('SELECT name FROM llm_connections WHERE id=?').get(row.connection_id) as Row | undefined;
    const last = this.db.prepare("SELECT content,images FROM chat_messages WHERE conversation_id=? AND (content!='' OR images NOT IN ('','[]')) ORDER BY rowid DESC LIMIT 1").get(row.id) as Row | undefined;
    const generating = Boolean(this.db.prepare("SELECT 1 AS busy FROM chat_messages WHERE conversation_id=? AND status='generating' LIMIT 1").get(row.id));
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id=?').get(row.id) as Row;
    const lastText = String(last?.content ?? '').replace(/[#*`>\-\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const preview = lastText ? lastText.slice(0, 80) : (last && this.chatImages(last.images).length ? '发送了图片' : '');
    return {
      id: row.id, title: row.title, connectionId: row.connection_id, connectionName: connection?.name ?? '', modelId: row.model_id,
      preview, messageCount: Number(count?.n ?? 0), generating, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  private chatMessage(row: Row) {
    return { id: row.id, role: row.role, content: row.content, images: this.chatImages(row.images), status: row.status, error: row.error, createdAt: row.created_at };
  }
  private chatModelMessage(protocol: string, role: string, text: string, images: Row[] = []): Row {
    if (!images.length) return { role, content: text };
    const files = images.map((image) => {
      const file = String(image.file ?? '');
      if (!/^[a-f0-9]{64}\.png$/.test(file)) throw new LlmError(400, '图片快照无效，请重新上传');
      const full = path.join(this.mediaDir, file);
      if (!fs.existsSync(full)) throw new LlmError(400, '图片快照已丢失，请重新上传');
      return fs.readFileSync(full);
    });
    if (protocol === 'ollama') return { role, content: text, images: files.map(buffer => buffer.toString('base64')) };
    const content: Row[] = [];
    if (text) content.push({ type: 'text', text });
    for (const buffer of files) content.push({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + buffer.toString('base64') } });
    return { role, content };
  }
  chatImageFile(file: string) {
    if (!/^[a-f0-9]{64}\.png$/.test(file)) throw new LlmError(404, '图片不存在');
    const full = path.join(this.mediaDir, file);
    if (!fs.existsSync(full)) throw new LlmError(404, '图片不存在');
    return full;
  }
  private conversationRow(id: string) {
    const row = this.db.prepare('SELECT * FROM chat_conversations WHERE id=?').get(id) as Row | undefined;
    if (!row) throw new LlmError(404, '对话不存在或已删除');
    return row;
  }
  private validateChatTarget(connectionId: string, modelId: string) {
    const connection = this.row(connectionId);
    if (!connection.enabled) throw new LlmError(400, '所选 LLM 服务已停用');
    const model = this.models(connectionId).find(m => m.id === modelId);
    if (!model) throw new LlmError(400, '模型未添加到该 LLM 服务');
    if (model.text === 'unsupported') throw new LlmError(400, '该模型不支持文本对话，请选择其他模型');
    return { connection, model };
  }
  private defaultChatBinding(): LlmModelBinding {
    const prefs = this.preferences();
    if (prefs.text) {
      try { this.validateChatTarget(prefs.text.connectionId, prefs.text.modelId); return { connectionId: prefs.text.connectionId, modelId: prefs.text.modelId }; } catch { /* 默认模型已不可用时尝试其他已启用服务 */ }
    }
    for (const row of this.db.prepare('SELECT * FROM llm_connections WHERE enabled=1 ORDER BY created_at,id').all() as Row[]) {
      const model = this.models(row.id).find(m => m.text !== 'unsupported');
      if (model) return { connectionId: row.id, modelId: model.id };
    }
    throw new LlmError(400, '尚未配置可用的文本模型，请先到 设置 → LLM 服务 添加服务与模型');
  }
  listConversations() {
    const rows = this.db.prepare('SELECT * FROM chat_conversations ORDER BY updated_at DESC, rowid DESC').all() as Row[];
    return rows.map(row => this.chatSummary(row));
  }
  createConversation(body: Row) {
    const hasConnection = body.connectionId !== undefined && body.connectionId !== null && String(body.connectionId).trim() !== '';
    const hasModel = body.modelId !== undefined && body.modelId !== null && String(body.modelId).trim() !== '';
    let connectionId: string, modelId: string;
    if (hasConnection || hasModel) {
      if (!hasConnection || !hasModel) throw new LlmError(400, '请同时指定 LLM 服务与模型');
      connectionId = String(body.connectionId).trim(); modelId = String(body.modelId).trim();
      this.validateChatTarget(connectionId, modelId);
    } else {
      const binding = this.defaultChatBinding(); connectionId = binding.connectionId; modelId = binding.modelId;
    }
    const title = String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || CHAT_TITLE_DEFAULT;
    const id = uid('chat_'), now = stamp();
    this.db.prepare('INSERT INTO chat_conversations(id,title,connection_id,model_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, title, connectionId, modelId, now, now);
    return this.chatSummary(this.conversationRow(id));
  }
  getConversation(id: string) {
    const row = this.conversationRow(id);
    const messages = (this.db.prepare('SELECT * FROM chat_messages WHERE conversation_id=? ORDER BY rowid').all(id) as Row[]).map(m => this.chatMessage(m));
    return { ...this.chatSummary(row), messages };
  }
  updateConversation(id: string, body: Row) {
    const row = this.conversationRow(id);
    let title = row.title as string;
    if (body.title !== undefined) {
      title = String(body.title).replace(/\s+/g, ' ').trim();
      if (!title) throw new LlmError(400, '对话标题不能为空');
      if (title.length > 80) throw new LlmError(400, '对话标题不能超过 80 个字符');
    }
    let connectionId = row.connection_id as string, modelId = row.model_id as string;
    if (body.connectionId !== undefined || body.modelId !== undefined) {
      connectionId = String(body.connectionId ?? row.connection_id).trim();
      modelId = String(body.modelId ?? row.model_id).trim();
      this.validateChatTarget(connectionId, modelId);
    }
    this.db.prepare('UPDATE chat_conversations SET title=?,connection_id=?,model_id=? WHERE id=?').run(title, connectionId, modelId, id);
    return this.chatSummary(this.conversationRow(id));
  }
  deleteConversation(id: string) {
    this.conversationRow(id);
    const active = this.activeChats.get(id);
    if (active) active.controller.abort(new LlmError(499, '对话已删除'));
    this.db.prepare('DELETE FROM chat_messages WHERE conversation_id=?').run(id);
    this.db.prepare('DELETE FROM chat_conversations WHERE id=?').run(id);
    return { ok: true };
  }
  private markChatModelAvailable(connection: Row, modelId: string) {
    try {
      const current = this.row(connection.id);
      if (current.api_key !== connection.api_key || llmEndpoint(current, 'chat') !== llmEndpoint(connection, 'chat')) return;
      this.db.prepare("UPDATE llm_models SET text_capability='supported',capability_source='tested',verified_at=?,updated_at=? WHERE connection_id=? AND model_id=?").run(stamp(), stamp(), connection.id, modelId);
    } catch { /* 服务已被修改或删除时，已完成的回复仍然保留 */ }
  }
  private async streamChatCompletion(connection: Row, modelId: string, messages: Row[], signal: AbortSignal, onDelta: (text: string) => void) {
    this.assertCredentials(connection);
    const protocol = String(connection.protocol);
    const controller = new AbortController();
    const abortFromOuter = () => controller.abort(signal.reason);
    if (signal.aborted) abortFromOuter(); else signal.addEventListener('abort', abortFromOuter, { once: true });
    const timeoutMs = Math.max(1, Number(connection.timeout) || 120) * 1000;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timedOut = true; controller.abort(new Error('LLM 请求超时')); }, timeoutMs);
    };
    arm();
    let full = '';
    const pieceOf = (value: unknown): string => {
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) return value.map(part => typeof part === 'string' ? part : String((part as Row | null)?.text ?? '')).join('');
      return '';
    };
    const pushPiece = (value: unknown) => {
      const piece = pieceOf(value);
      if (!piece) return;
      full += piece; arm(); onDelta(piece);
    };
    const consume = (payload: string) => {
      const trimmed = payload.trim();
      if (!trimmed || trimmed === '[DONE]') return;
      let obj: any;
      try { obj = JSON.parse(trimmed); } catch { return; }
      if (obj?.error) throw new LlmError(502, this.cleanError(new Error(String(obj.error?.message ?? obj.error)), connection.api_key));
      if (protocol === 'ollama') { pushPiece(obj?.message?.content ?? obj?.response); return; }
      const choice = obj?.choices?.[0];
      pushPiece(choice?.delta?.content ?? choice?.message?.content ?? choice?.text);
    };
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream', 'Content-Type': 'application/json' };
      if (connection.api_key) headers.Authorization = `Bearer ${connection.api_key}`;
      const response = await this.fetcher(llmEndpoint(connection, 'chat'), { method: 'POST', headers, body: JSON.stringify({ model: modelId, messages, stream: true }), signal: controller.signal }, { useProxy: Boolean(connection.use_proxy), attempts: 1, label: 'LLM' });
      if (!response.ok) {
        const raw = await response.text(); let detail = '';
        try { const result = JSON.parse(raw); detail = String(result?.error?.message ?? result?.error ?? result?.message ?? ''); } catch { detail = raw.slice(0, 300); }
        const reasons: Record<number, string> = { 401: 'LLM 鉴权失败，请检查密钥', 403: 'LLM 服务拒绝访问', 404: 'LLM 接口或模型不存在', 429: 'LLM 请求限流，请稍后重试' };
        throw new LlmError(response.status, (reasons[response.status] || `LLM 请求失败（HTTP ${response.status}）`) + (detail ? `：${this.cleanError(new Error(detail), connection.api_key)}` : ''));
      }
      const type = String(response.headers.get('content-type') || '').toLowerCase();
      if (!response.body || type.includes('application/json')) {
        const raw = await response.text();
        let result: any;
        try { result = JSON.parse(raw); } catch { throw new LlmError(502, `LLM 接口返回非 JSON 响应（HTTP ${response.status}）`); }
        consume(JSON.stringify(result));
        if (!full.trim()) throw new LlmError(502, 'LLM 未返回文本内容，请检查模型是否支持对话');
        return full;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const processLine = (rawLine: string) => {
        const trimmed = rawLine.replace(/\r$/, '').trim();
        if (!trimmed) return;
        if (trimmed.startsWith('data:')) consume(trimmed.slice(5));
        else if (trimmed.startsWith('{')) consume(trimmed);
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = -1;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1); processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) processLine(buffer);
      if (!full.trim()) throw new LlmError(502, 'LLM 未返回文本内容，请检查模型是否支持对话');
      return full;
    } catch (error) {
      if (controller.signal.aborted) {
        if (signal.aborted) throw new LlmError(499, signal.reason instanceof Error ? signal.reason.message : '回复已中断');
        if (timedOut) throw new LlmError(408, 'LLM 请求超时');
        throw new LlmError(408, 'LLM 请求已取消');
      }
      if (error instanceof LlmError) throw error;
      throw new LlmError(502, this.cleanError(error, connection.api_key));
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', abortFromOuter);
    }
  }
  async sendChatMessage(id: string, body: Row, res: ExpressResponse) {
    const conv = this.conversationRow(id);
    if (this.activeChats.has(id)) throw new LlmError(409, '该对话正在回复中，请稍候');
    const rawImages: unknown[] = body.images === undefined || body.images === null ? [] : body.images;
    if (!Array.isArray(rawImages)) throw new LlmError(400, '图片参数格式错误');
    if (rawImages.length > CHAT_IMAGES_MAX) throw new LlmError(400, `每条消息最多添加 ${CHAT_IMAGES_MAX} 张图片`);
    const content = String(body.content ?? '').trim();
    if (!content && !rawImages.length) throw new LlmError(400, '请输入消息内容或添加图片');
    if (content.length > CHAT_MESSAGE_MAX) throw new LlmError(400, `消息过长（最多 ${CHAT_MESSAGE_MAX} 字）`);
    const { connection, model } = this.validateChatTarget(conv.connection_id, conv.model_id);
    if (rawImages.length && model.vision === 'unsupported') throw new LlmError(400, '当前模型不支持图片输入，请切换支持视觉的模型');
    this.assertCredentials(connection);

    // 图片在发送前统一归一化为最长边 2048 的 PNG 快照，会话消息只保存快照文件名与展示名。
    const imageSnapshots: Row[] = [];
    for (const item of rawImages) {
      const source = typeof item === 'string' ? { dataUrl: item } : (item && typeof item === 'object' ? item as Row : null);
      const dataUrl = String(source?.dataUrl ?? '');
      if (!dataUrl) throw new LlmError(400, '图片数据不完整，请重新选择图片');
      const snapshot = await this.imageSnapshot({ dataUrl });
      const name = String(source?.name ?? '图片').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || '图片';
      imageSnapshots.push({ file: snapshot.file, name, width: snapshot.width, height: snapshot.height });
    }
    if (imageSnapshots.length && this.activeChats.has(id)) throw new LlmError(409, '该对话正在回复中，请稍候');

    const rows = this.db.prepare('SELECT role,content,status,images FROM chat_messages WHERE conversation_id=? ORDER BY rowid').all(id) as Row[];
    const history: Row[] = [];
    let budget = CHAT_HISTORY_CHARS;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const r = rows[i]!;
      if (r.status !== 'done') continue;
      const text = String(r.content ?? '').trim();
      const images = this.chatImages(r.images);
      if (!text && !images.length) continue;
      if (history.length >= CHAT_HISTORY_LIMIT || text.length > budget) break;
      history.unshift({ role: r.role === 'assistant' ? 'assistant' : 'user', content: text, images });
      budget -= text.length;
    }
    const protocol = String(connection.protocol);
    const remainingHistoryImages = Math.max(0, CHAT_HISTORY_IMAGE_LIMIT - imageSnapshots.length);
    const historyImageCounts = new Array<number>(history.length).fill(0);
    let imageBudget = remainingHistoryImages;
    for (let i = history.length - 1; i >= 0 && imageBudget > 0; i -= 1) {
      const images = history[i]!.images as Row[];
      const take = Math.min(images.length, imageBudget);
      historyImageCounts[i] = take;
      imageBudget -= take;
    }
    const modelMessages: Row[] = [{ role: 'system', content: CHAT_SYSTEM_PROMPT }];
    for (let i = 0; i < history.length; i += 1) {
      const entry = history[i]!;
      const images = (entry.images as Row[]).slice(0, historyImageCounts[i]!);
      const text = String(entry.content || '') || (images.length ? CHAT_IMAGE_DEFAULT_PROMPT : '');
      if (!text && !images.length) continue;
      modelMessages.push(this.chatModelMessage(protocol, String(entry.role), text, images));
    }
    const userText = content || (imageSnapshots.length ? CHAT_IMAGE_DEFAULT_PROMPT : '');
    modelMessages.push(this.chatModelMessage(protocol, 'user', userText, imageSnapshots));

    const now = stamp();
    const userId = uid('cm_'), assistantId = uid('cm_');
    const nextTitle = conv.title === CHAT_TITLE_DEFAULT || !String(conv.title).trim() ? (content ? this.chatTitleFrom(content) : CHAT_IMAGE_TITLE) : conv.title;
    const imagesJson = JSON.stringify(imageSnapshots);
    this.db.prepare('INSERT INTO chat_messages(id,conversation_id,role,content,images,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(userId, id, 'user', content, imagesJson, 'done', '', now, now);
    this.db.prepare('INSERT INTO chat_messages(id,conversation_id,role,content,images,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(assistantId, id, 'assistant', '', '[]', 'generating', '', now, now);
    this.db.prepare('UPDATE chat_conversations SET title=?,updated_at=? WHERE id=?').run(nextTitle, now, id);
    const userMessage = { id: userId, role: 'user', content, images: imageSnapshots, status: 'done', error: '', createdAt: now };
    const assistantMessage = { id: assistantId, role: 'assistant', content: '', images: [], status: 'generating', error: '', createdAt: now };

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const controller = new AbortController();
    this.activeChats.set(id, { controller, connectionId: connection.id });
    let clientGone = false;
    const onClose = () => {
      if (!res.writableEnded) { clientGone = true; controller.abort(new LlmError(499, '回复已中断')); }
    };
    res.on('close', onClose);
    const write = (event: string, data: unknown) => {
      if (clientGone || res.writableEnded) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { clientGone = true; }
    };
    const refreshSummary = (): Row | null => { try { return this.chatSummary(this.conversationRow(id)); } catch { return null; } };
    write('meta', { conversation: refreshSummary(), userMessage, assistantMessage });

    let full = '';
    let lastPersist = 0;
    const persist = (force = false) => {
      const t = Date.now();
      if (!force && t - lastPersist < 220) return;
      lastPersist = t;
      this.db.prepare('UPDATE chat_messages SET content=?,updated_at=? WHERE id=?').run(full, stamp(), assistantId);
    };
    let finalStatus: 'done' | 'failed' = 'done';
    let finalError = '';
    try {
      const text = await this.streamChatCompletion(connection, model.id, modelMessages, controller.signal, (chunk) => {
        full += chunk; persist(); write('delta', { text: chunk });
      });
      full = text;
      if (!full.trim()) throw new LlmError(502, 'LLM 未返回文本内容，请检查模型是否支持对话');
    } catch (error) {
      finalStatus = 'failed';
      if (controller.signal.aborted) {
        finalError = clientGone ? '回复已中断' : this.cleanError(controller.signal.reason, connection.api_key) || '回复已中断';
        if (this.activeChats.get(id)?.controller !== controller) finalError = '对话已取消';
      } else {
        finalError = this.cleanError(error, connection.api_key);
      }
      if (!finalError) finalError = '模型回复失败';
    }

    let summaryAfter: Row | null = null;
    try {
      const finished = stamp();
      this.db.prepare('UPDATE chat_messages SET content=?,status=?,error=?,updated_at=? WHERE id=?').run(full, finalStatus, finalStatus === 'failed' ? finalError : '', finished, assistantId);
      this.db.prepare('UPDATE chat_conversations SET updated_at=? WHERE id=?').run(finished, id);
      summaryAfter = refreshSummary();
    } catch { /* 对话可能在流式输出期间被删除 */ }
    const finalMessage = { id: assistantId, role: 'assistant', content: full, images: [], status: finalStatus, error: finalStatus === 'failed' ? finalError : '', createdAt: now };
    if (finalStatus === 'done') {
      this.markChatModelAvailable(connection, model.id);
      write('done', { conversation: summaryAfter, assistantMessage: finalMessage });
    } else {
      write('error', { conversation: summaryAfter, message: finalError, assistantMessage: finalMessage });
    }
    res.off('close', onClose);
    if (this.activeChats.get(id)?.controller === controller) this.activeChats.delete(id);
    if (!res.writableEnded) { try { res.end(); } catch { /* 连接已关闭 */ } }
  }
  async testModel(id: string, body: Row) {
    const modelId = String(body.modelId ?? '').trim(); if (!modelId) throw new LlmError(400, '请选择模型');
    const operation = body.image ? 'reverse' : 'optimize';
    return this.createJob({ connectionId: id, modelId, operation, text: '一朵白色花，柔和自然光', requirements: '用于连接测试，简短输出', image: body.image });
  }
  startQueue() { this.enabled = true; this.schedule(); }
  refresh() { this.schedule(); }
  dispose() { this.enabled = false; for (const id of this.running.keys()) this.cancelJob(id); for (const active of this.activeChats.values()) active.controller.abort(new LlmError(499, '服务已停止')); }
}

export function registerLlm(app: Express, options: LlmOptions) {
  const service = new LlmService(options);
  const wrap = (fn: (req: Request, res: ExpressResponse) => unknown | Promise<unknown>) => (req: Request, res: ExpressResponse, next: NextFunction) => {
    Promise.resolve().then(() => fn(req, res)).catch(error => { if (error instanceof LlmError) { res.status(error.status).json({ error: { message: error.message } }); return; } next(error); });
  };
  app.get('/api/llm/connections', wrap((_req, res) => res.json({ items: service.listConnections(), preferences: service.preferences(), presets: LLM_PRESETS })));
  app.post('/api/llm/connections', wrap((req, res) => res.json({ item: service.saveConnection(req.body ?? {}) })));
  app.patch('/api/llm/connections/:id', wrap((req, res) => res.json({ item: service.saveConnection(req.body ?? {}, String(req.params.id)) })));
  app.delete('/api/llm/connections/:id', wrap((req, res) => res.json(service.deleteConnection(String(req.params.id)))));
  app.post('/api/llm/connections/:id/discover', wrap(async (req, res) => res.json(await service.discover(String(req.params.id)))));
  app.post('/api/llm/connections/:id/models', wrap((req, res) => res.json({ items: service.addModel(String(req.params.id), req.body ?? {}) })));
  app.delete('/api/llm/connections/:id/models/:model', wrap((req, res) => res.json(service.removeModel(String(req.params.id), String(req.params.model)))));
  app.post('/api/llm/connections/:id/test', wrap(async (req, res) => res.json({ item: await service.testModel(String(req.params.id), req.body ?? {}) })));
  app.put('/api/llm/preferences', wrap((req, res) => res.json({ item: service.setPreferences(req.body ?? {}) })));
  app.get('/api/llm/jobs', wrap((req, res) => res.json({ items: service.listJobs(Number(req.query.limit) || 30) })));
  app.post('/api/llm/jobs', wrap(async (req, res) => res.json({ item: await service.createJob(req.body ?? {}) })));
  app.get('/api/llm/jobs/:id', wrap((req, res) => res.json({ item: service.job(String(req.params.id)) })));
  app.get('/api/llm/jobs/:id/image', wrap((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // imageFile only resolves a task-owned hash filename; the configured data directory may itself be hidden.
    res.sendFile(service.imageFile(String(req.params.id)), { dotfiles: 'allow' });
  }));
  app.post('/api/llm/jobs/:id/cancel', wrap((req, res) => res.json({ item: service.cancelJob(String(req.params.id)) })));
  app.post('/api/llm/jobs/:id/retry', wrap((req, res) => res.json({ item: service.retryJob(String(req.params.id)) })));
  app.get('/api/prompts/:id/translations', wrap((req, res) => res.json({ items: service.translations(String(req.params.id)) })));
  app.get('/api/chat/conversations', wrap((_req, res) => res.json({ items: service.listConversations() })));
  app.post('/api/chat/conversations', wrap((req, res) => res.json({ item: service.createConversation(req.body ?? {}) })));
  app.get('/api/chat/conversations/:id', wrap((req, res) => res.json({ item: service.getConversation(String(req.params.id)) })));
  app.patch('/api/chat/conversations/:id', wrap((req, res) => res.json({ item: service.updateConversation(String(req.params.id), req.body ?? {}) })));
  app.delete('/api/chat/conversations/:id', wrap((req, res) => res.json(service.deleteConversation(String(req.params.id)))));
  app.post('/api/chat/conversations/:id/messages', wrap((req, res) => service.sendChatMessage(String(req.params.id), req.body ?? {}, res)));
  app.get('/api/chat/images/:file', wrap((req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(service.chatImageFile(String(req.params.file)), { dotfiles: 'allow' });
  }));
  return service;
}

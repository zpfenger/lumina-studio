import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { OUT_DIR, REFS_DIR } from './config.ts';
import { cleanKey, dataUrlToBuffer, extFromMime, sniffMime } from './util.ts';
import type { GenInput, GenResult, Provider } from './providers.ts';
import { parseComfySamplingParams, type ComfySamplingDefaults, type ComfySamplingParams } from './comfy-sampling.ts';
export type { ComfySamplingDefaults, ComfySamplingParams };


export interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}
export type ComfyWorkflow = Record<string, ComfyNode>;

const ASPECT_RATIOS: Record<string, string> = {
  '1:1': '1:1 (Square)', '2:3': '2:3 (Portrait Photo)', '3:2': '3:2 (Photo)',
  '3:4': '3:4 (Portrait Standard)', '4:3': '4:3 (Standard)',
  '9:16': '9:16 (Portrait Widescreen)', '16:9': '16:9 (Widescreen)', '21:9': '21:9 (Ultrawide)',
};

export const COMFY_PRESETS = [
  {
    id: 'moss-image', name: 'MOSS-Image', description: '使用指定 MOSS 生图工作流生图；添加参考图时启用 MOSS-Image Edit 参考图编辑',
    file: 'moss-image.json', outputNode: '16', samplerNode: '14', maxRefs: 4, negativePrompt: true,
    sampling: { steps: 25, cfg: 2.5, sampler: 'er_sde', scheduler: 'simple', denoise: 1 } satisfies ComfySamplingDefaults,
    defaultSize: '工作流默认（2MP · 9:16）',
    defaultAspectRatio: '9:16', defaultMegapixels: 2,
  },
  {
    id: 'qwen-image-2.1-edit', name: 'Qwen-Image 2.1 编辑', description: '使用指定 Qwen-Image 2.1 工作流编辑图片',
    file: 'qwen-image-2.1-edit.json', outputNode: '461', samplerNode: '482', maxRefs: 4, negativePrompt: false,
    sampling: { steps: 10, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 } satisfies ComfySamplingDefaults,
    defaultSize: '工作流默认（4MP · 16:9）',
    defaultAspectRatio: '16:9', defaultMegapixels: 4,
  },
] as const;

export class ComfyError extends Error {
  request: Record<string, unknown>;
  response: unknown;
  httpStatus: number;
  constructor(message: string, request: Record<string, unknown> = {}, response: unknown = null, httpStatus = 0) {
    super(message);
    this.name = 'ComfyError';
    this.request = request;
    this.response = response;
    this.httpStatus = httpStatus;
  }
}

function presetFor(id: string) {
  const preset = COMFY_PRESETS.find((item) => item.id === id);
  if (!preset) throw new ComfyError(`没有配置 ComfyUI API 工作流：${id}`);
  return preset;
}

function loadWorkflow(id: string): ComfyWorkflow {
  const preset = presetFor(id);
  return JSON.parse(fs.readFileSync(new URL(`./workflows/${preset.file}`, import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
}

function resolveSeed(value?: number): number {
  if (value === undefined || value === -1) return randomBytes(6).readUIntBE(0, 6);
  if (!Number.isSafeInteger(value) || value < 0) throw new ComfyError('seed 必须为非负安全整数，或 -1（随机）');
  return value;
}

function parseSamplingParams(params: Record<string, unknown>): ComfySamplingParams {
  try { return parseComfySamplingParams(params); }
  catch (error) { throw new ComfyError(error instanceof Error ? error.message : '采样参数无效'); }
}

/** Only keep dependencies of the selected output, excluding unused reference loaders and UI comparison nodes. */
function outputGraph(graph: ComfyWorkflow, outputNode: string): ComfyWorkflow {
  const needed = new Set<string>();
  const visit = (id: string) => {
    if (needed.has(id)) return;
    const node = graph[id];
    if (!node) throw new ComfyError(`工作流引用了缺失的节点 ${id}`);
    needed.add(id);
    const visitLinks = (value: unknown) => {
      if (Array.isArray(value)) {
        if (value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number') visit(value[0]);
        else for (const item of value) visitLinks(item);
      } else if (value && typeof value === 'object') {
        for (const item of Object.values(value as Record<string, unknown>)) visitLinks(item);
      }
    };
    for (const value of Object.values(node.inputs)) visitLinks(value);
  };
  visit(outputNode);
  return Object.fromEntries(Object.entries(graph).filter(([id]) => needed.has(id)));
}

export const MOSS_EDIT_FORMAT = 'ai-toolkit';

export function buildComfyWorkflow(id: string, input: GenInput, uploadedNames: string[] = [], actualSeed?: number): ComfyWorkflow {
  const preset = presetFor(id);
  const graph = loadWorkflow(id);
  const seed = actualSeed ?? resolveSeed(input.params.seed);
  const count = Number(input.params.n ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > (input.caps.maxCount ?? 1)) throw new ComfyError('生成数量超出该工作流支持范围');
  const refCount = Math.max(input.refs.length, uploadedNames.length);
  if (refCount > preset.maxRefs) {
    throw new ComfyError(preset.maxRefs > 0 ? `该工作流最多支持 ${preset.maxRefs} 张参考图` : '该工作流不接收参考图');
  }
  if (id === 'moss-image') {
    graph['7']!.inputs.seed = seed;
    graph['10']!.inputs.batch_size = count;
    if (uploadedNames.length) {
      // 参考图编辑：用 TextEncodeMOSSImageEdit 替换纯文本编码，正负提示词共用同一组参考图。
      const images: Record<string, unknown> = {};
      for (let index = 0; index < uploadedNames.length; index += 1) {
        const nodeId = `lumina_ref_${index + 1}`;
        graph[nodeId] = { class_type: 'LoadImage', inputs: { image: uploadedNames[index] } };
        // io.Autogrow.TemplatePrefix 使用从 0 开始的键名：images.image_0、images.image_1…
        images[`images.image_${index}`] = [nodeId, 0];
      }
      const encode = (text: string): ComfyNode => ({
        class_type: 'TextEncodeMOSSImageEdit',
        inputs: {
          clip: ['2', 0], prompt: text, edit_format: MOSS_EDIT_FORMAT,
          image_strength: 1, ...images, vae: ['4', 0],
        },
      });
      graph['3'] = encode(input.prompt);
      graph['5'] = encode(input.negativePrompt ?? '');
    } else {
      graph['3']!.inputs.text = input.prompt;
      graph['5']!.inputs.text = input.negativePrompt ?? '';
    }
  } else {
    graph['485']!.inputs.prompt = input.prompt;
    graph['485']!.inputs.negative_prompt = input.negativePrompt ?? '';
    graph['482']!.inputs.seed = seed;
    graph['480']!.inputs.batch_size = count;
    const loaders = ['470', '475', '490', '495'];
    for (let index = 0; index < 4; index += 1) {
      const slot = `images.image_${index + 1}`;
      if (index < uploadedNames.length) graph[loaders[index]!]!.inputs.image = uploadedNames[index];
      else delete graph['485']!.inputs[slot];
    }
  }

  // 可选的底模与文本编码器覆盖（来自 ComfyUI 下拉列表）；未指定时保留工作流默认值。
  if (input.params.unet !== undefined) {
    if (typeof input.params.unet !== 'string' || !input.params.unet.trim()) throw new ComfyError('模型名称不能为空');
    graph[id === 'moss-image' ? '1' : '477']!.inputs.unet_name = input.params.unet.trim();
  }
  if (input.params.clip !== undefined) {
    if (typeof input.params.clip !== 'string' || !input.params.clip.trim()) throw new ComfyError('CLIP 名称不能为空');
    graph[id === 'moss-image' ? '2' : '478']!.inputs.clip_name = input.params.clip.trim();
  }

  const selectorNode = id === 'moss-image' ? '6' : '13';
  const latentNode = id === 'moss-image' ? '10' : '480';
  const hasResolution = input.params.aspectRatio !== undefined || input.params.megapixels !== undefined;
  const size = String(input.params.size ?? '').trim();
  if (hasResolution) {
    const ratio = input.params.aspectRatio === undefined ? preset.defaultAspectRatio : input.params.aspectRatio;
    const megapixels = input.params.megapixels === undefined ? preset.defaultMegapixels : input.params.megapixels;
    if (typeof ratio !== 'string' || !Object.hasOwn(ASPECT_RATIOS, ratio)) {
      throw new ComfyError('宽高比须为 1:1、2:3、3:2、3:4、4:3、9:16、16:9 或 21:9');
    }
    if (typeof megapixels !== 'number' || !Number.isFinite(megapixels) || megapixels < 0.1 || megapixels > 16) {
      throw new ComfyError('百万像素须为 0.1–16 之间的有限数值');
    }
    graph[selectorNode]!.inputs.aspect_ratio = ASPECT_RATIOS[ratio];
    graph[selectorNode]!.inputs.megapixels = megapixels;
    graph[latentNode]!.inputs.width = [selectorNode, 0];
    graph[latentNode]!.inputs.height = [selectorNode, 1];
  } else if (size && size !== 'workflow') {
    const match = /^(\d+)\s*[xX×*]\s*(\d+)$/.exec(size);
    const multiple = id === 'moss-image' ? 16 : 32;
    const width = Number(match?.[1]), height = Number(match?.[2]);
    if (!match || width < 256 || height < 256 || width > 4096 || height > 4096 || width % multiple || height % multiple) {
      throw new ComfyError(`尺寸须为 256–4096 像素，且宽高均为 ${multiple} 的倍数`);
    }
    graph[latentNode]!.inputs.width = width;
    graph[latentNode]!.inputs.height = height;
  }

  // Inject model-only LoRAs before the workflow's existing attention/cache/optimization chain.
  const modelNode = id === 'moss-image' ? '1' : '477';
  const loras = input.params.loras ?? [];
  if (!Array.isArray(loras) || loras.length > 3) throw new ComfyError('最多可以叠加 3 个 LoRA');
  let link: [string, number] = [modelNode, 0];
  for (let index = 0; index < loras.length; index += 1) {
    const lora = loras[index]!;
    if (!lora || typeof lora.name !== 'string' || !lora.name || !Number.isFinite(lora.strength) || lora.strength < -2 || lora.strength > 2) {
      throw new ComfyError('LoRA 名称不能为空，强度须在 -2 到 2 之间');
    }
    const nodeId = `lumina_lora_${index + 1}`;
    graph[nodeId] = { class_type: 'LoraLoaderModelOnly', inputs: { model: link, lora_name: lora.name, strength_model: lora.strength } };
    link = [nodeId, 0];
  }
  if (loras.length) graph[id === 'moss-image' ? '9' : '484']!.inputs.model = link;

  // KSampler 采样参数覆盖：步数、CFG、采样器、调度器与降噪。
  const sampling = parseSamplingParams(input.params as Record<string, unknown>);
  const sampler = graph[preset.samplerNode]!;
  if (sampling.steps !== undefined) sampler.inputs.steps = sampling.steps;
  if (sampling.cfg !== undefined) sampler.inputs.cfg = sampling.cfg;
  if (sampling.sampler !== undefined) sampler.inputs.sampler_name = sampling.sampler;
  if (sampling.scheduler !== undefined) sampler.inputs.scheduler = sampling.scheduler;
  if (sampling.denoise !== undefined) sampler.inputs.denoise = sampling.denoise;
  return outputGraph(graph, preset.outputNode);
}

function endpoint(p: Provider, route: string): string {
  const base = new URL(`${p.baseUrl.replace(/\/+$/, '')}/`);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new ComfyError('ComfyUI 地址须为 HTTP 或 HTTPS');
  return `${base.href.replace(/\/+$/, '')}${route}`;
}

function headers(p: Provider): Record<string, string> {
  return p.apiKey ? { Authorization: `Bearer ${cleanKey(p.apiKey)}` } : {};
}

async function request(p: Provider, route: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(15_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  // Native fetch: no proxy and, critically, no implicit retry of submission or uploads.
  return fetch(endpoint(p, route), { ...init, headers: { ...headers(p), ...(init.headers as Record<string, string>) }, signal: combined });
}

async function jsonRequest(p: Provider, route: string, init: RequestInit = {}, signal?: AbortSignal): Promise<any> {
  const response = await request(p, route, init, signal);
  const text = await response.text();
  let json: any;
  try { json = JSON.parse(text); } catch { throw new ComfyError(`ComfyUI 返回了非 JSON 响应（HTTP ${response.status}）`, {}, text.slice(0, 300), response.status); }
  if (!response.ok) {
    const details = Object.values(json?.node_errors ?? {}).map((node: any) => (node.errors ?? []).map((error: any) => error.details || error.message).join('；')).filter(Boolean).join('；');
    throw new ComfyError(`ComfyUI HTTP ${response.status}：${details || json?.error?.message || json?.error || text.slice(0, 300)}`, {}, json, response.status);
  }
  return json;
}

const nodeCache = new Map<string, { expires: number; value: any }>();
async function nodeInfo(p: Provider, classType: string, signal?: AbortSignal): Promise<any> {
  const route = `/object_info/${encodeURIComponent(classType)}`;
  const key = endpoint(p, route);
  const cached = nodeCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const json = await jsonRequest(p, route, {}, signal);
  const info = json[classType];
  if (!info) throw new ComfyError(`ComfyUI 缺少节点：${classType}，请在 ComfyUI 中安装或启用该工作流所需节点`);
  nodeCache.set(key, { expires: Date.now() + 30_000, value: info });
  return info;
}

function choices(info: any, field: string): string[] | null {
  const input = info?.input?.required?.[field] ?? info?.input?.optional?.[field];
  return Array.isArray(input?.[0]) ? input[0] : null;
}

async function validateNodes(p: Provider, graph: ComfyWorkflow, signal?: AbortSignal): Promise<void> {
  const types = [...new Set(Object.values(graph).map((node) => node.class_type))];
  const information = new Map<string, any>();
  // Modest parallelism; /object_info can be expensive in custom node packs.
  for (let index = 0; index < types.length; index += 4) {
    await Promise.all(types.slice(index, index + 4).map(async (classType) => information.set(classType, await nodeInfo(p, classType, signal))));
  }
  for (const node of Object.values(graph)) {
    for (const field of ['unet_name', 'clip_name', 'vae_name', 'lora_name']) {
      const value = node.inputs[field];
      if (typeof value !== 'string') continue;
      const available = choices(information.get(node.class_type), field);
      if (available && !available.includes(value)) throw new ComfyError(`ComfyUI 找不到工作流文件：${value}（${node.class_type}.${field}）`);
    }
    if (node.class_type === 'KSampler') {
      for (const [field, label] of [['sampler_name', '采样器'], ['scheduler', '调度器']] as const) {
        const value = node.inputs[field];
        const available = choices(information.get(node.class_type), field);
        if (available && typeof value === 'string' && !available.includes(value)) throw new ComfyError(`ComfyUI 不支持该${label}：${value}`);
      }
    }
  }
}

async function uploadReference(p: Provider, ref: GenInput['refs'][number], signal?: AbortSignal): Promise<string> {
  let buf: Buffer, type: string;
  if (ref.file) {
    const full = path.join(ref.kind === 'ref' ? REFS_DIR : OUT_DIR, path.basename(ref.file));
    buf = await fs.promises.readFile(full);
    type = sniffMime(buf);
  } else if (ref.url?.startsWith('data:')) {
    ({ buf, type } = dataUrlToBuffer(ref.url));
  } else if (ref.url && /^https?:\/\//i.test(ref.url)) {
    const response = await fetch(ref.url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
    if (!response.ok) throw new ComfyError(`参考图下载失败：HTTP ${response.status}`);
    buf = Buffer.from(await response.arrayBuffer());
    type = sniffMime(buf);
  } else throw new ComfyError('参考图不存在或已被删除');
  if (!buf.length) throw new ComfyError('参考图为空');
  const form = new FormData();
  form.set('image', new Blob([new Uint8Array(buf)], { type }), `${randomUUID()}.${extFromMime(type)}`);
  form.set('type', 'input');
  form.set('subfolder', 'lumina');
  form.set('overwrite', 'false');
  const stored = await jsonRequest(p, '/upload/image', { method: 'POST', body: form }, signal);
  if (typeof stored.name !== 'string' || !stored.name) throw new ComfyError('ComfyUI 上传响应缺少图片名称');
  return [stored.subfolder, stored.name].filter(Boolean).join('/');
}

export async function cancelComfyPrompt(p: Provider, promptId: string): Promise<void> {
  // Both operations are scoped to this prompt, including when the same server has manual jobs.
  const actions = [
    { route: '/queue', body: { delete: [promptId] } },
    { route: '/interrupt', body: { prompt_id: promptId } },
  ];
  const results: PromiseSettledResult<void>[] = [];
  // Remove a pending job first, then interrupt if it became running. Attempt both even if deletion fails.
  for (const { route, body } of actions) {
    try {
      const response = await request(p, route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const details = await response.text();
      // ComfyUI returns an empty HTTP 200 for both operations; cancellation has no JSON contract.
      if (!response.ok) throw new ComfyError(`HTTP ${response.status}${details ? `：${details.slice(0, 300)}` : ''}`, {}, { route, status: response.status, details: details.slice(0, 1000) }, response.status);
      results.push({ status: 'fulfilled', value: undefined });
    } catch (reason) {
      results.push({ status: 'rejected', reason });
    }
  }
  const failures = results.flatMap((result, index) => result.status === 'rejected'
    ? [{ route: actions[index]!.route, message: result.reason instanceof Error ? result.reason.message : String(result.reason), details: result.reason instanceof ComfyError ? result.reason.response : null }]
    : []);
  if (failures.length) throw new ComfyError(`ComfyUI 取消请求失败：${failures.map((failure) => `${failure.route} ${failure.message}`).join('；')}`, { prompt_id: promptId }, { cancelErrors: failures });
}

export async function runComfyGeneration(p: Provider, input: GenInput): Promise<GenResult> {
  const preset = presetFor(input.upstreamModel);
  let promptId = input.resumeTaskId;
  let submitted = Boolean(promptId);
  let requestLog: Record<string, unknown> = { ...(input.resumeRequest ?? {}), workflow: preset.id, outputNode: preset.outputNode, endpoint: endpoint(p, '/prompt') };
  let rawResponse: unknown = null;
  try {
    input.signal?.throwIfAborted();
    if (!promptId) {
      const seed = resolveSeed(input.params.seed);
      if (input.refs.length > preset.maxRefs) throw new ComfyError(`该工作流最多支持 ${preset.maxRefs} 张参考图`);
      const placeholderNames = input.refs.map((_, index) => `lumina/reference_${index + 1}.png`);
      await validateNodes(p, buildComfyWorkflow(preset.id, input, placeholderNames, seed), input.signal);
      const uploadedNames: string[] = [];
      for (const ref of input.refs) uploadedNames.push(await uploadReference(p, ref, input.signal));
      const graph = buildComfyWorkflow(preset.id, input, uploadedNames, seed);
      const selector = graph[preset.id === 'moss-image' ? '6' : '13'];
      const resolution = selector ? {
        aspectRatio: String(selector.inputs.aspect_ratio).split(' ')[0],
        megapixels: selector.inputs.megapixels,
      } : {};
      const sampler = graph[preset.samplerNode];
      const sampling = sampler ? {
        steps: sampler.inputs.steps,
        cfg: sampler.inputs.cfg,
        sampler: sampler.inputs.sampler_name,
        scheduler: sampler.inputs.scheduler,
        denoise: sampler.inputs.denoise,
      } : {};
      promptId = randomUUID();
      requestLog = { ...requestLog, prompt_id: promptId, seed,
        size: selector ? 'workflow' : input.params.size || 'workflow', ...resolution, ...sampling,
        n: input.params.n || 1, loras: input.params.loras ?? [], prompt: graph, submissionState: 'submitting' };
      input.onSubmitted?.(promptId, requestLog);
      submitted = true;
      try {
        rawResponse = await jsonRequest(p, '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph, prompt_id: promptId, client_id: randomUUID() }) }, input.signal);
        const replyId = (rawResponse as any)?.prompt_id;
        if (replyId !== promptId) throw new ComfyError('ComfyUI 返回的任务 ID 与提交任务不一致', requestLog, rawResponse);
        requestLog.submissionState = 'accepted';
        input.onSubmitted?.(promptId, requestLog);
      } catch (error) {
        if (input.signal?.aborted) throw error;
        if (error instanceof ComfyError && error.httpStatus >= 400 && error.httpStatus < 500) {
          requestLog.submissionState = 'rejected';
          throw error;
        }
        // The transport can disappear after the server accepted a job. Query the same UUID; never submit again.
        requestLog.submissionState = 'unknown';
        input.onSubmitted?.(promptId, requestLog);
      }
    }

    const deadline = Date.now() + 30 * 60 * 1000;
    let absentUnknown = 0;
    while (Date.now() < deadline) {
      input.signal?.throwIfAborted();
      let history: any;
      try { history = await jsonRequest(p, `/history/${encodeURIComponent(promptId!)}`, {}, input.signal); }
      catch (error) {
        if (input.signal?.aborted) throw error;
        if (error instanceof ComfyError) throw error;
        await delay(1000, undefined, { signal: input.signal });
        continue;
      }
      const entry = history[promptId!];
      if (entry) {
        rawResponse = entry;
        const status = entry.status;
        const failure = (status?.messages ?? []).find((message: any) => Array.isArray(message) && ['execution_error', 'execution_interrupted'].includes(message[0]));
        if (status?.status_str === 'error' || failure) {
          const details = failure?.[1];
          throw new ComfyError(`ComfyUI 执行失败：${details?.exception_message || details?.node_type || status?.status_str || '任务已中断'}`, requestLog, entry);
        }
        const artifacts = entry.outputs?.[preset.outputNode]?.images;
        if (Array.isArray(artifacts) && artifacts.length && status?.completed !== false) {
          const images: GenResult['images'] = [];
          const data: { url: string }[] = [];
          for (const artifact of artifacts) {
            if (typeof artifact.filename !== 'string' || !artifact.filename) throw new ComfyError('ComfyUI 输出缺少文件名');
            const query = new URLSearchParams({ filename: artifact.filename, subfolder: artifact.subfolder || '', type: artifact.type || 'output' });
            const route = `/view?${query}`;
            const response = await request(p, route, {}, input.signal);
            if (!response.ok) throw new ComfyError(`ComfyUI 结果下载失败：HTTP ${response.status}`);
            const buf = Buffer.from(await response.arrayBuffer());
            if (!buf.length) throw new ComfyError('ComfyUI 返回了空图片');
            const sourceUrl = endpoint(p, route);
            images.push({ buf, type: sniffMime(buf), revisedPrompt: '', sourceUrl });
            data.push({ url: sourceUrl });
          }
          return { images, request: requestLog, response: { prompt_id: promptId, data, history: entry }, upstreamTaskId: promptId, recovered: Boolean(input.resumeTaskId) };
        }
        if (status?.completed) throw new ComfyError(`ComfyUI 任务已完成，但输出节点 ${preset.outputNode} 没有图片`, requestLog, entry);
      }
      if (!entry && (requestLog.submissionState === 'unknown' || input.resumeTaskId)) {
        const queue = await jsonRequest(p, '/queue', {}, input.signal);
        const exists = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])].some((item: any) => item?.[1] === promptId);
        if (exists) { requestLog.submissionState = 'accepted'; input.onSubmitted?.(promptId!, requestLog); }
        else if (++absentUnknown >= 3) throw new ComfyError(input.resumeTaskId ? 'ComfyUI 未找到原任务的队列或历史记录；可能已清理或服务重启，请确认后再创建新任务' : 'ComfyUI 提交结果不确定；已保留任务 ID，请先核对 ComfyUI 中的任务状态，确认未执行后再重试', requestLog, rawResponse);
      }
      await delay(1000, undefined, { signal: input.signal });
    }
    throw new ComfyError('等待 ComfyUI 超过 30 分钟；已保留任务 ID，请先核对 ComfyUI 中的任务状态', requestLog, rawResponse);
  } catch (error) {
    if (input.signal?.aborted) {
      if (submitted && promptId) {
        try { await cancelComfyPrompt(p, promptId); }
        catch (cancelError) {
          throw new ComfyError(`本地任务已取消，但 ComfyUI 取消失败：${cancelError instanceof Error ? cancelError.message : String(cancelError)}`, { ...requestLog, cancellationFailed: true }, cancelError instanceof ComfyError ? cancelError.response : null);
        }
      }
      throw input.signal.reason ?? new DOMException('任务已取消', 'AbortError');
    }
    if (error instanceof ComfyError) throw new ComfyError(error.message, { ...requestLog, ...error.request }, error.response ?? rawResponse);
    throw new ComfyError(error instanceof Error ? error.message : 'ComfyUI 请求失败', requestLog, rawResponse);
  }
}

export async function probeComfyProvider(p: Provider) {
  const url = endpoint(p, '/system_stats');
  const started = Date.now();
  try {
    const json = await jsonRequest(p, '/system_stats');
    return { ok: true, status: 200, authOk: true, latency: Date.now() - started, message: `ComfyUI ${json.system?.comfyui_version ?? ''} · ${json.devices?.[0]?.name ?? '连接正常'}`, url };
  } catch (error) {
    return { ok: false, status: 0, authOk: false, latency: Date.now() - started, message: error instanceof Error ? error.message : 'ComfyUI 探测失败', url };
  }
}

export async function discoverComfyModels(p: Provider): Promise<{ models: string[]; source: string; error?: string }> {
  const source = endpoint(p, '/system_stats');
  try {
    await jsonRequest(p, '/system_stats');
    return { models: COMFY_PRESETS.map((preset) => preset.id), source };
  } catch (error) {
    return { models: [], source, error: error instanceof Error ? error.message : 'ComfyUI 连接失败' };
  }
}

export interface ComfyResources {
  models: string[];
  clips: string[];
  loras: string[];
  samplers: string[];
  schedulers: string[];
  samplingDefaults: Record<string, ComfySamplingDefaults>;
  source: 'api' | 'none';
  error?: string;
}

function mergeNames(...lists: string[][]): string[] {
  return [...new Set(lists.flat().filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/**
 * 读取创作页下拉列表所需资源：直接调用 ComfyUI 的 /object_info，
 * 其返回值包含 extra_model_paths.yaml 注册的全部模型文件。
 */
export async function listComfyResources(p: Provider): Promise<ComfyResources> {
  const errors: string[] = [];
  const fetchChoices = async (node: string, field: string): Promise<string[]> => {
    try {
      const info = await nodeInfo(p, node);
      return choices(info, field) ?? [];
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      return [];
    }
  };
  const [models, clips, loras, samplers, schedulers] = await Promise.all([
    fetchChoices('UNETLoader', 'unet_name'),
    fetchChoices('CLIPLoader', 'clip_name'),
    fetchChoices('LoraLoaderModelOnly', 'lora_name'),
    fetchChoices('KSampler', 'sampler_name'),
    fetchChoices('KSampler', 'scheduler'),
  ]);
  const apiHas = models.length + clips.length + loras.length > 0;
  const uniqueErrors = [...new Set(errors)];
  const samplingDefaults = Object.fromEntries(COMFY_PRESETS.map((preset) => [preset.id, preset.sampling]));
  return {
    models: mergeNames(models),
    clips: mergeNames(clips),
    loras: mergeNames(loras),
    samplers: mergeNames(samplers),
    schedulers: mergeNames(schedulers),
    samplingDefaults,
    source: apiHas ? 'api' : 'none',
    error: !apiHas && uniqueErrors.length ? uniqueErrors[0] : undefined,
  };
}

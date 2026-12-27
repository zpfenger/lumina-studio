import { all, get, run, insert, update, parseJson, nowIso, uid } from './db.ts';
import { queueSettings } from './settings.ts';
import { references } from './reference-store.ts';
import { detachTaskBatchMeta } from './task-batches.ts';
import { broadcast } from './events.ts';
import {
  getModel, getProvider, listProviders, runGeneration, GenError,
  resolveImageUrl, downloadRemoteImage,
  type GenParams, type RefItem, type Model, type Endpoint, type Provider, type GenImage,
} from './providers.ts';
import { saveGenerated, imagesByIds, refUrl, type ImageRow } from './images.ts';
import { cancelComfyPrompt } from './comfyui.ts';

export type TaskStatus = 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'canceled';

export interface CreateTaskInput {
  modelId: string;
  providerId?: string | null;
  prompt: string;
  negativePrompt?: string;
  params?: GenParams;
  refs?: RefItem[];
  projectId?: string | null;
  source?: string;
  meta?: Record<string, unknown>;
}

const running = new Map<string, { controller: AbortController; providerId: string; canceled: boolean }>();

interface ComfyTaskSnapshot {
  promptId: string;
  providerId: string;
  upstreamModel: string;
  request: Record<string, unknown>;
}

function comfySnapshot(task: any): ComfyTaskSnapshot | null {
  const meta = parseJson<Record<string, any>>(task.meta, {});
  const snapshot = meta.comfyui;
  if (!snapshot || typeof snapshot.promptId !== 'string' || !snapshot.promptId
    || typeof snapshot.providerId !== 'string' || typeof snapshot.upstreamModel !== 'string') return null;
  return { ...snapshot, request: snapshot.request && typeof snapshot.request === 'object' ? snapshot.request : {} };
}

export interface PullCandidate {
  url: string;
  rawUrl: string;
  revisedPrompt?: string;
}

function resolveTaskBaseUrl(
  r: any,
  resp: any,
  providerMap?: Map<string, Provider>,
): { provider: Provider | null; baseUrl: string | null } {
  const pid = r.provider_id || r.forced_provider;
  const provider = pid ? (providerMap ? providerMap.get(pid) || null : getProvider(pid)) : null;
  if (provider?.baseUrl) return { provider, baseUrl: provider.baseUrl };
  const ep = resp?.request?.endpoint;
  if (typeof ep === 'string' && /^https?:\/\//i.test(ep)) {
    try { return { provider, baseUrl: new URL(ep).origin }; } catch { /* ignore */ }
  }
  return { provider, baseUrl: null };
}

/** 从任务存档的上游响应中提取可拉取的结果图链接（包含相对路径补全） */
export function extractTaskPullCandidates(
  r: any,
  parsedResp?: any,
  providerMap?: Map<string, Provider>,
): PullCandidate[] {
  const resp = parsedResp !== undefined ? parsedResp : parseJson<any>(r.response, {});
  const { baseUrl } = resolveTaskBaseUrl(r, resp, providerMap);
  const lists: any[] = [];
  if (Array.isArray(resp?.response?.data)) lists.push(...resp.response.data);
  if (Array.isArray(resp?.response?.results)) lists.push(...resp.response.results);
  if (Array.isArray(resp?.data)) lists.push(...resp.data);

  const seen = new Set<string>();
  const out: PullCandidate[] = [];
  for (const item of lists) {
    const raw = typeof item === 'string' ? item : item?.url;
    if (typeof raw !== 'string') continue;
    const rawUrl = raw.trim();
    if (!rawUrl || rawUrl.startsWith('data:')) continue;
    const url = resolveImageUrl(rawUrl, baseUrl);
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      url,
      rawUrl,
      revisedPrompt: typeof item?.revised_prompt === 'string' ? item.revised_prompt : '',
    });
  }
  return out;
}

function partialWarning(r: any, params: GenParams, imageIds: number[]): string {
  if (r.status !== 'succeeded') return '';
  const requested = Math.max(1, Number(params.n) || 1);
  const returned = imageIds.length;
  if (requested <= 1 || returned >= requested) return '';
  const missing = requested - returned;
  let upstream: any = null;
  try {
    const stored = parseJson<any>(r.response, {});
    upstream = stored?.response && typeof stored.response === 'object' ? stored.response : stored;
  } catch { /* ignore malformed archived response */ }
  const rawMessage = String(upstream?.message || upstream?.error?.message || '').replace(/\s+/g, ' ').trim();
  let reason = rawMessage
    .replace(/^部分图片生成失败[：:]\s*/, '')
    .replace(/(?:#\d+\s*[:：]\s*)+/g, '')
    .replace(/^upstream\s+\w+\s*[:：]\s*/i, '')
    .trim();
  if (reason.length > 140) reason = `${reason.slice(0, 140)}…`;
  if (!reason) reason = Number(upstream?.failed) > 0 ? '部分图片被上游拦截' : '可能被上游内容策略拦截';
  return `请求 ${requested} 张，实际生成 ${returned} 张，其余 ${missing} 张未返回：${reason}`;
}

export function rowToTask(
  r: any,
  withImages = true,
  opts?: {
    imageMap?: Map<number, ImageRow>;
    providerMap?: Map<string, Provider>;
    includeResponse?: boolean;
  },
) {
  const imageIds = parseJson<number[]>(r.image_ids, []);
  const taskParams = parseJson<GenParams>(r.params, {});
  const needResp = opts?.includeResponse !== false || r.status !== 'succeeded';
  const parsedResp = needResp ? parseJson<any>(r.response, {}) : {};
  const pullCandidates = r.status !== 'succeeded' ? extractTaskPullCandidates(r, parsedResp, opts?.providerMap) : [];
  let images: ImageRow[] = [];
  if (withImages && imageIds.length) {
    if (opts?.imageMap) {
      images = imageIds.map((id) => opts.imageMap!.get(id)).filter((x): x is ImageRow => Boolean(x));
    } else {
      images = imagesByIds(imageIds);
    }
  }
  return {
    id: r.id,
    status: r.status as TaskStatus,
    modelId: r.model_id,
    modelName: r.model_name,
    providerId: r.provider_id,
    forcedProvider: r.forced_provider,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    params: taskParams,
    refs: parseJson<RefItem[]>(r.refs, []).map((ref) => ({ ...ref, url: refUrl(ref) })),
    projectId: r.project_id,
    source: r.source,
    meta: parseJson<Record<string, unknown>>(r.meta, {}),
    error: r.error,
    warning: partialWarning(r, taskParams, imageIds),
    attempts: r.attempts,
    imageIds,
    images,
    response: opts?.includeResponse === false ? {} : parsedResp,
    pullUrls: pullCandidates.map((c) => c.url),
    estimateMs: r.estimate_ms,
    elapsed: r.elapsed,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export function getTask(id: string) {
  const r = get('SELECT * FROM tasks WHERE id = ?', id);
  return r ? rowToTask(r) : null;
}

function emit(id: string) {
  const r = get('SELECT * FROM tasks WHERE id = ?', id);
  if (r) broadcast('task', rowToTask(r, true, { includeResponse: false }));
}

/** Batch insertions publish only after their transaction commits. */
export function publishTaskUpdates(ids: string[]) {
  for (const id of ids) emit(id);
  setImmediate(tick);
}

export function listTasks(statuses: string[] | null, limit = 300) {
  const rows = statuses?.length
    ? all(`SELECT * FROM tasks WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at DESC LIMIT ?`, ...statuses, limit)
    : all('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?', limit);
  if (!rows.length) return [];
  const allImgIds: number[] = [];
  for (const r of rows) {
    const ids = parseJson<number[]>(r.image_ids, []);
    for (const id of ids) allImgIds.push(id);
  }
  const imageMap = new Map<number, ImageRow>(imagesByIds(allImgIds).map((img) => [img.id, img]));
  const providerMap = new Map<string, Provider>(listProviders().map((p) => [p.id, p]));
  return rows.map((r) => rowToTask(r, true, { imageMap, providerMap, includeResponse: false }));
}

export function taskStats() {
  const counts: Record<string, number> = {};
  for (const r of all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status')) counts[r.status] = r.n;
  const perProvider: Record<string, number> = {};
  for (const v of running.values()) perProvider[v.providerId] = (perProvider[v.providerId] || 0) + 1;
  return { counts, running: running.size, perProvider, settings: queueSettings() };
}

/* ------------------------------------------------------------------
 * 创建
 * ------------------------------------------------------------------ */
export function createTask(input: CreateTaskInput, options: { deferEvents?: boolean } = {}) {
  const model = getModel(input.modelId);
  if (!model) throw new Error('模型不存在');
  if (!model.enabled) throw new Error('该模型已停用');
  const prompt = String(input.prompt || '').trim();
  if (!prompt) throw new Error('请先填写提示词');
  const rawRefs = (input.refs || []).filter((r) => r && (r.assetId || r.file || r.url));
  const refs = rawRefs.map(ref => references.normalize(ref));
  if (refs.length && !model.caps.edit) throw new Error(`${model.name} 不支持参考图`);
  if (model.caps.requireRefs && !refs.length) throw new Error(`${model.name} 至少需要一张参考图`);
  if (refs.length > (model.caps.maxRefs || 6)) throw new Error(`${model.name} 最多支持 ${model.caps.maxRefs || 6} 张参考图`);
  const params = input.params || {};
  const count = Number(params.n ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > (model.caps.maxCount || 4)) {
    throw new Error(`${model.name} 每次支持 1 至 ${model.caps.maxCount || 4} 张图片`);
  }
  if (input.providerId && !model.endpoints.some((e) => e.providerId === input.providerId)) {
    throw new Error('该模型没有配置这个供应商入口');
  }
  const id = uid('t_');
  const meta = { ...input.meta };
  // 新建任务不能携带旧任务的上游执行标识（包括“再来一次”）。
  delete meta.comfyui;
  insert('tasks', {
    id,
    status: 'queued',
    model_id: model.id,
    model_name: model.name,
    forced_provider: input.providerId || null,
    prompt,
    negative_prompt: input.negativePrompt || '',
    params,
    refs,
    project_id: input.projectId || null,
    source: input.source || 'create',
    meta,
    created_at: nowIso(),
  });
  references.recordUsage(refs, String(meta.batchId || meta.generationBatchId || id), id);
  if (!options.deferEvents) { emit(id); setImmediate(tick); }
  return getTask(id)!;
}

/* ------------------------------------------------------------------
 * 调度
 * ------------------------------------------------------------------ */
const busyCount = (pid: string) => [...running.values()].filter((v) => v.providerId === pid).length;

function candidates(model: Model, forced: string | null, endpointId?: string): { ep: Endpoint; p: Provider }[] {
  const providers = new Map(listProviders().map((p) => [p.id, p]));
  return model.endpoints
    .filter((e) => e.enabled && (!forced || e.providerId === forced) && (!endpointId || e.id === endpointId))
    .map((ep) => ({ ep, p: providers.get(ep.providerId)! }))
    .filter((x) => x.p && x.p.enabled && (x.p.options.type === 'comfyui' || x.p.apiKey))
    .sort((a, b) => a.ep.priority - b.ep.priority);
}

let ticking = false;
export function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const qs = queueSettings();
    if (qs.paused) return;
    const queued = all("SELECT * FROM tasks WHERE status = 'queued' ORDER BY created_at");
    for (const t of queued) {
      if (running.size >= Math.max(1, qs.maxConcurrency)) break;
      const model = getModel(t.model_id);
      if (!model) {
        finishFail(t.id, '模型已被删除');
        continue;
      }
      const snapshot = comfySnapshot(t);
      const generation = parseJson<Record<string, any>>(t.meta, {}).generation;
      const list = candidates(model, snapshot?.providerId || t.forced_provider, generation?.endpointId);
      if (!list.length) {
        finishFail(t.id, '该模型没有可用的供应商入口，请检查供应商启用状态、模型绑定及所需密钥（本地 ComfyUI 无需密钥）');
        continue;
      }
      const free = list.find((x) => busyCount(x.p.id) < Math.max(1, x.p.concurrency));
      if (!free) continue; // 都在忙，等下一轮
      const effectiveModel = generation?.modelCaps ? { ...model, name: t.model_name || model.name, caps: generation.modelCaps as Model['caps'] } : model;
      start(t, effectiveModel, free.ep, free.p);
    }
  } finally {
    ticking = false;
  }
}

function estimateFor(modelName: string, providerId: string): number {
  const r = get<{ avg: number | null }>(
    "SELECT AVG(elapsed) AS avg FROM (SELECT elapsed FROM tasks WHERE status = 'succeeded' AND model_name = ? AND provider_id = ? AND elapsed > 0 ORDER BY finished_at DESC LIMIT 20)",
    modelName,
    providerId,
  );
  if (r?.avg) return Math.round(r.avg);
  const r2 = get<{ avg: number | null }>(
    "SELECT AVG(elapsed) AS avg FROM (SELECT elapsed FROM images WHERE provider = ? AND elapsed > 0 ORDER BY created_at DESC LIMIT 30)",
    providerId,
  );
  return Math.round(r2?.avg || 60000);
}

function finishFail(id: string, error: string, extra: Record<string, unknown> = {}) {
  update('tasks', id, { status: 'failed', error, finished_at: nowIso(), ...extra });
  emit(id);
}

function start(t: any, model: Model, ep: Endpoint, p: Provider) {
  const snapshot = p.options.type === 'comfyui' ? comfySnapshot(t) : null;
  const controller = new AbortController();
  const slot = { controller, providerId: p.id, canceled: false };
  running.set(t.id, slot);
  const startedAt = snapshot && t.started_at ? new Date(t.started_at).getTime() : Date.now();
  update('tasks', t.id, {
    status: 'running',
    provider_id: p.id,
    attempts: (t.attempts || 0) + (snapshot ? 0 : 1),
    error: '',
    started_at: snapshot && t.started_at ? t.started_at : nowIso(),
    finished_at: null,
    estimate_ms: estimateFor(model.name, p.id),
  });
  emit(t.id);

  const params = parseJson<GenParams>(t.params, {});
  const refs = parseJson<RefItem[]>(t.refs, []);
  const generation = parseJson<Record<string, any>>(t.meta, {}).generation;
  const upstreamModel = snapshot?.upstreamModel || generation?.upstreamModel || ep.upstreamModel || model.name;

  (async () => {
    try {
      // 不认 n 的通道：按张数串行请求
      const n = Math.max(1, Number(params.n) || 1);
      const loops = p.options.type !== 'comfyui' && p.options.sendN === false ? n : 1;
      const images: GenImage[] = [];
      let last: any = null;
      for (let i = 0; i < loops; i += 1) {
        last = await runGeneration(p, {
          prompt: t.prompt,
          negativePrompt: t.negative_prompt,
          params,
          refs,
          upstreamModel,
          caps: model.caps,
          signal: controller.signal,
          resumeTaskId: snapshot?.promptId,
          resumeRequest: snapshot?.request,
          onSubmitted: p.options.type === 'comfyui' ? (promptId, request) => {
            const current = get('SELECT meta FROM tasks WHERE id = ?', t.id);
            if (!current) return;
            const meta = parseJson<Record<string, unknown>>(current.meta, {});
            update('tasks', t.id, {
              meta: { ...meta, comfyui: { promptId, providerId: p.id, upstreamModel, request } },
              response: { request, upstreamTaskId: promptId },
            });
            emit(t.id);
          } : undefined,
        });
        if (slot.canceled) throw new DOMException('任务已取消', 'AbortError');
        images.push(...last.images);
      }
      if (p.options.type === 'comfyui' && Number.isSafeInteger(last?.request?.seed)) {
        params.seed = last.request.seed;
        update('tasks', t.id, { params });
      }
      const elapsed = Date.now() - startedAt;
      const ids = saveGenerated(images, {
        taskId: t.id,
        projectId: t.project_id,
        prompt: t.prompt,
        negativePrompt: t.negative_prompt,
        model: model.name,
        modelId: model.id,
        provider: p.id,
        mode: refs.length ? 'edit' : 'generate',
        size: String(params.size || ''),
        params: { ...params, model: model.name, upstreamModel, provider: p.id, providerName: p.name, request: last?.request },
        response: { ...(last?.response && typeof last.response === 'object' ? last.response : { body: last?.response }), recovered: Boolean(last?.recovered), upstreamTaskId: last?.upstreamTaskId || null },
        refs,
        elapsed,
      });
      update('tasks', t.id, {
        status: 'succeeded',
        image_ids: ids,
        response: { request: last?.request, response: last?.response, recovered: Boolean(last?.recovered), upstreamTaskId: last?.upstreamTaskId || null },
        elapsed,
        finished_at: nowIso(),
      });
      broadcast('images', { taskId: t.id, ids, meta: parseJson(t.meta, {}) });
    } catch (err: any) {
      const elapsed = Date.now() - startedAt;
      if (slot.canceled) {
        const cancelFailed = p.options.type === 'comfyui' && err?.name !== 'AbortError'
          && (err?.request !== undefined || err?.response !== undefined);
        const stored = cancelFailed ? get('SELECT response FROM tasks WHERE id = ?', t.id) : null;
        update('tasks', t.id, {
          status: 'canceled', error: cancelFailed ? err.message : '已取消', elapsed, finished_at: nowIso(),
          ...(cancelFailed ? {
            response: { ...parseJson<Record<string, unknown>>(stored?.response, {}), request: err.request, response: err.response },
          } : {}),
        });
      } else {
        const message = err?.message || '生成失败';
        const stored = get('SELECT response FROM tasks WHERE id = ?', t.id);
        const archived = p.options.type === 'comfyui' ? parseJson<Record<string, unknown>>(stored?.response, {}) : {};
        const resp = err instanceof GenError
          ? { ...archived, request: err.request || archived.request, response: err.response }
          : archived;
        const qs = queueSettings();
        const attempts = (t.attempts || 0) + 1;
        if (p.options.type !== 'comfyui' && qs.autoRetry > 0 && attempts <= qs.autoRetry) {
          update('tasks', t.id, { status: 'queued', error: `第 ${attempts} 次失败：${message}，自动重试中`, response: resp, elapsed });
        } else {
          update('tasks', t.id, { status: 'failed', error: message, response: resp, elapsed, finished_at: nowIso() });
        }
      }
    } finally {
      running.delete(t.id);
      emit(t.id);
      setImmediate(tick);
    }
  })();
}

/* ------------------------------------------------------------------
 * 控制
 * ------------------------------------------------------------------ */
export function cancelTask(id: string) {
  const slot = running.get(id);
  if (slot) {
    slot.canceled = true;
    slot.controller.abort();
    return true;
  }
  const task = get('SELECT * FROM tasks WHERE id = ?', id);
  const r = run("UPDATE tasks SET status = 'canceled', error = '已取消', finished_at = ? WHERE id = ? AND status IN ('queued','paused')", nowIso(), id);
  const snapshot = task ? comfySnapshot(task) : null;
  const provider = snapshot ? getProvider(snapshot.providerId) : null;
  if (Number(r.changes) > 0 && snapshot && provider?.options.type === 'comfyui') {
    // 恢复任务可能仍在 ComfyUI 中执行，即使本地队列暂停也需定向取消。
    void cancelComfyPrompt(provider, snapshot.promptId).catch((err: any) => {
      const stored = get('SELECT response FROM tasks WHERE id = ?', id);
      update('tasks', id, {
        error: `本地任务已取消，但 ComfyUI 取消请求失败：${err?.message || '请检查连接'}`,
        response: { ...parseJson<Record<string, unknown>>(stored?.response, {}), cancelError: { request: err?.request, response: err?.response } },
      });
      emit(id);
    });
  }
  emit(id);
  return Number(r.changes) > 0;
}

export function pauseTask(id: string) {
  run("UPDATE tasks SET status = 'paused' WHERE id = ? AND status = 'queued'", id);
  emit(id);
}

export function resumeTask(id: string) {
  run("UPDATE tasks SET status = 'queued' WHERE id = ? AND status = 'paused'", id);
  emit(id);
  setImmediate(tick);
}

export function retryTask(id: string, providerId?: string | null, options: { deferEvents?: boolean } = {}) {
  const r = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!r) throw new Error('任务不存在');
  if (running.has(id)) throw new Error('任务仍在结束处理中，请稍后重试');
  if (!['failed', 'canceled', 'succeeded'].includes(r.status)) throw new Error('只有已结束的任务可以重试');
  if (r.status === 'succeeded') {
    // 成功的任务「再来一次」= 复制成新任务，保留原结果
    const nextMeta = detachTaskBatchMeta(parseJson<Record<string, unknown>>(r.meta, {}));
    if (providerId && providerId !== (r.forced_provider || r.provider_id)) {
      const model = getModel(r.model_id);
      const endpoint = model?.endpoints.filter(entry => entry.enabled && entry.providerId === providerId).sort((a, b) => a.priority - b.priority)[0];
      if (!endpoint) throw new Error('该模型没有配置所选供应商的可用入口');
      nextMeta.generation = { ...(nextMeta.generation as Record<string, unknown> || {}), endpointId: endpoint.id, upstreamModel: endpoint.upstreamModel || model?.name };
    }
    return createTask({
      modelId: r.model_id,
      providerId: providerId === undefined ? r.forced_provider : providerId,
      prompt: r.prompt,
      negativePrompt: r.negative_prompt,
      params: parseJson(r.params, {}),
      refs: parseJson(r.refs, []),
      projectId: r.project_id,
      source: r.source,
      meta: nextMeta,
    }, options);
  }
  const meta = parseJson<Record<string, unknown>>(r.meta, {});
  const snapshot = r.status === 'failed' ? comfySnapshot(r) : null;
  const archived = parseJson<Record<string, any>>(r.response, {});
  const latestRequest = snapshot ? { ...snapshot.request, ...archived.request } : null;
  const history = archived.response?.history || archived.response;
  const executionFailed = history?.status?.status_str === 'error'
    || (history?.status?.messages || []).some((message: any) => Array.isArray(message)
      && ['execution_error', 'execution_interrupted'].includes(message[0]));
  // 传输中断、超时和结果下载失败先恢复同一 prompt；明确拒绝或执行失败才重新生成。
  const resume = Boolean(snapshot && latestRequest?.submissionState !== 'rejected' && !executionFailed);
  if (resume && providerId && providerId !== snapshot!.providerId) {
    throw new Error('原 ComfyUI 任务尚需确认状态，请先使用原供应商恢复查询');
  }
  if (resume) meta.comfyui = { ...snapshot!, request: latestRequest! };
  else delete meta.comfyui;
  if (providerId && providerId !== (r.forced_provider || r.provider_id) && meta.generation) {
    const model = getModel(r.model_id);
    const endpoint = model?.endpoints.filter(entry => entry.enabled && entry.providerId === providerId).sort((a, b) => a.priority - b.priority)[0];
    if (!endpoint) throw new Error('该模型没有配置所选供应商的可用入口');
    meta.generation = { ...(meta.generation as Record<string, unknown>), endpointId: endpoint.id, upstreamModel: endpoint.upstreamModel || model?.name };
  }
  update('tasks', id, {
    status: 'queued',
    error: resume ? '正在恢复原 ComfyUI 任务，仅查询已有结果，不重复提交' : '',
    finished_at: null,
    forced_provider: providerId === undefined ? r.forced_provider : providerId,
    created_at: nowIso(),
    meta,
    response: resume ? r.response : {},
  });
  if (!options.deferEvents) { emit(id); setImmediate(tick); }
  return getTask(id);
}

export async function pullTaskImages(id: string, customUrls?: string[]) {
  const r = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!r) throw new Error('任务不存在');
  if (running.has(id)) throw new Error('任务正在执行中，无法手动拉取');

  const respObj = parseJson<any>(r.response, {});
  const { provider, baseUrl } = resolveTaskBaseUrl(r, respObj);
  const extracted = extractTaskPullCandidates(r);

  const manualList = (Array.isArray(customUrls) ? customUrls : [])
    .map((u) => String(u || '').trim())
    .filter(Boolean);

  const targets: PullCandidate[] = manualList.length
    ? manualList.map((raw) => {
      const url = resolveImageUrl(raw, baseUrl);
      const matched = extracted.find((c) => c.url === url || c.rawUrl === raw);
      return { url, rawUrl: raw, revisedPrompt: matched?.revisedPrompt || '' };
    })
    : extracted;

  // 去重
  const deduped: PullCandidate[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    if (!t.url || seen.has(t.url)) continue;
    seen.add(t.url);
    deduped.push(t);
  }
  if (!deduped.length) {
    throw new Error('该任务没有可拉取的结果图链接，请手动粘贴完整图片 URL');
  }

  const images: GenImage[] = [];
  const failed: { url: string; error: string }[] = [];
  for (const item of deduped) {
    try {
      const { buf, type, resolvedUrl } = await downloadRemoteImage(item.url, {
        provider,
        baseUrl,
        label: '手动拉取结果图',
      });
      images.push({
        buf,
        type,
        revisedPrompt: item.revisedPrompt || '',
        sourceUrl: resolvedUrl,
      });
    } catch (err: any) {
      failed.push({ url: item.url, error: err?.message || '下载失败' });
    }
  }

  if (!images.length) {
    const detail = failed.map((f) => `${f.error}`).join('；');
    throw new Error(`拉取失败：${detail || '无法获取任何图片'}`);
  }

  const params = parseJson<GenParams>(r.params, {});
  const refs = parseJson<RefItem[]>(r.refs, []);
  const model = r.model_id ? getModel(r.model_id) : null;
  const existingIds = parseJson<number[]>(r.image_ids, []);

  const newIds = saveGenerated(images, {
    taskId: r.id,
    projectId: r.project_id,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    model: r.model_name || model?.name || '',
    modelId: r.model_id || model?.id || null,
    provider: r.provider_id || provider?.id || '',
    mode: refs.length ? 'edit' : 'generate',
    size: String(params.size || ''),
    params: {
      ...params,
      model: r.model_name || model?.name || '',
      provider: r.provider_id || provider?.id || '',
      providerName: provider?.name || '',
      request: respObj?.request,
      pulledManually: true,
    },
    response: {
      ...(respObj?.response && typeof respObj.response === 'object' ? respObj.response : {}),
      pulledManually: true,
      pulledUrls: images.map((img) => img.sourceUrl).filter(Boolean),
    },
    refs,
    elapsed: r.elapsed || 0,
  });

  const mergedIds = [...new Set([...existingIds, ...newIds])];
  const warningError = failed.length
    ? `已手动拉取 ${newIds.length} 张，另有 ${failed.length} 张拉取失败（${failed[0].error}）`
    : '';

  update('tasks', id, {
    status: 'succeeded',
    error: warningError,
    image_ids: mergedIds,
    finished_at: r.finished_at || nowIso(),
  });

  emit(id);
  broadcast('images', { taskId: id, ids: newIds, meta: parseJson(r.meta, {}) });
  return {
    task: getTask(id)!,
    imageIds: newIds,
    images: imagesByIds(newIds),
    failed,
  };
}

export function deleteTask(id: string) {
  cancelTask(id);
  run('DELETE FROM tasks WHERE id = ?', id);
  broadcast('task-deleted', { id });
}

export function clearTasks(statuses: string[]) {
  const allowed = statuses.filter((s) => ['succeeded', 'failed', 'canceled'].includes(s));
  if (!allowed.length) return 0;
  const r = run(`DELETE FROM tasks WHERE status IN (${allowed.map(() => '?').join(',')})`, ...allowed);
  broadcast('tasks-cleared', { statuses: allowed });
  return Number(r.changes);
}

/** ComfyUI 在独立进程中继续执行，恢复其原 prompt；其他请求按原逻辑结束。 */
export function recoverOnBoot() {
  for (const task of all("SELECT * FROM tasks WHERE status = 'running'")) {
    const snapshot = comfySnapshot(task);
    const provider = snapshot ? getProvider(snapshot.providerId) : null;
    if (snapshot && provider?.options.type === 'comfyui') {
      update('tasks', task.id, {
        status: 'queued', error: '服务已重启，正在恢复 ComfyUI 任务状态', finished_at: null,
      });
    } else {
      update('tasks', task.id, {
        status: 'failed', error: '服务重启，任务中断（可点重试）', finished_at: nowIso(),
      });
    }
  }
}

// 兜底：定时检查（供应商密钥补上 / 并发调大后能继续跑）
setInterval(() => tick(), 3000).unref();

export function isProviderBusy(pid: string) {
  return busyCount(pid);
}

export { getProvider };

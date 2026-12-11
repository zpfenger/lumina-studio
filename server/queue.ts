import { all, get, run, insert, update, parseJson, nowIso, uid } from './db.ts';
import { queueSettings } from './settings.ts';
import { broadcast } from './events.ts';
import { getModel, getProvider, listProviders, runGeneration, GenError, type GenParams, type RefItem, type Model, type Endpoint, type Provider, type GenImage } from './providers.ts';
import { saveGenerated, imagesByIds, refUrl } from './images.ts';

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

export function rowToTask(r: any, withImages = true) {
  const imageIds = parseJson<number[]>(r.image_ids, []);
  return {
    id: r.id,
    status: r.status as TaskStatus,
    modelId: r.model_id,
    modelName: r.model_name,
    providerId: r.provider_id,
    forcedProvider: r.forced_provider,
    prompt: r.prompt,
    negativePrompt: r.negative_prompt,
    params: parseJson<GenParams>(r.params, {}),
    refs: parseJson<RefItem[]>(r.refs, []).map((ref) => ({ ...ref, url: refUrl(ref) })),
    projectId: r.project_id,
    source: r.source,
    meta: parseJson<Record<string, unknown>>(r.meta, {}),
    error: r.error,
    attempts: r.attempts,
    imageIds,
    images: withImages ? imagesByIds(imageIds) : [],
    response: parseJson<unknown>(r.response, {}),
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
  const t = getTask(id);
  if (t) broadcast('task', t);
}

export function listTasks(statuses: string[] | null, limit = 300) {
  const rows = statuses?.length
    ? all(`SELECT * FROM tasks WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at DESC LIMIT ?`, ...statuses, limit)
    : all('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?', limit);
  return rows.map((r) => rowToTask(r));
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
export function createTask(input: CreateTaskInput) {
  const model = getModel(input.modelId);
  if (!model) throw new Error('模型不存在');
  if (!model.enabled) throw new Error('该模型已停用');
  const prompt = String(input.prompt || '').trim();
  if (!prompt) throw new Error('请先填写提示词');
  const refs = (input.refs || []).filter((r) => r && (r.file || r.url));
  if (refs.length && !model.caps.edit) throw new Error(`${model.name} 不支持参考图`);
  if (input.providerId && !model.endpoints.some((e) => e.providerId === input.providerId)) {
    throw new Error('该模型没有配置这个供应商入口');
  }
  const id = uid('t_');
  insert('tasks', {
    id,
    status: 'queued',
    model_id: model.id,
    model_name: model.name,
    forced_provider: input.providerId || null,
    prompt,
    negative_prompt: input.negativePrompt || '',
    params: input.params || {},
    refs: refs.slice(0, model.caps.maxRefs || 6),
    project_id: input.projectId || null,
    source: input.source || 'create',
    meta: input.meta || {},
    created_at: nowIso(),
  });
  emit(id);
  setImmediate(tick);
  return getTask(id)!;
}

/* ------------------------------------------------------------------
 * 调度
 * ------------------------------------------------------------------ */
const busyCount = (pid: string) => [...running.values()].filter((v) => v.providerId === pid).length;

function candidates(model: Model, forced: string | null): { ep: Endpoint; p: Provider }[] {
  const providers = new Map(listProviders().map((p) => [p.id, p]));
  return model.endpoints
    .filter((e) => e.enabled && (!forced || e.providerId === forced))
    .map((ep) => ({ ep, p: providers.get(ep.providerId)! }))
    .filter((x) => x.p && x.p.enabled && x.p.apiKey)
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
      const list = candidates(model, t.forced_provider);
      if (!list.length) {
        finishFail(t.id, t.forced_provider ? '指定的供应商不可用（已停用或缺少密钥）' : '该模型没有可用的供应商入口（检查 API 配置里的启用状态与密钥）');
        continue;
      }
      const free = list.find((x) => busyCount(x.p.id) < Math.max(1, x.p.concurrency));
      if (!free) continue; // 都在忙，等下一轮
      start(t, model, free.ep, free.p);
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
  const controller = new AbortController();
  const slot = { controller, providerId: p.id, canceled: false };
  running.set(t.id, slot);
  const startedAt = Date.now();
  update('tasks', t.id, {
    status: 'running',
    provider_id: p.id,
    attempts: (t.attempts || 0) + 1,
    error: '',
    started_at: nowIso(),
    finished_at: null,
    estimate_ms: estimateFor(model.name, p.id),
  });
  emit(t.id);

  const params = parseJson<GenParams>(t.params, {});
  const refs = parseJson<RefItem[]>(t.refs, []);
  const upstreamModel = ep.upstreamModel || model.name;

  (async () => {
    try {
      // 不认 n 的通道：按张数串行请求
      const n = Math.max(1, Number(params.n) || 1);
      const loops = p.options.sendN === false ? n : 1;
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
        });
        images.push(...last.images);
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
        response: { request: last?.request, response: last?.response, recovered: Boolean(last?.recovered) },
        elapsed,
        finished_at: nowIso(),
      });
      broadcast('images', { taskId: t.id, ids, meta: parseJson(t.meta, {}) });
    } catch (err: any) {
      const elapsed = Date.now() - startedAt;
      if (slot.canceled) {
        update('tasks', t.id, { status: 'canceled', error: '已取消', elapsed, finished_at: nowIso() });
      } else {
        const message = err?.message || '生成失败';
        const resp = err instanceof GenError ? { request: err.request, response: err.response } : {};
        const qs = queueSettings();
        const attempts = (t.attempts || 0) + 1;
        if (qs.autoRetry > 0 && attempts <= qs.autoRetry) {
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
  const r = run("UPDATE tasks SET status = 'canceled', error = '已取消', finished_at = ? WHERE id = ? AND status IN ('queued','paused')", nowIso(), id);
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

export function retryTask(id: string, providerId?: string | null) {
  const r = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!r) throw new Error('任务不存在');
  if (!['failed', 'canceled', 'succeeded'].includes(r.status)) throw new Error('只有已结束的任务可以重试');
  if (r.status === 'succeeded') {
    // 成功的任务「再来一次」= 复制成新任务，保留原结果
    return createTask({
      modelId: r.model_id,
      providerId: providerId === undefined ? r.forced_provider : providerId,
      prompt: r.prompt,
      negativePrompt: r.negative_prompt,
      params: parseJson(r.params, {}),
      refs: parseJson(r.refs, []),
      projectId: r.project_id,
      source: r.source,
      meta: parseJson(r.meta, {}),
    });
  }
  update('tasks', id, {
    status: 'queued',
    error: '',
    finished_at: null,
    forced_provider: providerId === undefined ? r.forced_provider : providerId,
    created_at: nowIso(),
  });
  emit(id);
  setImmediate(tick);
  return getTask(id);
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

/** 服务重启时，上次正在跑的任务已经断了 */
export function recoverOnBoot() {
  run("UPDATE tasks SET status = 'failed', error = '服务重启，任务中断（可点重试）', finished_at = ? WHERE status = 'running'", nowIso());
}

// 兜底：定时检查（供应商密钥补上 / 并发调大后能继续跑）
setInterval(() => tick(), 3000).unref();

export function isProviderBusy(pid: string) {
  return busyCount(pid);
}

export { getProvider };

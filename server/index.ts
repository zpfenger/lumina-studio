import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import express, { type Request, type Response, type NextFunction } from 'express';
import { ZipStream, acquireExportSlot } from './stream-export.ts';

import { PORT, HOST, OUT_DIR, TRASH_DIR, REFS_DIR, BG_DIR, DATA_DIR, WEB_DIST, MAX_BODY, IMAGE_EXT } from './config.ts';
import { db, all, get, run, insert, update, tx, parseJson, nowIso, uid } from './db.ts';
import { getSetting, setSetting, queueSettings } from './settings.ts';
import { proxySetting, normalizeProxyUrl, upstreamFetch } from './net.ts';
import {
  listProviders, getProvider, publicProvider, listModels, getModel,
  testProvider, discoverModels, queryQuota, downloadRemoteImage, resolveImageUrl,
  type ModelCaps, type GenImage,
} from './providers.ts';
import { accountAction, resolveAccountDriver, HttpError } from './account.ts';
import {
  queryImagesPage, getImage, facets, syncOutDir, trashImages, restoreImages, purgeImages,
  thumbnailFor, refThumbnailFor, saveRef, saveGenerated, imagesByIds,
} from './images.ts';
import {
  createTask, listTasks, getTask, taskStats, cancelTask, pauseTask, resumeTask,
  retryTask, pullTaskImages, deleteTask, clearTasks, recoverOnBoot, tick,
  publishTaskUpdates,
} from './queue.ts';
import { TaskBatchService, registerTaskBatchRoutes } from './task-batches.ts';
import { addClient, broadcast } from './events.ts';
import { runMigration } from './migrate.ts';
import { registerPromptCenter } from './prompt-center.ts';
import { registerDataTransfer } from './data-transfer.ts';
import { registerLlm } from './llm.ts';
import { createLlmImageReader } from './llm-image-reader.ts';
import { references, registerReferenceRoutes, cacheReferences } from './reference-store.ts';
import { listComfyResources, probeComfyProvider } from './comfyui.ts';
import { getComfyConfig, saveComfyConfig, comfyBaseUrl } from './comfyui-local.ts';
import { getComfyPreset } from './comfyui-presets.ts';
import { MIME, cleanKey, dataUrlToBuffer, extFromMime, sniffMime, timeStamp } from './util.ts';

const app = express();
app.use(express.json({ limit: MAX_BODY }));

/** Express 5 已自动捕获 async 错误，但封装一下更直观 */
const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

/* ------------------------------------------------------------------
 * SSE 实时事件流
 * ------------------------------------------------------------------ */
app.get('/api/events', (_req, res) => addClient(res));

/* ------------------------------------------------------------------
 * 健康状态 & 系统设置（主题 / 代理 / 队列 / 自定义背景图）
 * ------------------------------------------------------------------ */
app.get('/api/health', wrap((_req, res) => {
  res.json({
    ok: true,
    version: '2.0.0',
    outDir: OUT_DIR,
    proxy: proxySetting(),
    queue: taskStats(),
  });
}));

app.get('/api/bootstrap', wrap((_req, res) => {
  res.json({
    theme: getSetting('theme', {}),
    proxy: proxySetting(),
    queue: queueSettings(),
    providers: listProviders().map(publicProvider),
    models: listModels(),
    projects: all('SELECT * FROM projects ORDER BY created_at'),
    facets: facets(),
    stats: taskStats(),
    outDir: OUT_DIR,
  });
}));

app.get('/api/settings/:key', wrap((req, res) => {
  const k = String(req.params.key);
  res.json({ key: k, value: getSetting(k, null) });
}));

app.put('/api/settings/:key', wrap((req, res) => {
  const k = String(req.params.key);
  let val = req.body?.value ?? req.body;
  if (k === 'proxy' && val?.url) {
    val = { ...val, url: normalizeProxyUrl(val.url) };
  }
  setSetting(k, val);
  if (k === 'queue') setImmediate(tick);
  res.json({ ok: true, key: k, value: val });
}));

/** 上传自定义背景图片（落盘 data/backgrounds/，避免 localStorage 容量爆炸） */
app.post('/api/backgrounds', wrap((req, res) => {
  const dataUrl = String(req.body?.data || '');
  if (!dataUrl) throw new HttpError(400, '缺少图片数据');
  const { buf } = dataUrlToBuffer(dataUrl);
  const type = sniffMime(buf);
  const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
  const file = `bg-${hash}.${extFromMime(type)}`;
  fs.writeFileSync(path.join(BG_DIR, file), buf);
  res.json({ ok: true, file, url: `/files/backgrounds/${encodeURIComponent(file)}` });
}));

app.get('/api/backgrounds', wrap((_req, res) => {
  const files = fs.readdirSync(BG_DIR).filter((f) => IMAGE_EXT.test(f));
  res.json({ items: files.map((file) => ({ file, url: `/files/backgrounds/${encodeURIComponent(file)}` })) });
}));

app.delete('/api/backgrounds/:file', wrap((req, res) => {
  const name = path.basename(String(req.params.file));
  fs.rmSync(path.join(BG_DIR, name), { force: true });
  res.json({ ok: true });
}));

/** 打开本地输出目录或回收站目录 */
app.post('/api/open-out', wrap((req, res) => {
  const target = req.body?.target === 'trash' ? TRASH_DIR : OUT_DIR;
  fs.mkdirSync(target, { recursive: true });
  const cmd = process.platform === 'win32' ? `start "" "${target}"` : process.platform === 'darwin' ? `open "${target}"` : `xdg-open "${target}"`;
  exec(cmd, () => {});
  res.json({ ok: true, dir: target });
}));

/* ------------------------------------------------------------------
 * 供应商（API 配置）
 * ------------------------------------------------------------------ */
app.get('/api/providers', wrap((_req, res) => {
  res.json({ items: listProviders().map(publicProvider) });
}));

app.post('/api/providers', wrap((req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const baseUrl = String(b.baseUrl || '').trim().replace(/\/+$/, '');
  if (!name || !baseUrl) throw new HttpError(400, '请填写名称和 Base URL');
  const id = String(b.id || '').trim() || uid('pv_');
  const now = nowIso();
  const options = b.options && typeof b.options === 'object' && !Array.isArray(b.options) ? b.options : {};
  if (options.type !== undefined && !['openai-compatible', 'comfyui'].includes(options.type)) {
    throw new HttpError(400, '未知的供应商类型');
  }
  const comfy = options.type === 'comfyui';
  insert('providers', {
    id,
    name,
    base_url: baseUrl,
    api_path: String(b.apiPath ?? (comfy ? '' : '/v1')).trim(),
    api_key: cleanKey(b.apiKey || ''),
    enabled: b.enabled === false ? 0 : 1,
    concurrency: Math.max(1, Number(b.concurrency) || (comfy ? 1 : 2)),
    use_proxy: (b.useProxy ?? !comfy) ? 1 : 0,
    options,
    note: String(b.note || ''),
    sort: Number(b.sort) || 100,
    created_at: now,
    updated_at: now,
  });
  res.json({ item: publicProvider(getProvider(id)!) });
}));

app.patch('/api/providers/:id', wrap((req, res) => {
  const id = String(req.params.id);
  const cur = getProvider(id);
  if (!cur) throw new HttpError(404, '供应商不存在');
  const b = req.body || {};
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (b.name !== undefined) patch.name = String(b.name).trim();
  if (b.baseUrl !== undefined) patch.base_url = String(b.baseUrl).trim().replace(/\/+$/, '');
  if (b.apiPath !== undefined) patch.api_path = String(b.apiPath).trim();
  if (typeof b.apiKey === 'string' && b.apiKey !== '') patch.api_key = cleanKey(b.apiKey);
  if (b.clearKey === true) patch.api_key = '';
  if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
  if (b.concurrency !== undefined) patch.concurrency = Math.max(1, Number(b.concurrency) || 1);
  if (b.useProxy !== undefined) patch.use_proxy = b.useProxy ? 1 : 0;
  if (b.options !== undefined) {
    if (!b.options || typeof b.options !== 'object' || Array.isArray(b.options)) throw new HttpError(400, '无效的供应商选项');
    if (b.options.type !== undefined && !['openai-compatible', 'comfyui'].includes(b.options.type)) throw new HttpError(400, '未知的供应商类型');
    patch.options = { ...cur.options, ...b.options };
    if (b.options.type === 'comfyui' && cur.options.type !== 'comfyui') {
      if (b.apiPath === undefined) patch.api_path = '';
      if (b.useProxy === undefined) patch.use_proxy = 0;
      if (b.concurrency === undefined) patch.concurrency = 1;
    }
  }
  if (b.note !== undefined) patch.note = String(b.note);
  if (b.sort !== undefined) patch.sort = Number(b.sort);
  update('providers', id, patch);
  setImmediate(tick);
  res.json({ item: publicProvider(getProvider(id)!) });
}));

app.delete('/api/providers/:id', wrap((req, res) => {
  run('DELETE FROM providers WHERE id = ?', String(req.params.id));
  res.json({ ok: true });
}));

app.post('/api/providers/:id/test', wrap(async (req, res) => {
  const p = getProvider(String(req.params.id));
  if (!p) throw new HttpError(404, '供应商不存在');
  res.json(await testProvider(p));
}));

app.post('/api/providers/:id/discover', wrap(async (req, res) => {
  const p = getProvider(String(req.params.id));
  if (!p) throw new HttpError(404, '供应商不存在');
  // PixelGate 已登录时优先用账号接口拿生图分类清单
  if (p.options.account === 'pixelgate') {
    try {
      const acc = await accountAction(p.id, 'models', 'GET', null);
      if (acc.models?.length) return res.json({ models: acc.models, source: `${p.baseUrl}/api/me/models` });
    } catch { /* 未登录退回 /v1/models */ }
  }
  res.json(await discoverModels(p));
}));

app.get('/api/providers/:id/comfyui-loras', wrap(async (req, res) => {
  const p = getProvider(String(req.params.id));
  if (!p) throw new HttpError(404, '供应商不存在');
  if (p.options.type !== 'comfyui') throw new HttpError(400, '仅 ComfyUI 供应商支持本地模型资源列表');
  res.json(await listComfyResources(p));
}));

app.get('/api/providers/:id/comfyui-resources', wrap(async (req, res) => {
  const p = getProvider(String(req.params.id));
  if (!p) throw new HttpError(404, '供应商不存在');
  if (p.options.type !== 'comfyui') throw new HttpError(400, '仅 ComfyUI 供应商支持本地模型资源列表');
  res.json(await listComfyResources(p));
}));

/* ------------------------------------------------------------------
 * 本地 ComfyUI 配置（主机 / 端口）
 * ------------------------------------------------------------------ */
function comfyConfigPayload() {
  const config = getComfyConfig();
  return {
    config,
    baseUrl: comfyBaseUrl(config),
    providerId: 'comfyui-local',
    providerExists: Boolean(get('SELECT id FROM providers WHERE id = ?', 'comfyui-local')),
  };
}

app.get('/api/comfyui/config', wrap((_req, res) => { res.json(comfyConfigPayload()); }));

app.put('/api/comfyui/config', wrap((req, res) => {
  saveComfyConfig(req.body || {});
  broadcast('providers', {});
  res.json(comfyConfigPayload());
}));

app.post('/api/comfyui/test', wrap(async (_req, res) => {
  const config = getComfyConfig();
  const provider = getProvider('comfyui-local') ?? {
    id: 'comfyui-local', name: '本地 ComfyUI', baseUrl: comfyBaseUrl(config), apiPath: '', apiKey: '',
    enabled: true, concurrency: 1, useProxy: false, options: { type: 'comfyui' as const }, note: '',
    sort: 0, createdAt: '', updatedAt: '',
  };
  const probe = await probeComfyProvider({ ...provider, baseUrl: comfyBaseUrl(config) });
  res.json(probe);
}));

app.get('/api/providers/:id/quota', wrap(async (req, res) => {
  const p = getProvider(String(req.params.id));
  if (!p) throw new HttpError(404, '供应商不存在');
  const driver = resolveAccountDriver(p);
  if (driver) {
    try {
      const acc = await accountAction(p.id, 'account', 'GET', null);
      return res.json({
        supported: true,
        account: true,
        driver,
        balance: acc.balance,
        unit: acc.unit || '',
        currencyPrefix: acc.currencyPrefix || '',
        checkedInToday: acc.checkedInToday,
        streakDays: acc.streakDays,
        chances: acc.chances,
        detail: acc.detail,
        user: acc.user,
        username: acc.username,
        text: p.options.quotaText || '',
      });
    } catch (e: any) {
      // 若该通道同时配置了 API Key 级别的额度接口（如 mengmaai 的 /v1/usage），未登录时优雅回退查询余额
      if (p.options.quotaPath && p.apiKey) {
        try {
          return res.json(await queryQuota(p));
        } catch { /* fall through */ }
      }
      return res.json({ supported: false, text: e.message || '未登录账号' });
    }
  }
  res.json(await queryQuota(p));
}));

/** 账号型通道操作（PixelGate 登录 / 签到 / 密钥 / 余额） */
app.all('/api/providers/:id/account/:action', wrap(async (req, res) => {
  const result = await accountAction(String(req.params.id), String(req.params.action), req.method, req.body);
  res.json(result);
}));

/* ------------------------------------------------------------------
 * 模型与多供应商入口（一个模型可挂多个供应商，按优先级路由）
 * ------------------------------------------------------------------ */
app.get('/api/models', wrap((_req, res) => {
  res.json({ items: listModels() });
}));

function defaultCaps(): ModelCaps {
  return {
    sizes: [
      { group: '常用', value: '1024x1024', label: '1:1', w: 1, h: 1 },
      { group: '常用', value: '1280x720', label: '16:9', w: 16, h: 9 },
      { group: '常用', value: '720x1280', label: '9:16', w: 9, h: 16 },
      { group: '常用', value: '864x1152', label: '3:4', w: 3, h: 4 },
      { group: '常用', value: '1152x864', label: '4:3', w: 4, h: 3 },
    ],
    customSize: false,
    qualities: ['auto', 'low', 'medium', 'high'],
    formats: ['auto', 'png', 'jpeg', 'webp'],
    backgrounds: [],
    maxCount: 4,
    edit: true,
    maxRefs: 4,
    negativePrompt: false,
  };
}

app.post('/api/models', wrap((req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) throw new HttpError(400, '请填写模型名称');
  const id = String(b.id || '').trim() || uid('m_');
  const now = nowIso();
  tx(() => {
    insert('models', {
      id,
      name,
      description: String(b.description || ''),
      tag: String(b.tag || ''),
      group_name: String(b.group || '自定义'),
      enabled: b.enabled === false ? 0 : 1,
      sort: Number(b.sort) || 100,
      caps: b.caps || defaultCaps(),
      created_at: now,
    });
    if (Array.isArray(b.endpoints)) {
      b.endpoints.forEach((ep: any, idx: number) => {
        if (!ep?.providerId) return;
        insert('model_endpoints', {
          id: uid('ep_'),
          model_id: id,
          provider_id: ep.providerId,
          upstream_model: ep.upstreamModel || name,
          priority: Number(ep.priority) || idx + 1,
          enabled: ep.enabled === false ? 0 : 1,
        });
      });
    }
  });
  res.json({ item: getModel(id) });
}));

app.patch('/api/models/:id', wrap((req, res) => {
  const id = String(req.params.id);
  const cur = getModel(id);
  if (!cur) throw new HttpError(404, '模型不存在');
  const b = req.body || {};
  tx(() => {
    const patch: Record<string, unknown> = {};
    if (b.name !== undefined) patch.name = String(b.name).trim();
    if (b.description !== undefined) patch.description = String(b.description);
    if (b.tag !== undefined) patch.tag = String(b.tag);
    if (b.group !== undefined) patch.group_name = String(b.group);
    if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
    if (b.sort !== undefined) patch.sort = Number(b.sort);
    if (b.caps !== undefined) patch.caps = b.caps;
    update('models', id, patch);

    if (Array.isArray(b.endpoints)) {
      run('DELETE FROM model_endpoints WHERE model_id = ?', id);
      b.endpoints.forEach((ep: any, idx: number) => {
        if (!ep?.providerId) return;
        insert('model_endpoints', {
          id: ep.id || uid('ep_'),
          model_id: id,
          provider_id: ep.providerId,
          upstream_model: ep.upstreamModel || b.name || cur.name,
          priority: Number(ep.priority) || idx + 1,
          enabled: ep.enabled === false ? 0 : 1,
        });
      });
    }
  });
  res.json({ item: getModel(id) });
}));

app.delete('/api/models/:id', wrap((req, res) => {
  run('DELETE FROM models WHERE id = ?', String(req.params.id));
  res.json({ ok: true });
}));

/** 从模型发现一键导入/绑定到指定供应商 */
app.post('/api/providers/:id/import-models', wrap((req, res) => {
  const pid = String(req.params.id);
  const p = getProvider(pid);
  if (!p) throw new HttpError(404, '供应商不存在');
  const names: string[] = Array.isArray(req.body?.models) ? req.body.models : [];
  const now = nowIso();
  let created = 0;
  let bound = 0;
  tx(() => {
    for (const raw of names) {
      const name = String(raw || '').trim();
      if (!name) continue;
      const preset = p.options.type === 'comfyui' ? getComfyPreset(name) : undefined;
      if (p.options.type === 'comfyui' && !preset) throw new HttpError(400, `未知的 ComfyUI 工作流：${name}`);
      const displayName = preset?.name || name;
      let existing = get<{ id: string }>('SELECT m.id FROM models m JOIN model_endpoints e ON e.model_id = m.id WHERE e.provider_id = ? AND e.upstream_model = ?', pid, name)
        || get<{ id: string }>('SELECT id FROM models WHERE name = ?', displayName);
      if (!existing) {
        const mid = uid('m_');
        insert('models', {
          id: mid,
          name: displayName,
          description: preset?.description || `从 ${p.name} 发现`,
          tag: '发现',
          group_name: p.name,
          enabled: 1,
          sort: 200,
          caps: preset?.caps || defaultCaps(),
          created_at: now,
        });
        existing = { id: mid };
        created += 1;
      }
      const hasEp = get('SELECT id FROM model_endpoints WHERE model_id = ? AND provider_id = ?', existing.id, pid);
      if (!hasEp) {
        const cnt = get<{ n: number }>('SELECT COUNT(*) AS n FROM model_endpoints WHERE model_id = ?', existing.id)?.n || 0;
        insert('model_endpoints', {
          id: uid('ep_'),
          model_id: existing.id,
          provider_id: pid,
          upstream_model: name,
          priority: cnt + 1,
          enabled: 1,
        });
        bound += 1;
      }
    }
  });
  res.json({ ok: true, created, bound, items: listModels() });
}));

/* ------------------------------------------------------------------
 * 项目（用于图片归类）
 * ------------------------------------------------------------------ */
app.get('/api/projects', wrap((_req, res) => {
  const rows = all(`
    SELECT p.*, (SELECT COUNT(*) FROM images i WHERE i.project_id = p.id AND i.deleted_at IS NULL) AS count
    FROM projects p ORDER BY p.created_at
  `);
  res.json({ items: rows });
}));

app.post('/api/projects', wrap((req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw new HttpError(400, '请填写项目名称');
  const id = uid('proj_');
  const now = nowIso();
  insert('projects', { id, name, color: String(req.body?.color || '#6366f1'), created_at: now });
  res.json({ item: get('SELECT * FROM projects WHERE id = ?', id) });
}));

app.patch('/api/projects/:id', wrap((req, res) => {
  const id = String(req.params.id);
  const patch: Record<string, unknown> = {};
  if (req.body?.name !== undefined) patch.name = String(req.body.name).trim();
  if (req.body?.color !== undefined) patch.color = String(req.body.color);
  update('projects', id, patch);
  res.json({ item: get('SELECT * FROM projects WHERE id = ?', id) });
}));

app.delete('/api/projects/:id', wrap((req, res) => {
  const id = String(req.params.id);
  run('UPDATE images SET project_id = NULL WHERE project_id = ?', id);
  run('DELETE FROM projects WHERE id = ?', id);
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------
 * 参考图上传
 * ------------------------------------------------------------------ */
registerReferenceRoutes(app);
app.post('/api/refs', wrap((req, res) => {
  const data = String(req.body?.data || '');
  if (!data) throw new HttpError(400, '缺少图片数据');
  const saved = saveRef(data, req.body?.name);
  broadcast('references', {});
  res.json({ item: { ...saved, name: req.body?.name || saved.file } });
}));

/* ------------------------------------------------------------------
 * 任务中心
 * ------------------------------------------------------------------ */
const taskBatches = new TaskBatchService({
  db, getModel, getProvider, getTask,
  insertTask: input => createTask(input, { deferEvents: true }),
  publishTasks: tasks => publishTaskUpdates(tasks.map(task => task.id)),
  cancelTask,
  deleteTask,
  resumeComfyTask: (id, providerId) => {
    const task = retryTask(id, providerId, { deferEvents: true });
    if (!task) throw new HttpError(404, '任务不存在');
    return task;
  },
});
registerTaskBatchRoutes(app, taskBatches, { prepareReferences: cacheReferences });

app.get('/api/tasks', wrap((req, res) => {
  const status = String(req.query.status || '').trim();
  const statuses = status ? status.split(',').filter(Boolean) : null;
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
  res.json({ items: listTasks(statuses, limit), stats: taskStats() });
}));

app.post('/api/tasks', wrap(async (req, res) => {
  const b = req.body || {};
  const task = createTask({
    modelId: String(b.modelId || ''),
    providerId: b.providerId || null,
    prompt: String(b.prompt || ''),
    negativePrompt: String(b.negativePrompt || ''),
    params: b.params || {},
    refs: await cacheReferences(Array.isArray(b.refs) ? b.refs : []),
    projectId: b.projectId || null,
    source: String(b.source || 'create'),
    meta: b.meta || {},
  });
  res.json({ item: task });
}));

app.get('/api/tasks/:id', wrap((req, res) => {
  const t = getTask(String(req.params.id));
  if (!t) throw new HttpError(404, '任务不存在');
  res.json({ item: t });
}));

app.post('/api/tasks/:id/cancel', wrap((req, res) => {
  cancelTask(String(req.params.id));
  res.json({ ok: true, item: getTask(String(req.params.id)) });
}));

app.post('/api/tasks/:id/pause', wrap((req, res) => {
  pauseTask(String(req.params.id));
  res.json({ ok: true, item: getTask(String(req.params.id)) });
}));

app.post('/api/tasks/:id/resume', wrap((req, res) => {
  resumeTask(String(req.params.id));
  res.json({ ok: true, item: getTask(String(req.params.id)) });
}));

app.post('/api/tasks/:id/retry', wrap((req, res) => {
  const item = retryTask(String(req.params.id), req.body?.providerId);
  res.json({ ok: true, item });
}));

/** 手动拉取任务响应里已生成但下载失败的结果图（也可指定自定义链接列表） */
app.post('/api/tasks/:id/pull', wrap(async (req, res) => {
  const rawUrls: string[] = [];
  if (typeof req.body?.url === 'string' && req.body.url.trim()) rawUrls.push(req.body.url.trim());
  if (Array.isArray(req.body?.urls)) {
    for (const u of req.body.urls) {
      if (typeof u === 'string' && u.trim()) rawUrls.push(u.trim());
    }
  }
  const result = await pullTaskImages(String(req.params.id), rawUrls.length ? rawUrls : undefined);
  res.json({ ok: true, item: result.task, imageIds: result.imageIds, images: result.images, failed: result.failed, facets: facets() });
}));

app.delete('/api/tasks/:id', wrap((req, res) => {
  deleteTask(String(req.params.id));
  res.json({ ok: true });
}));

app.post('/api/tasks/clear', wrap((req, res) => {
  const statuses = Array.isArray(req.body?.statuses) ? req.body.statuses : ['succeeded', 'failed', 'canceled'];
  const deleted = clearTasks(statuses);
  res.json({ ok: true, deleted });
}));

/* ------------------------------------------------------------------
 * 图片库
 * ------------------------------------------------------------------ */
app.get('/api/images/facets', wrap((_req, res) => {
  res.json({ facets: facets() });
}));

app.get('/api/images', wrap((req, res) => {
  const q = req.query;
  const rawLimit = Number(q.limit);
  const rawOffset = Number(q.offset);
  const wantFacets = q.facets !== '0' && q.facets !== 'false';
  const page = queryImagesPage({
    q: String(q.q || '').trim() || undefined,
    model: String(q.model || '').trim() || undefined,
    provider: String(q.provider || '').trim() || undefined,
    project: String(q.project || '').trim() || undefined,
    ratio: String(q.ratio || '').trim() || undefined,
    tag: String(q.tag || '').trim() || undefined,
    favorite: q.favorite === '1' || q.favorite === 'true',
    trash: q.trash === '1' || q.trash === 'true',
    hasPrompt: q.hasPrompt === '1' || q.hasPrompt === 'true',
    from: String(q.from || '').trim() || undefined,
    to: String(q.to || '').trim() || undefined,
    sort: String(q.sort || 'newest'),
    limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined,
    offset: Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : undefined,
  });
  res.json(wantFacets ? { ...page, facets: facets() } : page);
}));

app.post('/api/images/sync', wrap(async (_req, res) => {
  const r = await syncOutDir();
  res.json({ ok: true, ...r, facets: facets() });
}));

/** 手动通过 URL 拉取远程图片到本地图库（支持单条或多行 URL，自动匹配供应商代理/鉴权） */
app.post('/api/images/pull', wrap(async (req, res) => {
  const b = req.body || {};
  const rawList: string[] = [];
  if (typeof b.url === 'string') {
    for (const line of b.url.split(/[\r\n]+/)) {
      const s = line.trim();
      if (s) rawList.push(s);
    }
  }
  if (Array.isArray(b.urls)) {
    for (const u of b.urls) {
      if (typeof u !== 'string') continue;
      for (const line of u.split(/[\r\n]+/)) {
        const s = line.trim();
        if (s) rawList.push(s);
      }
    }
  }

  const provider = b.providerId ? getProvider(String(b.providerId)) : null;
  const allProviders = listProviders();
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const resolved = resolveImageUrl(raw, provider?.baseUrl || null);
    if (!/^https?:\/\//i.test(resolved)) {
      throw new HttpError(400, `无效的图片链接：${raw}${raw.startsWith('/') ? '（相对路径请先选择对应的供应商）' : ''}`);
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      deduped.push(resolved);
    }
  }
  if (!deduped.length) throw new HttpError(400, '请输入至少一个图片链接');
  if (deduped.length > 20) throw new HttpError(400, '单次最多拉取 20 张图片');

  const images: GenImage[] = [];
  const failed: { url: string; error: string }[] = [];
  let matchedProvider = provider;

  for (const targetUrl of deduped) {
    let p = provider;
    if (!p) {
      try {
        const origin = new URL(targetUrl).origin;
        p = allProviders.find((cand) => {
          try { return new URL(cand.baseUrl).origin === origin; } catch { return false; }
        }) || null;
      } catch { /* ignore */ }
    }
    if (p && !matchedProvider) matchedProvider = p;
    try {
      const { buf, type, resolvedUrl } = await downloadRemoteImage(targetUrl, {
        provider: p,
        useProxy: typeof b.useProxy === 'boolean' ? b.useProxy : undefined,
        label: '手动拉取图片',
      });
      images.push({ buf, type, revisedPrompt: '', sourceUrl: resolvedUrl });
    } catch (err: any) {
      failed.push({ url: targetUrl, error: err?.message || '下载失败' });
    }
  }

  if (!images.length) {
    throw new HttpError(502, `拉取失败：${failed[0]?.error || '无法下载图片'}`);
  }

  const prompt = String(b.prompt || '').trim();
  const model = String(b.model || '').trim();
  const projectId = b.projectId ? String(b.projectId) : null;
  const ids = saveGenerated(images, {
    taskId: null,
    projectId,
    prompt,
    negativePrompt: '',
    model,
    modelId: null,
    provider: matchedProvider?.id || '',
    mode: 'import',
    size: '',
    params: {
      pulledManually: true,
      sourceUrls: images.map((img) => img.sourceUrl).filter(Boolean),
    },
    response: {
      pulledManually: true,
      urls: images.map((img) => img.sourceUrl).filter(Boolean),
    },
    refs: [],
    elapsed: 0,
  });

  if (b.note && String(b.note).trim()) {
    const note = String(b.note).trim();
    for (const id of ids) run('UPDATE images SET note = ? WHERE id = ?', note, id);
  }

  broadcast('images', { taskId: '', ids, meta: { source: 'manual-pull' } });
  res.json({ ok: true, ids, items: imagesByIds(ids), failed, facets: facets() });
}));

app.get('/api/images/:id', wrap((req, res) => {
  const item = getImage(Number(req.params.id));
  if (!item) throw new HttpError(404, '图片不存在');
  res.json({ item });
}));

app.patch('/api/images/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  tx(() => {
    const patch: Record<string, unknown> = {};
    if (b.favorite !== undefined) patch.favorite = b.favorite ? 1 : 0;
    if (b.projectId !== undefined) patch.project_id = b.projectId || null;
    if (b.note !== undefined) patch.note = String(b.note);
    update('images', id, patch);
    if (Array.isArray(b.tags)) {
      run('DELETE FROM image_tags WHERE image_id = ?', id);
      const unique = [...new Set(b.tags.map((t: unknown) => String(t || '').trim()).filter(Boolean))];
      for (const tag of unique) run('INSERT OR IGNORE INTO image_tags (image_id, tag) VALUES (?, ?)', id, tag);
    }
  });
  res.json({ item: getImage(id) });
}));

/** 批量操作：收藏 / 标签 / 移动项目 / 移入回收站 / 恢复 / 永久删除 */
app.post('/api/images/batch', wrap((req, res) => {
  const ids: number[] = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isFinite);
  const action = String(req.body?.action || '');
  if (!ids.length) throw new HttpError(400, '请先选择图片');
  let affected = 0;
  if (action === 'trash') affected = trashImages(ids);
  else if (action === 'restore') affected = restoreImages(ids);
  else if (action === 'purge') affected = purgeImages(ids);
  else if (action === 'favorite') {
    const val = req.body?.value ? 1 : 0;
    tx(() => { for (const id of ids) { run('UPDATE images SET favorite = ? WHERE id = ?', val, id); affected += 1; } });
  } else if (action === 'project') {
    const pid = req.body?.projectId || null;
    tx(() => { for (const id of ids) { run('UPDATE images SET project_id = ? WHERE id = ?', pid, id); affected += 1; } });
  } else if (action === 'addTag') {
    const tag = String(req.body?.tag || '').trim();
    if (!tag) throw new HttpError(400, '请输入标签');
    tx(() => { for (const id of ids) { run('INSERT OR IGNORE INTO image_tags (image_id, tag) VALUES (?, ?)', id, tag); affected += 1; } });
  } else {
    throw new HttpError(400, `未知批量操作 ${action}`);
  }
  res.json({ ok: true, affected, facets: facets() });
}));

/** 批量打包 ZIP 下载（流式写入响应，限制单次数量与总体积，避免大内存分配） */
const MAX_ZIP_PACK_FILES = 2000;
const MAX_ZIP_PACK_BYTES = 500 * 1024 * 1024;
app.post('/api/images/download-zip', (req, res, next) => {
  let release: (() => void) | undefined;
  try {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isFinite))];
    if (!ids.length) throw new HttpError(400, '请先选择图片');
    if (ids.length > MAX_ZIP_PACK_FILES) throw new HttpError(400, `单次最多打包 ${MAX_ZIP_PACK_FILES} 张图片，请分批下载`);
    const rows = all<{ file: string }>(`SELECT file FROM images WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL`, ...ids);
    const seen = new Set<string>();
    const files: { name: string; full: string }[] = [];
    let total = 0;
    for (const row of rows) {
      if (seen.has(row.file)) continue;
      seen.add(row.file);
      const full = path.join(OUT_DIR, row.file);
      let stat: fs.Stats;
      try { stat = fs.statSync(full); } catch { continue; }
      if (!stat.isFile()) continue;
      total += stat.size;
      if (total > MAX_ZIP_PACK_BYTES) throw new HttpError(400, `所选图片总大小超过 ${MAX_ZIP_PACK_BYTES / 1024 / 1024} MB，请减少数量后分批下载`);
      files.push({ name: row.file, full });
    }
    if (!files.length) throw new HttpError(400, '所选图片文件不存在');
    release = acquireExportSlot();
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="lumina-${timeStamp()}.zip"`);
    const zip = new ZipStream(res);
    (async () => {
      for (const file of files) await zip.addFile(file.name, file.full);
      await zip.end();
    })().catch(() => { if (!res.destroyed) res.destroy(); }).finally(() => release?.());
  } catch (error) {
    release?.();
    next(error);
  }
});

/* ------------------------------------------------------------------
 * 提示词管理 & 版本历史 & 常用参数预设
 * ------------------------------------------------------------------ */
const promptSourceFetcher = Object.assign((url: string, init: RequestInit = {}) => {
  const requestHeaders = new Headers(init.headers);
  if (!requestHeaders.has('User-Agent')) requestHeaders.set('User-Agent', 'Lumina-Studio');
  const headers: Record<string, string> = {};
  requestHeaders.forEach((value, key) => { headers[key] = value; });
  return upstreamFetch(url, {
    ...init, headers,
    signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  }, { label: '提示词来源', attempts: 1 });
}, { useSystemCurl: true });

const promptCenter = registerPromptCenter(app, {
  db,
  mediaDir: path.join(DATA_DIR, 'prompt-images'),
  fetcher: promptSourceFetcher,
});

const llm = registerLlm(app, {
  db,
  mediaDir: path.join(DATA_DIR, 'llm-inputs'),
  fetcher: upstreamFetch,
  readImage: createLlmImageReader({ db, directories: { out: OUT_DIR, refs: REFS_DIR, 'prompt-images': path.join(DATA_DIR, 'prompt-images') }, references }),
  broadcast,
  autoStart: false,
});

registerDataTransfer(app, {
  db,
  dirs: { out: OUT_DIR, refs: REFS_DIR, backgrounds: BG_DIR, 'prompt-images': path.join(DATA_DIR, 'prompt-images') },
  onImported: (type) => {
    if (type === 'config') { promptCenter.refreshSources(); llm.refresh(); setImmediate(tick); }
    if (type === 'images' || type === 'canvases') references.backfill();
    broadcast('data-imported', { type });
  },
});

/** 常用参数组合（Presets） */
app.get('/api/presets', wrap((_req, res) => {
  res.json({ items: all('SELECT * FROM presets ORDER BY created_at DESC').map((r) => ({ ...r, params: parseJson(r.params, {}) })) });
}));

app.post('/api/presets', wrap((req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw new HttpError(400, '请填写预设名称');
  const id = uid('pre_');
  insert('presets', { id, name, model_id: req.body?.modelId || null, params: req.body?.params || {}, created_at: nowIso() });
  const r = get('SELECT * FROM presets WHERE id = ?', id);
  res.json({ item: { ...r, params: parseJson(r.params, {}) } });
}));

app.delete('/api/presets/:id', wrap((req, res) => {
  run('DELETE FROM presets WHERE id = ?', String(req.params.id));
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------
 * 无限画布（多画布保存与读取）
 * ------------------------------------------------------------------ */
app.get('/api/canvases', wrap((_req, res) => {
  res.json({ items: all('SELECT id, name, created_at, updated_at FROM canvases ORDER BY updated_at DESC') });
}));

app.post('/api/canvases', wrap((req, res) => {
  const id = uid('cv_');
  const now = nowIso();
  const data = req.body?.data || { viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], groups: [] };
  insert('canvases', { id, name: String(req.body?.name || '新建画布').trim(), data, created_at: now, updated_at: now });
  res.json({ item: { id, name: String(req.body?.name || '新建画布').trim(), data, created_at: now, updated_at: now } });
}));

app.get('/api/canvases/:id', wrap((req, res) => {
  const r = get('SELECT * FROM canvases WHERE id = ?', String(req.params.id));
  if (!r) throw new HttpError(404, '画布不存在');
  res.json({ item: { ...r, data: parseJson(r.data, { viewport: { x: 0, y: 0, zoom: 1 }, nodes: [], groups: [] }) } });
}));

app.put('/api/canvases/:id', wrap((req, res) => {
  const id = String(req.params.id);
  const cur = get('SELECT id FROM canvases WHERE id = ?', id);
  if (!cur) throw new HttpError(404, '画布不存在');
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (req.body?.name !== undefined) patch.name = String(req.body.name).trim();
  if (req.body?.data !== undefined) patch.data = req.body.data;
  update('canvases', id, patch);
  res.json({ ok: true });
}));

app.delete('/api/canvases/:id', wrap((req, res) => {
  run('DELETE FROM canvases WHERE id = ?', String(req.params.id));
  res.json({ ok: true });
}));

/* ------------------------------------------------------------------
 * 静态文件服务：out 原图 / 缩略图 / 参考图 / 背景图 / 远程代理下载
 * ------------------------------------------------------------------ */
function safeServe(res: Response, dir: string, rawName: string, download = false) {
  const name = path.basename(rawName);
  if (!name || name.startsWith('.')) return res.status(400).end('Bad filename');
  const full = path.join(dir, name);
  if (!fs.existsSync(full)) return res.status(404).end('Not found');
  const ext = path.extname(name).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', download ? 'no-store' : 'public, max-age=31536000, immutable');
  if (download) {
    res.setHeader('Content-Disposition', `attachment; filename="lumina${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  fs.createReadStream(full).pipe(res);
}

app.get('/files/out/:name', (req, res) => {
  safeServe(res, OUT_DIR, String(req.params.name), req.query.download === '1');
});

app.get('/files/thumb/:name', wrap(async (req, res) => {
  const name = path.basename(String(req.params.name));
  const w = Math.min(Math.max(Number(req.query.w) || 512, 128), 1024);
  const thumb = await thumbnailFor(name, w);
  if (thumb && fs.existsSync(thumb)) {
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    fs.createReadStream(thumb).pipe(res);
    return;
  }
  safeServe(res, OUT_DIR, name, false);
}));

app.get('/files/refs/:name', (req, res) => safeServe(res, REFS_DIR, String(req.params.name)));

/** 参考图库缩略图（按需生成并缓存为 WebP），列表与选择器优先使用，详情预览仍加载原图。 */
app.get('/files/ref-thumb/:name', wrap(async (req, res) => {
  const name = path.basename(String(req.params.name));
  const w = Math.min(Math.max(Number(req.query.w) || 384, 128), 1024);
  const thumb = await refThumbnailFor(name, w);
  if (thumb && fs.existsSync(thumb)) {
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    fs.createReadStream(thumb).pipe(res);
    return;
  }
  if (!fs.existsSync(path.join(REFS_DIR, name))) return res.status(404).end('Not found');
  safeServe(res, REFS_DIR, name, false);
}));
app.get('/files/backgrounds/:name', (req, res) => safeServe(res, BG_DIR, String(req.params.name)));

/** 兼容旧链接 /api/out?name=xxx */
app.get('/api/out', (req, res) => safeServe(res, OUT_DIR, String(req.query.name || ''), req.query.download === '1'));

app.get('/api/proxy-download', wrap(async (req, res) => {
  const target = String(req.query.url || '');
  if (!/^https?:\/\//i.test(target)) throw new HttpError(400, '下载地址不合法');
  const resp = await upstreamFetch(target, {}, { label: '代理下载' });
  if (!resp.ok) throw new HttpError(resp.status, `下载失败（${resp.status}）`);
  const buf = Buffer.from(await resp.arrayBuffer());
  res.setHeader('Content-Type', resp.headers.get('content-type') || 'application/octet-stream');
  res.end(buf);
}));

/* ------------------------------------------------------------------
 * 托管构建后的前端（SPA history fallback）
 * ------------------------------------------------------------------ */
if (fs.existsSync(WEB_DIST)) {
  // 带 hash 的 assets 可以长期缓存；index.html 必须 no-cache，否则重建后浏览器还拿旧壳
  app.use(express.static(WEB_DIST, {
    maxAge: '1d',
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  // 缺失的构建产物（如重建前的旧 hash chunk）必须返回 404，不能回退成 index.html 导致 MIME 报错
  app.get(/^\/assets\//, (_req, res) => {
    res.status(404).type('text/plain').send('Asset not found (stale build chunk)');
  });
  app.get(/^\/(?!api\/|files\/|assets\/).*/, (_req, res) => {
    res.sendFile(path.join(WEB_DIST, 'index.html'), {
      headers: { 'Cache-Control': 'no-cache' },
    });
  });
}

/* ------------------------------------------------------------------
 * 统一错误处理
 * ------------------------------------------------------------------ */
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const numericStatus = Number(err?.status);
  const status = err instanceof HttpError ? err.status : (Number.isInteger(numericStatus) && numericStatus >= 400 && numericStatus < 500 ? numericStatus : 500);
  const message = err?.message || '服务器内部错误';
  if (status >= 500) console.error('  [error]', message);
  res.status(status).json({ error: { message } });
});

/* ------------------------------------------------------------------
 * 启动
 * ------------------------------------------------------------------ */
async function main() {
  await runMigration();
  references.backfill();
  recoverOnBoot();
  llm.startQueue();
  setImmediate(tick);

  const server = http.createServer(app);
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 65_000;

  let currentPort = PORT;
  let retries = 0;
  const listen = (p: number) => {
    currentPort = p;
    server.listen(p, HOST);
  };

  server.on('listening', () => {
    const link = `http://${HOST}:${currentPort}`;
    const p = proxySetting();
    console.log('');
    console.log('  ✦  Lumina Studio');
    console.log(`     Local:   ${link}`);
    console.log(`     Output:  ${OUT_DIR}`);
    console.log(`     Proxy:   ${p.enabled && p.url ? p.url : '直连'}`);
    console.log('     Ctrl + C to stop');
    console.log('');
    if (process.env.AUTO_OPEN === '1' && process.platform === 'win32') exec(`start "" "${link}"`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE' && !process.env.PORT && retries < 8) {
      retries += 1;
      setTimeout(() => listen(currentPort + 1), 80);
      return;
    }
    throw err;
  });

  listen(PORT);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

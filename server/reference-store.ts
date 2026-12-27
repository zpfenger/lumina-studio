import type { Express, Request, Response, NextFunction } from 'express';
import { db } from './db.ts';
import { OUT_DIR, REFS_DIR } from './config.ts';
import { upstreamFetch } from './net.ts';
import { ReferenceLibrary, ReferenceError, type ReferenceInput } from './references.ts';
import { broadcast } from './events.ts';

export const references = new ReferenceLibrary({ db, refsDir: REFS_DIR, outDir: OUT_DIR });
async function downloadReference(url: string): Promise<Buffer> {
  const response = await upstreamFetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new ReferenceError(`参考图下载失败（HTTP ${response.status}）`);
  if (Number(response.headers.get('content-length')) > 100 * 1024 * 1024) throw new ReferenceError('参考图超过 100 MB');
  if (!response.body) throw new ReferenceError('参考图响应为空');
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of response.body as any) { size += chunk.length; if (size > 100 * 1024 * 1024) throw new ReferenceError('参考图超过 100 MB'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
export async function cacheReferences(inputs: ReferenceInput[]) {
  const refs: ReferenceInput[] = [];
  for (const input of inputs) {
    if (!input || !['image', 'ref', 'url'].includes(input.kind)) throw new ReferenceError('参考图数据无效');
    if (!input.assetId && !input.file && input.url && /^https?:\/\//i.test(input.url)) {
      refs.push(references.toRef(references.registerBuffer(await downloadReference(input.url), { name: input.name, type: 'url', url: input.url })));
    } else refs.push(references.normalize(input));
  }
  return refs;
}
export function registerReferenceRoutes(app: Express) {
  const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve().then(() => fn(req, res)).catch(next);
  app.get('/api/references', wrap((req, res) => res.json(references.list({ q: String(req.query.q || ''), favorite: req.query.favorite === '1', recent: req.query.recent === '1', trash: req.query.trash === '1', limit: Number(req.query.limit), offset: Number(req.query.offset) }))));
  app.post('/api/references', wrap(async (req, res) => {
    const b = req.body || {}; const ref = b.data ? references.toRef(references.upload(String(b.data), b.name)) : (await cacheReferences([b.ref || b]))[0]!;
    broadcast('references', {}); res.json({ item: references.get(ref.assetId!), ref });
  }));
  app.get('/api/references/:id', wrap((req, res) => { const item = references.get(String(req.params.id)); if (!item) return res.status(404).json({ error: { message: '参考图不存在' } }); return res.json({ item, history: references.history(item.id) }); }));
  app.post('/api/references/:id/cache', wrap(async (req, res) => {
    const previous = references.get(String(req.params.id)); if (!previous) throw new ReferenceError('参考图不存在');
    if (!/^https?:\/\//i.test(previous.sourceUrl)) throw new ReferenceError('该历史参考图没有可重新缓存的外部地址');
    const item = references.repair(previous.id, await downloadReference(previous.sourceUrl)); broadcast('references', {}); res.json({ item, ref: references.toRef(item), history: references.history(item.id) });
  }));
  app.patch('/api/references/:id', wrap((req, res) => { const item = references.patch(String(req.params.id), req.body || {}); broadcast('references', {}); res.json({ item }); }));
  app.delete('/api/references/:id', wrap((req, res) => {
    const result = references.remove(String(req.params.id)); broadcast('references', {});
    res.json({ ok: true, mode: result.mode, id: result.asset.id });
  }));
}

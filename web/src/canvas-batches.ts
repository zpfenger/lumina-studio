import type { CanvasBatchLayout, CanvasData, CanvasNode, ImageItem, TaskItem } from './types.ts';
import type { GenerationBatch, GenerationChannel } from './generation-channels.ts';

export const CANVAS_RESULT_ROW = 440;
export const CANVAS_RESULT_COLUMN = 290;

/** Reserve geometry before sending a request, rather than placing images in arrival order. */
export function reserveCanvasBatchLayout(node: Pick<CanvasNode, 'x' | 'y' | 'w' | 'generationBatchLayouts' | 'pendingGenerationSubmissions'>, channels: GenerationChannel[]): Omit<CanvasBatchLayout, 'batchId'> {
  const previous = [...(node.generationBatchLayouts || []), ...(node.pendingGenerationSubmissions || []).map(pending => pending.layout)];
  const y = previous.reduce((bottom, layout) => Math.max(bottom, layout.y + layout.height), node.y);
  const rows = Math.max(1, ...channels.map(channel => Number(channel.params.n) || 1));
  return { x: Math.round(node.x + node.w + 90), y: Math.round(y), height: rows * CANVAS_RESULT_ROW + 80,
    channels: channels.map((channel, position) => ({ channelId: channel.id, position })) };
}

export function canvasBatchSummary(batch: GenerationBatch) {
  const counts: Record<string, number> = { queued: 0, running: 0, paused: 0, succeeded: 0, failed: 0, canceled: 0, missing: 0 };
  for (const item of batch.items) counts[item.task?.status || 'missing'] += 1;
  const total = batch.items.length;
  const active = counts.queued + counts.running + counts.paused;
  const finished = total - active;
  const single = total === 1;
  const singleMessage = counts.succeeded ? '已完成' : counts.running ? '生成中' : counts.queued ? '排队中' : counts.paused ? '已暂停' : counts.canceled ? '已取消' : counts.missing ? '记录缺失' : '生成失败';
  const message = single
    ? singleMessage
    : `${counts.succeeded}/${total} 个渠道完成${counts.running ? ` · ${counts.running} 生成中` : ''}${counts.queued ? ` · ${counts.queued} 排队` : ''}${counts.failed ? ` · ${counts.failed} 失败` : ''}${counts.canceled ? ` · ${counts.canceled} 取消` : ''}${counts.paused ? ` · ${counts.paused} 暂停` : ''}${counts.missing ? ` · ${counts.missing} 记录缺失` : ''}`;
  return { counts, total, active, finished, message };
}

function layoutFor(node: CanvasNode, batch: GenerationBatch): CanvasBatchLayout {
  const stored = node.generationBatchLayouts?.find(layout => layout.batchId === batch.id);
  if (stored) return stored;
  const raw = batch.input.meta?.canvasBatchLayout as Partial<CanvasBatchLayout> | undefined;
  const fallback = reserveCanvasBatchLayout(node, batch.items.map(item => ({ id: item.channelId, modelId: item.input.modelId, providerId: item.input.providerId, endpointId: item.input.endpointId, params: item.input.params, promptOnly: item.input.promptOnly })));
  return { batchId: batch.id,
    x: typeof raw?.x === 'number' && Number.isFinite(raw.x) ? raw.x : fallback.x,
    y: typeof raw?.y === 'number' && Number.isFinite(raw.y) ? raw.y : fallback.y,
    height: typeof raw?.height === 'number' && Number.isFinite(raw.height) && raw.height >= CANVAS_RESULT_ROW ? raw.height : fallback.height,
    channels: batch.items.map(item => ({ channelId: item.channelId, position: item.position })),
  };
}

function resultPosition(layout: CanvasBatchLayout, channelPosition: number, imageIndex: number) {
  const rows = Math.max(1, Math.floor((layout.height - 80) / CANVAS_RESULT_ROW));
  const overflow = Math.floor(imageIndex / rows);
  const column = overflow ? layout.channels.length * overflow + channelPosition : channelPosition;
  return { x: Math.round(layout.x + column * CANVAS_RESULT_COLUMN), y: Math.round(layout.y + imageIndex % rows * CANVAS_RESULT_ROW) };
}

function resultNode(batch: GenerationBatch, channelId: string, taskId: string, img: ImageItem, imageIndex: number, position: { x: number; y: number }, z: number): CanvasNode {
  const ratio = img.width && img.height ? img.width / img.height : 1;
  return { id: `gen_${batch.id}_${taskId}_${img.id}`, type: 'image', ...position, w: 250, h: Math.max(140, Math.min(400, Math.round(250 / ratio))), z,
    imageId: img.id, file: img.file, url: img.url, thumb: `${img.thumb.split('?')[0]}?w=512`, refKind: 'image',
    title: img.prompt.slice(0, 26) || img.file, prompt: img.prompt,
    params: img.params ? JSON.parse(JSON.stringify(img.params)) : undefined, model: img.model,
    generationBatchId: batch.id, generationChannelId: channelId, generationTaskId: taskId, generationImageIndex: imageIndex };
}

/** Pure reconciliation is safe for both SSE arrivals and restoration after reopening a canvas. */
export function recoverCanvasBatch(canvasId: string, original: CanvasData, batch: GenerationBatch) {
  if (batch.input.meta?.canvasId !== canvasId || typeof batch.input.meta?.promptNodeId !== 'string') return { data: original, changed: false, added: 0 };
  const nodeIndex = original.nodes.findIndex(node => node.id === batch.input.meta!.promptNodeId && node.type === 'prompt');
  if (nodeIndex < 0) return { data: original, changed: false, added: 0 };
  const node = original.nodes[nodeIndex];
  const layout = layoutFor(node, batch);
  const knownIds = node.generationBatchIds || [];
  const knownLayouts = node.generationBatchLayouts || [];
  const pending = node.pendingGenerationSubmissions || [];
  let changed = !knownIds.includes(batch.id) || !knownLayouts.some(item => item.batchId === batch.id) || pending.some(item => item.submissionKey === batch.submissionKey);
  const prompt: CanvasNode = { ...node, generationBatchIds: knownIds.includes(batch.id) ? knownIds : [...knownIds, batch.id],
    generationBatchLayouts: knownLayouts.some(item => item.batchId === batch.id) ? knownLayouts : [...knownLayouts, layout],
    pendingGenerationSubmissions: pending.filter(item => item.submissionKey !== batch.submissionKey) };
  const nodes = [...original.nodes]; nodes[nodeIndex] = prompt;
  const edges = [...(original.edges || [])];
  const images = new Set(nodes.filter(item => item.imageId).map(item => item.imageId!));
  const dismissed = new Set(prompt.generationDismissedImageIds || []);
  let z = Math.max(1, ...nodes.map(item => item.z || 1));
  let added = 0;
  for (const item of batch.items) {
    const attempts = [...item.history, { taskId: item.taskId, task: item.task }];
    let imageIndex = 0;
    for (const attempt of attempts) {
      for (const img of attempt.task?.images || []) {
        const index = imageIndex++;
        if (images.has(img.id) || dismissed.has(img.id)) continue;
        const result = resultNode(batch, item.channelId, attempt.taskId, img, index, resultPosition(layout, item.position, index), ++z);
        nodes.push(result); images.add(img.id);
        edges.push({ id: `genedge_${batch.id}_${img.id}`, from: prompt.id, to: result.id });
        added += 1; changed = true;
      }
    }
  }
  return { data: changed ? { ...original, nodes, edges } : original, changed, added };
}

export function legacyCanvasBatch(canvasId: string, node: CanvasNode, task: TaskItem): GenerationBatch {
  const channelId = `${node.id}_legacy`;
  const snapshot = { channelId, modelId: task.modelId || '', providerId: task.providerId || task.forcedProvider || '', endpointId: '', upstreamModel: '', modelName: task.modelName, providerName: task.providerId || '', prompt: task.prompt, negativePrompt: task.negativePrompt,
    params: task.params, refs: task.refs, promptOnly: false, source: 'canvas', meta: { canvasId, promptNodeId: node.id } };
  return { id: `legacy_${task.id}`, submissionKey: `legacy_${task.id}`, createdAt: task.createdAt, status: task.status, counts: {}, total: 1, finished: 0, plannedImages: Number(task.params.n) || 1,
    input: { prompt: task.prompt, negativePrompt: task.negativePrompt, refs: task.refs, source: 'canvas', meta: { canvasId, promptNodeId: node.id }, channels: [{ id: channelId, modelId: snapshot.modelId, providerId: snapshot.providerId, params: task.params, promptOnly: false }] },
    items: [{ id: task.id, channelId, position: 0, taskId: task.id, attempt: 1, input: snapshot, task, history: [] }] };
}

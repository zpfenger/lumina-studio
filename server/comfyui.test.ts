import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildComfyWorkflow, cancelComfyPrompt, runComfyGeneration, listComfyResources, ComfyError } from './comfyui.ts';
import type { ComfyWorkflow } from './comfyui.ts';
import type { GenInput, Provider } from './providers.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkXcAAAAASUVORK5CYII=', 'base64');
function input(id = 'moss-image', refs = 0): GenInput {
  return {
    upstreamModel: id, prompt: '一只坐在窗边的猫', negativePrompt: '模糊', params: { size: 'workflow', seed: 42, n: 1 },
    refs: Array.from({ length: refs }, () => ({ kind: 'url' as const, url: `data:image/png;base64,${png.toString('base64')}` })),
    caps: { sizes: [], maxCount: 1 },
  };
}

type MockOptions = { unknownSubmit?: boolean; malformedSubmit?: boolean; missingNode?: string; failed?: boolean; pending?: boolean; cancelFailure?: string; outputCount?: number };
async function mockComfy(options: MockOptions = {}) {
  const submissions: { prompt_id: string; prompt: ComfyWorkflow }[] = [];
  const uploads: string[] = [];
  const cancellations: { route: string; body: any }[] = [];
  let historyReads = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const route = decodeURIComponent(url.pathname);
    const json = (body: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (route.startsWith('/object_info/')) {
      const type = route.slice('/object_info/'.length);
      const info = options.missingNode === type ? undefined : ({
        UNETLoader: { input: { required: { unet_name: [['moss\\Moody-Moss-Mix-V7.2_00001__clean-fp8.safetensors', 'qwen2.1\\redcraftHybridH3Krea2t_redcraft30Fixqw21t_fp8.safetensors', 'custom\\unet.safetensors']] } } },
        CLIPLoader: { input: { required: { clip_name: [['qwen3.5_9b_int8_convrot.safetensors', 'qwen3vl_8b_int8_convrot.safetensors', 'custom-clip.safetensors']], type: [['moss_image', 'qwen_image']] } } },
        LoraLoaderModelOnly: { input: { required: { lora_name: [['moss/style.safetensors']] } } },
        KSampler: { input: { required: { sampler_name: [['euler', 'er_sde', 'dpmpp_2m']], scheduler: [['simple', 'karras']] } } },
      } as Record<string, unknown>)[type] ?? { input: { required: { lora_name: [['moss/style.safetensors']] } } };
      json(info ? { [type]: info } : {});
      return;
    }
    if (route.startsWith('/history/')) {
      historyReads += 1;
      const id = route.slice('/history/'.length);
      if (options.pending) { json({}); return; }
      const outputImages = (name: string, subfolder: string) => Array.from({ length: options.outputCount ?? 1 }, (_value, index) => ({
        filename: options.outputCount && options.outputCount > 1 ? name.replace('.png', `-${index + 1}.png`) : name, subfolder, type: 'output',
      }));
      const outputs = {
        '16': { images: outputImages('moss image.png', 'nested/作品') },
        '461': { images: outputImages('qwen.png', 'image2.1') },
        '999': { images: [{ filename: 'unrelated.png', subfolder: '', type: 'output' }] },
      };
      json({ [id]: { status: options.failed ? { completed: false, status_str: 'error', messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] } : { completed: true, status_str: 'success' }, outputs } });
      return;
    }
    if (route === '/view') {
      assert.notEqual(url.searchParams.get('filename'), 'unrelated.png');
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString();
    if (route === '/upload/image') {
      uploads.push(body);
      json({ name: `reference_${uploads.length}.png`, subfolder: 'lumina', type: 'input' });
    } else if (route === '/prompt') {
      const data = JSON.parse(body); submissions.push(data);
      if (options.unknownSubmit) { req.socket.destroy(); return; }
      if (options.malformedSubmit) { res.writeHead(200); res.end(''); return; }
      json({ prompt_id: data.prompt_id, number: 0, node_errors: {} });
    } else if (route === '/queue' || route === '/interrupt') {
      cancellations.push({ route, body: JSON.parse(body) });
      if (route === options.cancelFailure) json({ error: 'cancellation service unavailable' }, 503);
      else { res.writeHead(200); res.end(); }
    } else json({ error: 'unknown route' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as import('node:net').AddressInfo).port;
  const provider: Provider = { id: randomUUID(), name: 'Mock ComfyUI', baseUrl: `http://127.0.0.1:${port}`, apiPath: '', apiKey: '', enabled: true, concurrency: 1, useProxy: false, options: {}, note: '', sort: 0, createdAt: '', updatedAt: '' };
  return { provider, submissions, uploads, cancellations, get historyReads() { return historyReads; }, close: async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); } };
}

test('MOSS uses the supplied weights, optimizers, sampler, seed and designated saver', () => {
  const graph = buildComfyWorkflow('moss-image', input());
  assert.equal(graph['1']!.inputs.unet_name, 'moss\\Moody-Moss-Mix-V7.2_00001__clean-fp8.safetensors');
  assert.equal(graph['3']!.inputs.text, '一只坐在窗边的猫');
  assert.equal(graph['5']!.inputs.text, '模糊');
  assert.equal(graph['7']!.inputs.seed, 42);
  assert.equal(graph['14']!.inputs.steps, 25);
  assert.equal(graph['14']!.inputs.cfg, 2.5);
  assert.equal(graph['14']!.inputs.sampler_name, 'er_sde');
  assert.equal(graph['8']!.class_type, 'SpectrumMOSSImageAdaptive');
  assert.equal(graph['16']!.class_type, 'JosiaMediaSave');
  assert.deepEqual(graph['10']!.inputs.width, ['6', 0]);
});

test('sampling overrides replace KSampler inputs for both presets and undefined fields keep workflow defaults', () => {
  const moss = input(); moss.params = { ...moss.params, steps: 40, cfg: 3.25, sampler: 'dpmpp_2m', scheduler: 'karras', denoise: 0.75 };
  const mossGraph = buildComfyWorkflow('moss-image', moss);
  assert.equal(mossGraph['14']!.inputs.steps, 40);
  assert.equal(mossGraph['14']!.inputs.cfg, 3.25);
  assert.equal(mossGraph['14']!.inputs.sampler_name, 'dpmpp_2m');
  assert.equal(mossGraph['14']!.inputs.scheduler, 'karras');
  assert.equal(mossGraph['14']!.inputs.denoise, 0.75);
  const defaultGraph = buildComfyWorkflow('moss-image', input());
  assert.equal(defaultGraph['14']!.inputs.steps, 25);
  assert.equal(defaultGraph['14']!.inputs.cfg, 2.5);
  assert.equal(defaultGraph['14']!.inputs.sampler_name, 'er_sde');
  assert.equal(defaultGraph['14']!.inputs.scheduler, 'simple');
  assert.equal(defaultGraph['14']!.inputs.denoise, 1);
  const qwen = input('qwen-image-2.1-edit'); qwen.params = { ...qwen.params, steps: 20, cfg: 2.5, sampler: 'er_sde', scheduler: 'karras', denoise: 0.9 };
  const qwenGraph = buildComfyWorkflow('qwen-image-2.1-edit', qwen);
  assert.equal(qwenGraph['482']!.inputs.steps, 20);
  assert.equal(qwenGraph['482']!.inputs.cfg, 2.5);
  assert.equal(qwenGraph['482']!.inputs.sampler_name, 'er_sde');
  assert.equal(qwenGraph['482']!.inputs.scheduler, 'karras');
  assert.equal(qwenGraph['482']!.inputs.denoise, 0.9);
});

test('sampling overrides reject out-of-range or malformed values before submission', () => {
  for (const [field, value, pattern] of [
    ['steps', 0, /生成步数/], ['steps', 101, /生成步数/], ['steps', 2.5, /生成步数/], ['steps', '20', /生成步数/],
    ['cfg', -0.1, /CFG/], ['cfg', 31, /CFG/], ['cfg', Number.NaN, /CFG/],
    ['sampler', '', /采样器/], ['sampler', '   ', /采样器/], ['sampler', 'x'.repeat(65), /采样器/],
    ['scheduler', '', /调度器/], ['scheduler', 'x'.repeat(65), /调度器/],
    ['denoise', 0, /降噪/], ['denoise', 1.1, /降噪/], ['denoise', Number.POSITIVE_INFINITY, /降噪/],
  ] as const) {
    assert.throws(() => buildComfyWorkflow('moss-image', { ...input(), params: { ...input().params, [field]: value } }), pattern);
  }
});

test('multiple images are dispatched through latent batch_size and every returned artifact is downloaded', async () => {
  const moss = input(); moss.caps = { sizes: [], maxCount: 4 }; moss.params = { ...moss.params, n: 3 };
  assert.equal(buildComfyWorkflow('moss-image', moss)['10']!.inputs.batch_size, 3);
  const qwen = input('qwen-image-2.1-edit'); qwen.caps = { sizes: [], maxCount: 4 }; qwen.params = { ...qwen.params, n: 2 };
  assert.equal(buildComfyWorkflow('qwen-image-2.1-edit', qwen)['480']!.inputs.batch_size, 2);
  const mock = await mockComfy({ outputCount: 3 });
  try {
    const result = await runComfyGeneration(mock.provider, moss);
    assert.equal(mock.submissions[0]!.prompt['10']!.inputs.batch_size, 3);
    assert.equal(result.images.length, 3);
    assert.equal(result.request.n, 3);
    assert.equal(result.request.steps, 25);
    assert.equal(result.request.sampler, 'er_sde');
    await assert.rejects(runComfyGeneration(mock.provider, { ...moss, params: { ...moss.params, n: 5 } }), /生成数量超出/);
  } finally { await mock.close(); }
});

test('Qwen one-reference edits discard old loaders/comparison and preserve custom latent branch', () => {
  const graph = buildComfyWorkflow('qwen-image-2.1-edit', input('qwen-image-2.1-edit', 1), ['lumina/first.png']);
  assert.equal(graph['470']!.inputs.image, 'lumina/first.png');
  assert.deepEqual(graph['485']!.inputs['images.image_1'], ['488', 0]);
  assert.equal(graph['485']!.inputs['images.image_2'], undefined);
  for (const node of ['475', '490', '495', '487']) assert.equal(graph[node], undefined);
  assert.equal(graph['483']!.inputs.switch, true);
  assert.equal(graph['482']!.inputs.steps, 10);
  assert.equal(graph['477']!.inputs.unet_name, 'qwen2.1\\redcraftHybridH3Krea2t_redcraft30Fixqw21t_fp8.safetensors');
  assert.equal(graph['479']!.inputs.vae_name, 'texture_fix_vae_for_qwen_image_2.1_bf16.safetensors');
});

test('explicit size and multiple LoRAs change only intended inputs before the optimizer chain', () => {
  const task = input(); task.params.size = '1024x1536'; task.params.loras = [{ name: 'moss/style.safetensors', strength: 0.6 }, { name: 'moss/style.safetensors', strength: 0.2 }];
  const graph = buildComfyWorkflow('moss-image', task);
  assert.equal(graph['10']!.inputs.width, 1024); assert.equal(graph['10']!.inputs.height, 1536);
  assert.deepEqual(graph['9']!.inputs.model, ['lumina_lora_2', 0]);
  assert.deepEqual(graph['lumina_lora_2']!.inputs.model, ['lumina_lora_1', 0]);
  assert.deepEqual(graph['lumina_lora_1']!.inputs.model, ['1', 0]);
  assert.throws(() => buildComfyWorkflow('moss-image', { ...task, params: { size: '1025x1024' } }), /16 的倍数/);
});

test('Qwen without references keeps the edit graph without image inputs or upload loaders', () => {
  const task = input('qwen-image-2.1-edit');
  const graph = buildComfyWorkflow('qwen-image-2.1-edit', task);
  assert.equal(graph['485']!.inputs.prompt, '一只坐在窗边的猫');
  assert.equal(graph['485']!.inputs.negative_prompt, '模糊');
  for (const slot of ['images.image_1', 'images.image_2', 'images.image_3', 'images.image_4']) assert.equal(graph['485']!.inputs[slot], undefined);
  for (const node of ['470', '475', '490', '495', '487']) assert.equal(graph[node], undefined);
  assert.deepEqual(graph['482']!.inputs.positive, ['489', 0]);
});

test('MOSS with references switches to TextEncodeMOSSImageEdit and shares loaded references', () => {
  const task = input('moss-image', 2);
  const graph = buildComfyWorkflow('moss-image', task, ['lumina/ref1.png', 'lumina/ref2.png']);
  assert.equal(graph['3']!.class_type, 'TextEncodeMOSSImageEdit');
  assert.equal(graph['5']!.class_type, 'TextEncodeMOSSImageEdit');
  assert.equal(graph['3']!.inputs.prompt, '一只坐在窗边的猫');
  assert.equal(graph['5']!.inputs.prompt, '模糊');
  assert.equal(graph['3']!.inputs.edit_format, 'ai-toolkit');
  assert.deepEqual(graph['3']!.inputs['images.image_0'], ['lumina_ref_1', 0]);
  assert.deepEqual(graph['3']!.inputs['images.image_1'], ['lumina_ref_2', 0]);
  assert.equal(graph['3']!.inputs['images.image_2'], undefined);
  assert.equal(graph['3']!.inputs.images, undefined);
  assert.deepEqual(graph['5']!.inputs['images.image_0'], ['lumina_ref_1', 0]);
  assert.deepEqual(graph['5']!.inputs['images.image_1'], ['lumina_ref_2', 0]);
  assert.deepEqual(graph['3']!.inputs.vae, ['4', 0]);
  assert.deepEqual(graph['lumina_ref_1']!.inputs, { image: 'lumina/ref1.png' });
  assert.deepEqual(graph['lumina_ref_2']!.inputs, { image: 'lumina/ref2.png' });
  assert.equal(graph['lumina_ref_1']!.class_type, 'LoadImage');
  assert.throws(() => buildComfyWorkflow('moss-image', input('moss-image', 5), ['a', 'b', 'c', 'd', 'e']), /最多支持 4 张参考图/);
});

test('model and CLIP overrides replace the workflow defaults for both presets', () => {
  const moss = input(); moss.params.unet = 'custom\\unet.safetensors'; moss.params.clip = 'custom-clip.safetensors';
  const mossGraph = buildComfyWorkflow('moss-image', moss);
  assert.equal(mossGraph['1']!.inputs.unet_name, 'custom\\unet.safetensors');
  assert.equal(mossGraph['2']!.inputs.clip_name, 'custom-clip.safetensors');
  const qwen = input('qwen-image-2.1-edit'); qwen.params.unet = 'custom\\unet.safetensors'; qwen.params.clip = 'custom-clip.safetensors';
  const qwenGraph = buildComfyWorkflow('qwen-image-2.1-edit', qwen);
  assert.equal(qwenGraph['477']!.inputs.unet_name, 'custom\\unet.safetensors');
  assert.equal(qwenGraph['478']!.inputs.clip_name, 'custom-clip.safetensors');
  assert.throws(() => buildComfyWorkflow('qwen-image-2.1-edit', { ...qwen, params: { ...qwen.params, unet: '  ' } }), /模型名称不能为空/);
  assert.throws(() => buildComfyWorkflow('qwen-image-2.1-edit', { ...qwen, params: { ...qwen.params, clip: '' } }), /CLIP 名称不能为空/);
});

test('model and CLIP overrides are validated against ComfyUI object_info before submission', async () => {
  const mock = await mockComfy();
  try {
    const task = input('qwen-image-2.1-edit'); task.params.unet = 'custom\\unet.safetensors'; task.params.clip = 'custom-clip.safetensors';
    const result = await runComfyGeneration(mock.provider, task);
    assert.equal(mock.submissions[0]!.prompt['477']!.inputs.unet_name, 'custom\\unet.safetensors');
    assert.equal(mock.submissions[0]!.prompt['478']!.inputs.clip_name, 'custom-clip.safetensors');
    assert.ok(result.images[0]!.sourceUrl!.includes('qwen.png'));
    const missing = input('qwen-image-2.1-edit'); missing.params.unet = 'missing\\model.safetensors';
    await assert.rejects(runComfyGeneration(mock.provider, missing), /ComfyUI 找不到工作流文件：missing\\model\.safetensors/);
  } finally { await mock.close(); }
});

test('sampler and scheduler overrides are validated against ComfyUI object_info before submission', async () => {
  const mock = await mockComfy();
  try {
    const valid = input(); valid.params = { ...valid.params, sampler: 'dpmpp_2m', scheduler: 'karras', steps: 30, cfg: 3, denoise: 0.8 };
    const result = await runComfyGeneration(mock.provider, valid);
    assert.equal(mock.submissions[0]!.prompt['14']!.inputs.sampler_name, 'dpmpp_2m');
    assert.equal(result.request.steps, 30);
    assert.equal(result.request.cfg, 3);
    assert.equal(result.request.scheduler, 'karras');
    assert.equal(result.request.denoise, 0.8);
    const badSampler = input(); badSampler.params = { ...badSampler.params, sampler: 'unknown_sampler' };
    await assert.rejects(runComfyGeneration(mock.provider, badSampler), /ComfyUI 不支持该采样器：unknown_sampler/);
    const badScheduler = input(); badScheduler.params = { ...badScheduler.params, scheduler: 'unknown_scheduler' };
    await assert.rejects(runComfyGeneration(mock.provider, badScheduler), /ComfyUI 不支持该调度器：unknown_scheduler/);
  } finally { await mock.close(); }
});

test('aspect ratio and megapixels feed both original ResolutionSelectors without direct pixel dimensions', () => {
  for (const [id, selector, latent, multiple] of [
    ['moss-image', '6', '10', 16], ['qwen-image-2.1-edit', '13', '480', 32],
  ] as const) {
    const task = input(id, id === 'moss-image' ? 0 : 1);
    task.params = { ...task.params, aspectRatio: '3:2', megapixels: 1.5, size: 'ignored legacy size' };
    const graph = buildComfyWorkflow(id, task, id === 'moss-image' ? [] : ['lumina/reference.png']);
    assert.equal(graph[selector]!.inputs.aspect_ratio, '3:2 (Photo)');
    assert.equal(graph[selector]!.inputs.megapixels, 1.5);
    assert.equal(graph[selector]!.inputs.multiple, multiple);
    assert.deepEqual(graph[latent]!.inputs.width, [selector, 0]);
    assert.deepEqual(graph[latent]!.inputs.height, [selector, 1]);
    if (id === 'qwen-image-2.1-edit') assert.equal(graph['483']!.inputs.switch, true);
  }
});

test('either resolution field keeps the other workflow default and accepts the selector bounds', () => {
  const moss = input(); moss.params = { aspectRatio: '1:1' };
  const mossGraph = buildComfyWorkflow('moss-image', moss);
  assert.equal(mossGraph['6']!.inputs.megapixels, 2);
  const qwen = input('qwen-image-2.1-edit', 1); qwen.params = { megapixels: 0.1 };
  const qwenGraph = buildComfyWorkflow('qwen-image-2.1-edit', qwen, ['lumina/reference.png']);
  assert.equal(qwenGraph['13']!.inputs.aspect_ratio, '16:9 (Widescreen)');
  assert.equal(qwenGraph['13']!.inputs.megapixels, 0.1);
  for (const aspectRatio of ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9']) {
    const graph = buildComfyWorkflow('moss-image', { ...moss, params: { aspectRatio, megapixels: 16 } });
    assert.ok(String(graph['6']!.inputs.aspect_ratio).startsWith(`${aspectRatio} `));
    assert.equal(graph['6']!.inputs.megapixels, 16);
  }
});

test('resolution validation rejects unsupported ratios, missing values and non-finite or out-of-range megapixels', () => {
  for (const megapixels of [0, 0.09, 16.01, Infinity, NaN, '1', null]) {
    assert.throws(() => buildComfyWorkflow('moss-image', { ...input(), params: { megapixels: megapixels as number } }), /百万像素/);
  }
  for (const aspectRatio of ['4:5', '16:9 (Widescreen)', '', null, 1]) {
    assert.throws(() => buildComfyWorkflow('moss-image', { ...input(), params: { aspectRatio: aspectRatio as string } }), /宽高比/);
  }
});

test('resolution submission metadata records defaults and ignores superseded legacy pixels', async () => {
  const mock = await mockComfy();
  try {
    const first = await runComfyGeneration(mock.provider, input());
    assert.equal(first.request.aspectRatio, '9:16');
    assert.equal(first.request.megapixels, 2);
    const task = input(); task.params = { ...task.params, size: '1024x1536', aspectRatio: '16:9', megapixels: 0.5 };
    const result = await runComfyGeneration(mock.provider, task);
    assert.equal(result.request.aspectRatio, '16:9');
    assert.equal(result.request.megapixels, 0.5);
    assert.equal(result.request.size, 'workflow');
    assert.deepEqual(mock.submissions[1]!.prompt['10']!.inputs.width, ['6', 0]);
    const legacy = input(); legacy.params.size = '1024x1536';
    const oldResult = await runComfyGeneration(mock.provider, legacy);
    assert.equal(oldResult.request.size, '1024x1536');
    assert.equal(oldResult.request.aspectRatio, undefined);
    assert.equal(oldResult.request.megapixels, undefined);
  } finally { await mock.close(); }
});

test('Comfy execution downloads only the designated output and persists the UUID before submission', async () => {
  const mock = await mockComfy();
  try {
    const task = input(); const saved: string[] = [];
    task.onSubmitted = (id, request) => { assert.equal(request.prompt_id, id); saved.push(id); if (request.submissionState === 'submitting') assert.equal(mock.submissions.length, 0); };
    const result = await runComfyGeneration(mock.provider, task);
    assert.equal(mock.submissions.length, 1); assert.equal(result.images.length, 1);
    assert.ok(result.images[0]!.sourceUrl!.includes('moss+image.png'));
    assert.equal(saved[0], result.upstreamTaskId); assert.deepEqual(result.images[0]!.buf, png);
  } finally { await mock.close(); }
});

test('four Qwen references are uploaded and mapped in order', async () => {
  const mock = await mockComfy();
  try {
    const result = await runComfyGeneration(mock.provider, input('qwen-image-2.1-edit', 4));
    assert.equal(mock.uploads.length, 4);
    const graph = mock.submissions[0]!.prompt;
    ['470', '475', '490', '495'].forEach((id, index) => assert.equal(graph[id]!.inputs.image, `lumina/reference_${index + 1}.png`));
    assert.ok(result.images[0]!.sourceUrl!.includes('qwen.png'));
  } finally { await mock.close(); }
});

test('resources are read from ComfyUI object_info', async () => {
  const mock = await mockComfy();
  try {
    const result = await listComfyResources(mock.provider);
    assert.ok(result.models.includes('custom\\unet.safetensors'));
    assert.ok(result.clips.includes('custom-clip.safetensors'));
    assert.ok(result.loras.includes('moss/style.safetensors'));
    assert.deepEqual(result.samplers, ['dpmpp_2m', 'er_sde', 'euler']);
    assert.deepEqual(result.schedulers, ['karras', 'simple']);
    assert.deepEqual(result.samplingDefaults['moss-image'], { steps: 25, cfg: 2.5, sampler: 'er_sde', scheduler: 'simple', denoise: 1 });
    assert.deepEqual(result.samplingDefaults['qwen-image-2.1-edit'], { steps: 10, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 });
    assert.equal(result.source, 'api');
    assert.equal(result.error, undefined);
  } finally { await mock.close(); }
});

test('resources report an error when ComfyUI is unreachable', async () => {
  const mock = await mockComfy();
  await mock.close();
  const result = await listComfyResources(mock.provider);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.clips, []);
  assert.deepEqual(result.loras, []);
  assert.deepEqual(result.samplers, []);
  assert.deepEqual(result.schedulers, []);
  assert.equal(result.source, 'none');
  assert.ok(result.error);
});

test('lost submit response queries the same UUID and never resubmits', async () => {
  const mock = await mockComfy({ unknownSubmit: true });
  try {
    const result = await runComfyGeneration(mock.provider, input());
    assert.equal(mock.submissions.length, 1); assert.equal(result.upstreamTaskId, mock.submissions[0]!.prompt_id); assert.ok(mock.historyReads > 0);
  } finally { await mock.close(); }
});

test('resume reads history without loading or submitting a new graph', async () => {
  const mock = await mockComfy();
  try {
    const task = input(); task.resumeTaskId = randomUUID(); task.resumeRequest = { seed: 123 };
    const result = await runComfyGeneration(mock.provider, task);
    assert.equal(mock.submissions.length, 0); assert.equal(mock.uploads.length, 0); assert.equal(result.request.seed, 123); assert.equal(result.recovered, true);
  } finally { await mock.close(); }
});

test('an empty successful submit response remains uncertain and does not create another prompt', async () => {
  const mock = await mockComfy({ malformedSubmit: true });
  try {
    const result = await runComfyGeneration(mock.provider, input());
    assert.equal(mock.submissions.length, 1); assert.equal(result.upstreamTaskId, mock.submissions[0]!.prompt_id);
  } finally { await mock.close(); }
});

test('missing custom node and execution errors fail with diagnostics', async () => {
  const missing = await mockComfy({ missingNode: 'SpectrumMOSSImageAdaptive' });
  try { await assert.rejects(runComfyGeneration(missing.provider, input()), /缺少节点：SpectrumMOSSImageAdaptive/); assert.equal(missing.submissions.length, 0); }
  finally { await missing.close(); }
  const failed = await mockComfy({ failed: true });
  try { await assert.rejects(runComfyGeneration(failed.provider, input()), (error: unknown) => error instanceof ComfyError && /CUDA out of memory/.test(error.message) && Boolean(error.request.prompt_id)); }
  finally { await failed.close(); }
});

test('cancel removes only this pending prompt and sends targeted interruption', async () => {
  const mock = await mockComfy({ pending: true }); const controller = new AbortController();
  try {
    const task = input(); task.signal = controller.signal;
    task.onSubmitted = (_id, request) => { if (request.submissionState === 'accepted') setTimeout(() => controller.abort(), 20); };
    await assert.rejects(runComfyGeneration(mock.provider, task), (error: any) => error.name === 'AbortError');
    const id = mock.submissions[0]!.prompt_id;
    assert.deepEqual(mock.cancellations.find((item) => item.route === '/queue')!.body, { delete: [id] });
    assert.deepEqual(mock.cancellations.find((item) => item.route === '/interrupt')!.body, { prompt_id: id });
  } finally { await mock.close(); }
});

test('cancellation accepts real ComfyUI empty HTTP 200 responses', async () => {
  const mock = await mockComfy();
  try {
    const id = randomUUID();
    await cancelComfyPrompt(mock.provider, id);
    assert.deepEqual(mock.cancellations, [
      { route: '/queue', body: { delete: [id] } },
      { route: '/interrupt', body: { prompt_id: id } },
    ]);
  } finally { await mock.close(); }
});

test('cancel HTTP failures remain visible even after the local abort signal', async () => {
  const mock = await mockComfy({ pending: true, cancelFailure: '/interrupt' });
  const controller = new AbortController();
  try {
    const task = input(); task.signal = controller.signal;
    task.onSubmitted = (_id, request) => { if (request.submissionState === 'accepted') setTimeout(() => controller.abort(), 20); };
    await assert.rejects(runComfyGeneration(mock.provider, task), (error: unknown) => {
      assert.ok(error instanceof ComfyError);
      assert.match(error.message, /本地任务已取消，但 ComfyUI 取消失败/);
      assert.match(error.message, /\/interrupt HTTP 503/);
      assert.equal(error.request.cancellationFailed, true);
      assert.equal((error.response as any).cancelErrors[0].route, '/interrupt');
      assert.equal(error.request.prompt_id, mock.submissions[0]!.prompt_id);
      return true;
    });
    assert.equal(mock.cancellations.length, 2);
  } finally { await mock.close(); }
});

test('failed queue deletion still attempts targeted interruption in order', async () => {
  const mock = await mockComfy({ cancelFailure: '/queue' });
  try {
    const id = randomUUID();
    await assert.rejects(cancelComfyPrompt(mock.provider, id), /\/queue HTTP 503/);
    assert.deepEqual(mock.cancellations.map((item) => item.route), ['/queue', '/interrupt']);
    assert.deepEqual(mock.cancellations[1]!.body, { prompt_id: id });
  } finally { await mock.close(); }
});

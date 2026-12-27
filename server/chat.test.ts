import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import sharp from 'sharp';
import { registerLlm } from './llm.ts';
import { initializeLlmSchema } from './llm-schema.ts';

const PNG = await sharp(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')).png().toBuffer();
const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

function sseEvents(text: string) {
  return text.split('\n\n').filter(block => block.trim()).map(block => {
    let event = 'message';
    const data: string[] = [];
    for (const raw of block.split('\n')) {
      if (raw.startsWith('event:')) event = raw.slice(6).trim();
      else if (raw.startsWith('data:')) data.push(raw.slice(5).trimStart());
    }
    return { event, data: data.length ? JSON.parse(data.join('\n')) : null };
  });
}

test('chat conversations persist, stream multi-turn replies and clean up failures', { timeout: 15000 }, async t => {
  const db = new DatabaseSync(':memory:');
  const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-chat-'));
  const app = express(); app.use(express.json());
  const requests: { url: string; body: any; headers: Record<string, string> }[] = [];
  let mode: 'stream' | 'json' | 'error' | 'ollama' = 'stream';
  const encoder = new TextEncoder();
  const service = registerLlm(app, {
    db, mediaDir: mediaRoot, autoStart: false,
    fetcher: async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));
      requests.push({ url, body, headers });
      if (mode === 'error') {
        return new Response(JSON.stringify({ error: { message: '上游限流了 sk-secret' } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
      }
      if (mode === 'stream' && body?.stream) {
        const lines = [
          'data: ' + JSON.stringify({ choices: [{ delta: { content: '你好' } }] }) + '\n\n',
          'data: ' + JSON.stringify({ choices: [{ delta: { content: '，世界' } }] }) + '\n\n',
          'data: [DONE]\n\n',
        ].join('');
        return new Response(new ReadableStream({
          start(controller) {
            // 故意把一行拆成两段，验证服务端跨 chunk 的行缓冲
            const cut = 28;
            controller.enqueue(encoder.encode(lines.slice(0, cut)));
            controller.enqueue(encoder.encode(lines.slice(cut)));
            controller.close();
          },
        }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
      }
      if (mode === 'ollama' && body?.stream) {
        const lines = [
          JSON.stringify({ message: { content: '本地' }, done: false }) + '\n',
          JSON.stringify({ message: { content: '回复' }, done: true }) + '\n',
        ].join('');
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(lines)); controller.close(); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '非流式回复' } }] }), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    service.dispose();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db.close();
    fs.rmSync(mediaRoot, { recursive: true, force: true });
  });
  const send = async (route: string, body?: unknown, method = 'POST') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };
  const json = async (route: string, body?: unknown, method = 'POST') => {
    const result = await send(route, body, method);
    return { status: result.status, data: result.text ? JSON.parse(result.text) : {} };
  };

  // 未配置任何 LLM 服务时不能创建对话
  const noModel = await json('/api/chat/conversations', {});
  assert.equal(noModel.status, 400);
  assert.match(noModel.data.error.message, /尚未配置可用的文本模型/);

  const connection = (await json('/api/llm/connections', { name: '测试云端', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:4191', apiPrefix: '/v1', apiKey: 'sk-secret' })).data.item;
  await json(`/api/llm/connections/${connection.id}/models`, { id: 'text-a', text: 'supported', vision: 'unsupported' });
  await json(`/api/llm/connections/${connection.id}/models`, { id: 'text-vision', text: 'supported', vision: 'supported' });
  await json(`/api/llm/connections/${connection.id}/models`, { id: 'image-only', text: 'unsupported', vision: 'supported' });
  assert.equal((await json('/api/llm/preferences', { text: { connectionId: connection.id, modelId: 'text-a' } }, 'PUT')).status, 200);

  // 创建对话：默认跟随文本默认模型
  const created = await json('/api/chat/conversations', {});
  assert.equal(created.status, 200);
  const conv = created.data.item;
  assert.equal(conv.title, '新对话');
  assert.equal(conv.connectionId, connection.id);
  assert.equal(conv.modelId, 'text-a');
  assert.equal(conv.connectionName, '测试云端');
  assert.equal(conv.messageCount, 0);

  // 非法模型绑定：不支持文本、只给一半、空标题
  assert.equal((await json('/api/chat/conversations', { connectionId: connection.id, modelId: 'image-only' })).status, 400);
  assert.equal((await json('/api/chat/conversations', { connectionId: connection.id })).status, 400);
  assert.equal((await json(`/api/chat/conversations/${conv.id}`, { title: '   ' }, 'PATCH')).status, 400);

  // 切换会话模型与标题
  const switched = await json(`/api/chat/conversations/${conv.id}`, { connectionId: connection.id, modelId: 'text-vision' }, 'PATCH');
  assert.equal(switched.status, 200); assert.equal(switched.data.item.modelId, 'text-vision');
  const restored = await json(`/api/chat/conversations/${conv.id}`, { connectionId: connection.id, modelId: 'text-a' }, 'PATCH');
  assert.equal(restored.data.item.modelId, 'text-a');
  assert.equal(restored.data.item.updatedAt, conv.updatedAt);

  // 第一轮：OpenAI 兼容 SSE 流式输出
  mode = 'stream';
  const first = await fetch(base + `/api/chat/conversations/${conv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '帮我把这段提示词改得更有电影感' }) });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-type') || '', /text\/event-stream/);
  const firstEvents = sseEvents(await first.text());
  assert.deepEqual(firstEvents.map(e => e.event), ['meta', 'delta', 'delta', 'done']);
  assert.equal(firstEvents[0].data.conversation.title, '帮我把这段提示词改得更有电影感');
  assert.equal(firstEvents[0].data.conversation.generating, true);
  assert.equal(firstEvents[1].data.text + firstEvents[2].data.text, '你好，世界');
  assert.equal(firstEvents[3].data.assistantMessage.content, '你好，世界');
  assert.equal(firstEvents[3].data.assistantMessage.status, 'done');
  assert.equal(firstEvents[3].data.conversation.generating, false);
  const firstRequest = requests.at(-1)!;
  assert.equal(firstRequest.url, 'http://127.0.0.1:4191/v1/chat/completions');
  assert.equal(firstRequest.headers.authorization, 'Bearer sk-secret');
  assert.equal(firstRequest.body.stream, true);
  assert.equal(firstRequest.body.model, 'text-a');
  assert.deepEqual(firstRequest.body.messages.map((m: any) => m.role), ['system', 'user']);
  assert.equal(firstRequest.body.messages[1].content, '帮我把这段提示词改得更有电影感');
  const messagesAfterFirst = db.prepare('SELECT role,status,content,error FROM chat_messages WHERE conversation_id=? ORDER BY rowid').all(conv.id) as any[];
  assert.deepEqual(messagesAfterFirst.map(m => [m.role, m.status, m.content]), [['user', 'done', '帮我把这段提示词改得更有电影感'], ['assistant', 'done', '你好，世界']]);
  assert.equal((db.prepare("SELECT text_capability,capability_source FROM llm_models WHERE connection_id=? AND model_id='text-a'").get(connection.id) as any).capability_source, 'tested');

  // 第二轮：上游返回普通 JSON（不支持流式时自动降级），并携带多轮上下文
  mode = 'json';
  const second = await fetch(base + `/api/chat/conversations/${conv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '再短一点' }) });
  const secondEvents = sseEvents(await second.text());
  assert.deepEqual(secondEvents.map(e => e.event), ['meta', 'delta', 'done']);
  assert.equal(secondEvents.at(-1)!.data.assistantMessage.content, '非流式回复');
  assert.equal(secondEvents[0].data.conversation.title, '帮我把这段提示词改得更有电影感', '首条消息后标题不再被覆盖');
  assert.deepEqual(requests.at(-1)!.body.messages.map((m: any) => [m.role, m.content]), [
    ['system', requests.at(-1)!.body.messages[0].content],
    ['user', '帮我把这段提示词改得更有电影感'],
    ['assistant', '你好，世界'],
    ['user', '再短一点'],
  ]);

  // 第三轮：上游限流 -> SSE error 事件，部分失败持久化且不泄露密钥
  mode = 'error';
  const thirdResponse = await fetch(base + `/api/chat/conversations/${conv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '第三次提问' }) });
  assert.equal(thirdResponse.status, 200);
  const thirdText = await thirdResponse.text();
  assert.equal(thirdText.includes('sk-secret'), false);
  const thirdEvents = sseEvents(thirdText);
  assert.deepEqual(thirdEvents.map(e => e.event), ['meta', 'error']);
  assert.match(thirdEvents[1].data.message, /LLM 请求限流/);
  assert.equal(thirdEvents[1].data.assistantMessage.status, 'failed');
  const failedRow = db.prepare("SELECT status,error FROM chat_messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(conv.id) as any;
  assert.equal(failedRow.status, 'failed'); assert.match(failedRow.error, /限流/);
  assert.equal((await json(`/api/chat/conversations/${conv.id}`, undefined, 'GET')).data.item.generating, false);

  // 失败轮次的助手回复不进入后续上下文
  mode = 'json';
  const fourth = await fetch(base + `/api/chat/conversations/${conv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '第四次提问' }) });
  sseEvents(await fourth.text());
  const fourthContext = requests.at(-1)!.body.messages.map((m: any) => [m.role, m.content]);
  assert.equal(fourthContext.length, 7);
  assert.equal(fourthContext.at(-1)[1], '第四次提问');
  assert.equal(fourthContext.some(([role, content]: [string, string]) => role === 'assistant' && /请求失败|限流/.test(content)), false);

  // 校验输入：空消息与缺失密钥
  const empty = await json(`/api/chat/conversations/${conv.id}/messages`, { content: '   ' });
  assert.equal(empty.status, 400);
  const keyless = (await json('/api/llm/connections', { name: '无密钥', protocol: 'openai-compatible', baseUrl: 'https://example.com', apiPrefix: '/v1' })).data.item;
  await json(`/api/llm/connections/${keyless.id}/models`, { id: 'text-k', text: 'supported' });
  const keylessConv = (await json('/api/chat/conversations', { connectionId: keyless.id, modelId: 'text-k' })).data.item;
  const denied = await json(`/api/chat/conversations/${keylessConv.id}/messages`, { content: '你好' });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error.message, /尚未配置 API 密钥/);

  // 列表只返回摘要；详情返回完整消息
  const list = (await json('/api/chat/conversations', undefined, 'GET')).data.items;
  assert.equal(list.length, 2);
  const listed = list.find((item: any) => item.id === conv.id);
  assert.equal(listed.messageCount, 8);
  assert.equal(listed.messages, undefined);
  assert.equal(list.find((item: any) => item.id === keylessConv.id).messageCount, 0);
  const detail = (await json(`/api/chat/conversations/${conv.id}`, undefined, 'GET')).data.item;
  assert.equal(detail.messages.length, 8);
  assert.equal(detail.messages.at(-1).content, '非流式回复');

  // Ollama 原生协议：NDJSON 流式输出，无鉴权头
  const ollama = (await json('/api/llm/connections', { name: '本地 Ollama', protocol: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiPrefix: '', allowNoKey: true, useProxy: false })).data.item;
  await json(`/api/llm/connections/${ollama.id}/models`, { id: 'qwen-chat', text: 'supported' });
  const localConv = (await json('/api/chat/conversations', { connectionId: ollama.id, modelId: 'qwen-chat' })).data.item;
  mode = 'ollama';
  const localResponse = await fetch(base + `/api/chat/conversations/${localConv.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '本地你好' }) });
  const localEvents = sseEvents(await localResponse.text());
  assert.equal(localEvents.at(-1)!.event, 'done');
  assert.equal(localEvents.at(-1)!.data.assistantMessage.content, '本地回复');
  assert.equal(requests.at(-1)!.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(requests.at(-1)!.headers.authorization, undefined);

  // 删除对话会同时清理消息；删除服务后旧会话仍可查看但发送会报可读错误
  assert.equal((await json(`/api/chat/conversations/${conv.id}`, undefined, 'DELETE')).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id=?').get(conv.id)!.n, 0);
  assert.equal((await json(`/api/chat/conversations/${conv.id}`, undefined, 'GET')).status, 404);
  await json(`/api/llm/connections/${ollama.id}`, undefined, 'DELETE');
  assert.equal((await json(`/api/chat/conversations/${localConv.id}`, undefined, 'GET')).status, 200);
  const orphanSend = await json(`/api/chat/conversations/${localConv.id}/messages`, { content: '还在吗' });
  assert.equal(orphanSend.status, 404);
  assert.match(orphanSend.data.error.message, /LLM 服务不存在/);
  const remaining = (await json('/api/chat/conversations', undefined, 'GET')).data.items;
  assert.equal(remaining.length, 2);
  assert.equal(remaining.some((item: any) => item.id === conv.id), false);
});


test('chat messages can carry images for vision models and conversation titles stay editable', { timeout: 15000 }, async t => {
  const db = new DatabaseSync(':memory:');
  const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-chat-images-'));
  const app = express(); app.use(express.json({ limit: '40mb' }));
  const requests: { url: string; body: any; headers: Record<string, string> }[] = [];
  let mode: 'stream' | 'ollama' = 'stream';
  const encoder = new TextEncoder();
  const service = registerLlm(app, {
    db, mediaDir: mediaRoot, autoStart: false,
    fetcher: async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]));
      requests.push({ url, body, headers });
      if (mode === 'ollama') {
        const lines = JSON.stringify({ message: { content: '本地识图' }, done: true }) + '\n';
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(lines)); controller.close(); } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '画面分析完成' } }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(sse)); controller.close(); } }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    },
  });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    service.dispose();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db.close();
    fs.rmSync(mediaRoot, { recursive: true, force: true });
  });
  const json = async (route: string, body?: unknown, method = 'POST') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : {} };
  };
  const postMessage = async (conversationId: string, body: unknown) => {
    const response = await fetch(base + `/api/chat/conversations/${conversationId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, headers: response.headers, text: await response.text() };
  };

  const connection = (await json('/api/llm/connections', { name: '视觉服务', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:4192', apiPrefix: '/v1', apiKey: 'sk-vision' })).data.item;
  await json(`/api/llm/connections/${connection.id}/models`, { id: 'text-only', text: 'supported', vision: 'unsupported' });
  await json(`/api/llm/connections/${connection.id}/models`, { id: 'vision-chat', text: 'supported', vision: 'supported' });
  const ollama = (await json('/api/llm/connections', { name: '本地 Ollama', protocol: 'ollama', baseUrl: 'http://127.0.0.1:11435', apiPrefix: '', allowNoKey: true, useProxy: false })).data.item;
  await json(`/api/llm/connections/${ollama.id}/models`, { id: 'qwen-vision', text: 'supported', vision: 'supported' });

  const conv = (await json('/api/chat/conversations', { connectionId: connection.id, modelId: 'vision-chat' })).data.item;
  // 自定义标题可含空格且不会被首条消息覆盖，也不会改变会话的最近更新时间排序
  const renamed = await json(`/api/chat/conversations/${conv.id}`, { title: '  我的   海报 项目  ' }, 'PATCH');
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.item.title, '我的 海报 项目');
  assert.equal(renamed.data.item.updatedAt, conv.updatedAt);
  const longTitle = await json(`/api/chat/conversations/${conv.id}`, { title: '标'.repeat(81) }, 'PATCH');
  assert.equal(longTitle.status, 400);
  const plain = sseEvents((await postMessage(conv.id, { content: '先聊一句文字' })).text);
  assert.equal(plain.at(-1)!.event, 'done');
  assert.equal(plain[0].data.conversation.title, '我的 海报 项目', '自定义标题不会被自动标题覆盖');

  // 仅发送图片（不带文字）：自动使用图片反推默认指令，标题保留自定义内容
  const imageOnly = await postMessage(conv.id, { content: '', images: [{ dataUrl: DATA_URL, name: 'night-street.png' }] });
  assert.equal(imageOnly.status, 200);
  assert.match(imageOnly.headers.get('content-type') || '', /text\/event-stream/);
  const imageOnlyEvents = sseEvents(imageOnly.text);
  assert.deepEqual(imageOnlyEvents.map(e => e.event), ['meta', 'delta', 'done']);
  const userImageMessage = imageOnlyEvents[0]!.data.userMessage;
  assert.equal(userImageMessage.content, '');
  assert.equal(userImageMessage.images.length, 1);
  assert.match(userImageMessage.images[0].file, /^[a-f0-9]{64}\.png$/);
  assert.equal(userImageMessage.images[0].name, 'night-street.png');
  assert.equal(imageOnlyEvents[0]!.data.conversation.title, '我的 海报 项目');
  const imageRequest = requests.at(-1)!;
  const imageRequestMessages = imageRequest.body.messages;
  assert.deepEqual(imageRequestMessages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(imageRequestMessages[1].content, '先聊一句文字');
  const lastUser = imageRequestMessages.at(-1);
  assert.ok(Array.isArray(lastUser.content));
  assert.equal(lastUser.content[0].type, 'text');
  assert.match(lastUser.content[0].text, /反推.*提示词/);
  assert.equal(lastUser.content[1].type, 'image_url');
  assert.ok(String(lastUser.content[1].image_url.url).startsWith('data:image/png;base64,'));

  // 图片快照经独立路由读取；非法文件名不可访问
  const snapshot = await fetch(base + `/api/chat/images/${userImageMessage.images[0].file}`);
  assert.equal(snapshot.status, 200);
  assert.match(snapshot.headers.get('content-type') || '', /image\/png/);
  assert.match(snapshot.headers.get('cache-control') || '', /immutable/);
  assert.ok((await snapshot.arrayBuffer()).byteLength > 0);
  assert.equal((await fetch(base + '/api/chat/images/not-a-valid-file.png')).status, 404);
  assert.equal((await fetch(base + '/api/chat/images/' + 'a'.repeat(64) + '.png')).status, 404);

  // 后续文字追问仍能带上前一轮图片上下文（受图片上下文数量上限约束）
  const followUp = await postMessage(conv.id, { content: '它是什么颜色？' });
  assert.equal(followUp.status, 200);
  const followMessages = requests.at(-1)!.body.messages;
  assert.deepEqual(followMessages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.ok(Array.isArray(followMessages[3].content) && followMessages[3].content.some((part: any) => part.type === 'image_url'));
  assert.equal(followMessages.at(-1).content, '它是什么颜色？');

  // 详情接口返回图片元数据
  const detail = (await json(`/api/chat/conversations/${conv.id}`, undefined, 'GET')).data.item;
  assert.equal(detail.messages.length, 6);
  const detailImageMessage = detail.messages.find((m: any) => m.images.length > 0);
  assert.equal(detailImageMessage.images[0].file, userImageMessage.images[0].file);
  assert.equal(detailImageMessage.images[0].name, 'night-street.png');

  // 新会话只发图片时标题自动为「图片反推」，摘要为助手回复
  const fresh = (await json('/api/chat/conversations', { connectionId: connection.id, modelId: 'vision-chat' })).data.item;
  const freshEvents = sseEvents((await postMessage(fresh.id, { content: '', images: [{ dataUrl: DATA_URL, name: '' }] })).text);
  assert.equal(freshEvents[0]!.data.conversation.title, '图片反推');
  assert.equal(freshEvents[0]!.data.userMessage.images[0].name, '图片');
  assert.equal(freshEvents.at(-1)!.data.conversation.preview, '画面分析完成');

  // 不支持视觉的模型拒绝图片；空消息、超量图片与坏图片均报可读错误
  const textOnlyConv = (await json('/api/chat/conversations', { connectionId: connection.id, modelId: 'text-only' })).data.item;
  const noVision = await json(`/api/chat/conversations/${textOnlyConv.id}/messages`, { content: '描述这张图', images: [{ dataUrl: DATA_URL }] });
  assert.equal(noVision.status, 400);
  assert.match(noVision.data.error.message, /不支持图片输入/);
  assert.equal((await json(`/api/chat/conversations/${conv.id}/messages`, { content: '   ' })).status, 400);
  const tooMany = await json(`/api/chat/conversations/${conv.id}/messages`, { content: '多图', images: Array.from({ length: 5 }, () => ({ dataUrl: DATA_URL })) });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error.message, /最多添加 4 张图片/);
  const badImage = await json(`/api/chat/conversations/${conv.id}/messages`, { content: '坏图', images: [{ dataUrl: 'data:image/png;base64,AAAA' }] });
  assert.equal(badImage.status, 400);
  const missingImage = await json(`/api/chat/conversations/${conv.id}/messages`, { content: '坏图', images: [{ name: 'x.png' }] });
  assert.equal(missingImage.status, 400);
  assert.equal((await json(`/api/chat/conversations/${textOnlyConv.id}`, undefined, 'GET')).data.item.messages.length, 0);

  // Ollama 原生协议：图片放在 messages[].images 的纯 Base64 数组中
  const localConv = (await json('/api/chat/conversations', { connectionId: ollama.id, modelId: 'qwen-vision' })).data.item;
  mode = 'ollama';
  const localResult = await postMessage(localConv.id, { content: '反推这张图', images: [{ dataUrl: DATA_URL }] });
  assert.equal(localResult.status, 200);
  const localEvents = sseEvents(localResult.text);
  assert.equal(localEvents.at(-1)!.event, 'done');
  assert.equal(localEvents.at(-1)!.data.assistantMessage.content, '本地识图');
  const localUser = requests.at(-1)!.body.messages.at(-1);
  assert.equal(localUser.role, 'user');
  assert.equal(localUser.content, '反推这张图');
  assert.equal(Array.isArray(localUser.images), true);
  assert.equal(localUser.images.length, 1);
  assert.equal(String(localUser.images[0]).startsWith('data:'), false);
  assert.ok(localUser.images[0].length > 20);
  assert.equal(requests.at(-1)!.headers.authorization, undefined);
});

test('llm schema migrates an existing chat_messages table to include images', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE chat_messages (id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'done',error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL)");
  db.prepare("INSERT INTO chat_messages(id,conversation_id,role,content,created_at,updated_at) VALUES('m1','c1','user','旧消息','2026-01-01','2026-01-01')").run();
  initializeLlmSchema(db);
  const columns = db.prepare('PRAGMA table_info(chat_messages)').all() as { name: string }[];
  assert.ok(columns.some(column => column.name === 'images'));
  assert.equal((db.prepare("SELECT images FROM chat_messages WHERE id='m1'").get() as any).images, '[]');
  db.close();
});

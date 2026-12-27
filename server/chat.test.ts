import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { registerLlm } from './llm.ts';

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

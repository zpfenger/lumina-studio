import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderChatMarkdown, chatPreviewText } from '../src/chat-format.ts';
import { createSseDecoder } from '../src/chat-sse.ts';

test('markdown renderer escapes HTML and renders common blocks', () => {
  assert.equal(renderChatMarkdown('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(renderChatMarkdown('**加粗** 和 `code`'), '<p><strong>加粗</strong> 和 <code>code</code></p>');
  assert.equal(renderChatMarkdown('第一行\n第二行\n\n第二段'), '<p>第一行<br>第二行</p><p>第二段</p>');
  assert.equal(renderChatMarkdown('- 甲\n- 乙\n- 丙'), '<ul><li>甲</li><li>乙</li><li>丙</li></ul>');
  assert.equal(renderChatMarkdown('1. 第一步\n2. 第二步\n\n收尾'), '<ol><li>第一步</li><li>第二步</li></ol><p>收尾</p>');
  assert.equal(renderChatMarkdown('### 小标题'), '<h4>小标题</h4>');
  assert.equal(renderChatMarkdown('> 引用第一行\n> 引用**第二行**\n\n正文'), '<blockquote><p>引用第一行<br>引用<strong>第二行</strong></p></blockquote><p>正文</p>');
  assert.equal(renderChatMarkdown('```\n<b>raw</b>\n```'), '<pre class="md-code"><code>&lt;b&gt;raw&lt;/b&gt;</code></pre>');
  assert.equal(renderChatMarkdown('要点：\n- 第一条\n\n结尾 **重点**'), '<p>要点：</p><ul><li>第一条</li></ul><p>结尾 <strong>重点</strong></p>');
  assert.equal(renderChatMarkdown(''), '');
  assert.equal(chatPreviewText('## 标题\n\n- **内容**', 10), '标题 内容');
});

test('SSE decoder handles split chunks, CRLF and event payloads', () => {
  const events: { event: string; data: any }[] = [];
  const decoder = createSseDecoder((event, data) => events.push({ event, data }));
  const payload = 'event: meta\ndata: {"n":1}\n\nevent: delta\ndata: {"text":"你好"}\n\nevent: done\ndata: {"ok":true}\n\n';
  // 故意在事件中间与 JSON 中间拆分
  decoder.push(payload.slice(0, 9));
  decoder.push(payload.slice(9, 38));
  decoder.push(payload.slice(38, 63));
  decoder.push(payload.slice(63).replace(/\n/g, '\r\n'));
  decoder.flush();
  assert.deepEqual(events, [{ event: 'meta', data: { n: 1 } }, { event: 'delta', data: { text: '你好' } }, { event: 'done', data: { ok: true } }]);

  const trailing: any[] = [];
  const second = createSseDecoder((event, data) => trailing.push([event, data]));
  second.push('data: {"a":1}');
  second.flush();
  assert.deepEqual(trailing, [['message', { a: 1 }]]);
});

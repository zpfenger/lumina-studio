import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { del, fileToDataUrl, get, patch, post } from '@/api';
import type { LlmConnection, LlmDefaults } from '@/llm-types';
import { CHAT_ATTACHMENTS_MAX, type ChatAttachment, type ChatConversationDetail, type ChatConversationSummary, type ChatMessage, type ChatModelGroup } from '@/chat-types';
import { createSseDecoder } from '@/chat-sse';

const OPEN_KEY = 'lumina.chat.open';
const ACTIVE_KEY = 'lumina.chat.active';
const EMPTY_PREFS: LlmDefaults = { text: null, vision: null, concurrency: 2 };
const ATTACHMENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

interface ChatRuntime {
  messages: ChatMessage[];
  attachments: ChatAttachment[];
  draft: string;
  loaded: boolean;
  loading: boolean;
  streaming: boolean;
  error: string;
  controller: AbortController | null;
  refreshTimer: number | null;
}

function readOpen(): boolean { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } }
function writeOpen(value: boolean) { try { localStorage.setItem(OPEN_KEY, value ? '1' : '0'); } catch { /* ignore */ } }
function readActive(): string | null { try { return localStorage.getItem(ACTIVE_KEY) || null; } catch { return null; } }
function writeActive(id: string | null) { try { if (id) localStorage.setItem(ACTIVE_KEY, id); else localStorage.removeItem(ACTIVE_KEY); } catch { /* ignore */ } }

function newRuntime(): ChatRuntime {
  return { messages: [], attachments: [], draft: '', loaded: false, loading: false, streaming: false, error: '', controller: null, refreshTimer: null };
}

export const useChatStore = defineStore('chat', () => {
  const open = ref(readOpen());
  const conversations = ref<ChatConversationSummary[]>([]);
  const activeId = ref<string | null>(readActive());
  const runtimes = reactive<Record<string, ChatRuntime>>({});
  const connections = ref<LlmConnection[]>([]);
  const preferences = ref<LlmDefaults>({ ...EMPTY_PREFS });
  const connectionsLoaded = ref(false);
  const loadingList = ref(false);
  const creating = ref(false);
  const listError = ref('');
  let syncing: Promise<void> | null = null;

  function ensureRuntime(id: string): ChatRuntime {
    if (!runtimes[id]) runtimes[id] = newRuntime();
    return runtimes[id]!;
  }

  const activeConversation = computed(() => conversations.value.find(item => item.id === activeId.value) || null);
  const activeRuntime = computed<ChatRuntime | null>(() => (activeId.value ? runtimes[activeId.value] ?? null : null));

  const modelGroups = computed<ChatModelGroup[]>(() => {
    const preferred = preferences.value.text;
    const active = activeConversation.value;
    return connections.value
      .filter(connection => connection.enabled)
      .map(connection => {
        const models = connection.models
          .filter(model => model.text !== 'unsupported')
          .map(model => ({ ...model, isDefault: Boolean(preferred && preferred.connectionId === connection.id && preferred.modelId === model.id) }));
        // 当前会话正在使用的模型排最前，默认模型其次，其余按名称排序，打开菜单即可看到当前选择。
        const rank = (model: { id: string; isDefault: boolean }) => (active && active.connectionId === connection.id && active.modelId === model.id ? 0 : model.isDefault ? 1 : 2);
        return { connectionId: connection.id, connectionName: connection.name, protocol: connection.protocol, models: models.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id)) };
      })
      .filter(group => group.models.length > 0);
  });
  const totalModelCount = computed(() => modelGroups.value.reduce((sum, group) => sum + group.models.length, 0));
  const resolvedDefaultBinding = computed(() => {
    const groups = modelGroups.value;
    if (!groups.length) return null;
    const preferred = preferences.value.text;
    if (preferred) {
      const group = groups.find(item => item.connectionId === preferred.connectionId);
      if (group?.models.some(model => model.id === preferred.modelId)) {
        return { connectionId: preferred.connectionId, connectionName: group.connectionName, modelId: preferred.modelId };
      }
    }
    const group = groups[0]!;
    return { connectionId: group.connectionId, connectionName: group.connectionName, modelId: group.models[0]!.id };
  });
  const activeBindingAvailable = computed(() => {
    const conversation = activeConversation.value;
    return Boolean(conversation && isBindingAvailable(conversation.connectionId, conversation.modelId));
  });
  const activeModel = computed(() => {
    const conversation = activeConversation.value;
    if (!conversation) return null;
    for (const group of modelGroups.value) {
      if (group.connectionId !== conversation.connectionId) continue;
      const model = group.models.find(item => item.id === conversation.modelId);
      if (model) return model;
    }
    return null;
  });
  const activeModelVisionAllowed = computed(() => Boolean(activeModel.value && activeModel.value.vision !== 'unsupported'));

  function isBindingAvailable(connectionId: string, modelId: string): boolean {
    return modelGroups.value.some(group => group.connectionId === connectionId && group.models.some(model => model.id === modelId));
  }
  function isConversationBusy(id: string): boolean {
    const runtime = runtimes[id];
    if (runtime?.streaming) return true;
    const summary = conversations.value.find(item => item.id === id);
    return Boolean(summary?.generating && !runtime?.loaded);
  }

  function upsertSummary(summary: ChatConversationSummary | null | undefined, moveTop = false) {
    if (!summary) return;
    const index = conversations.value.findIndex(item => item.id === summary.id);
    if (index >= 0) {
      conversations.value[index] = { ...conversations.value[index], ...summary };
      if (moveTop && index > 0) {
        const [item] = conversations.value.splice(index, 1);
        conversations.value.unshift(item!);
      }
    } else if (moveTop) {
      conversations.value.unshift(summary);
    } else {
      conversations.value.push(summary);
    }
  }

  async function refreshConnections(): Promise<string> {
    try {
      const data = await get<{ items: LlmConnection[]; preferences: LlmDefaults }>('/api/llm/connections');
      connections.value = data.items || [];
      preferences.value = data.preferences || { ...EMPTY_PREFS };
      connectionsLoaded.value = true;
      return '';
    } catch (error: any) {
      connectionsLoaded.value = true;
      return error?.message || '读取 LLM 配置失败';
    }
  }

  function scheduleRefresh(id: string, attempt = 0) {
    const runtime = runtimes[id];
    if (!runtime || runtime.streaming || runtime.refreshTimer || attempt >= 3) return;
    runtime.refreshTimer = window.setTimeout(async () => {
      const current = runtimes[id];
      if (!current) return;
      current.refreshTimer = null;
      if (current.streaming) return;
      await loadConversation(id, true);
      const stillGenerating = runtimes[id]?.messages.some(message => message.status === 'generating');
      if (stillGenerating && !runtimes[id]?.streaming) scheduleRefresh(id, attempt + 1);
    }, 1000);
  }

  async function loadConversation(id: string, silent = false) {
    const runtime = ensureRuntime(id);
    if (runtime.loading || runtime.streaming) return;
    runtime.loading = true;
    if (!silent) runtime.error = '';
    try {
      const data = await get<{ item: ChatConversationDetail }>(`/api/chat/conversations/${id}`);
      const { messages, ...summary } = data.item;
      runtime.messages = (messages || []).map(message => ({ ...message, images: message.images || [] }));
      runtime.loaded = true;
      runtime.error = '';
      upsertSummary(summary);
      if (!silent && runtime.messages.some(message => message.status === 'generating')) scheduleRefresh(id, 0);
    } catch (error: any) {
      if (!silent) runtime.error = error?.message || '加载对话失败';
    } finally {
      runtime.loading = false;
    }
  }

  async function createConversationInternal(): Promise<ChatConversationSummary> {
    const data = await post<{ item: ChatConversationSummary }>('/api/chat/conversations', {});
    const item = data.item;
    conversations.value.unshift(item);
    activeId.value = item.id;
    writeActive(item.id);
    const runtime = ensureRuntime(item.id);
    runtime.messages = [];
    runtime.attachments = [];
    runtime.loaded = true;
    runtime.loading = false;
    runtime.streaming = false;
    runtime.error = '';
    return item;
  }

  /** 打开抽屉时刷新已配置的模型与会话列表，并在空白状态下自动准备一个新对话。 */
  async function syncOnOpen(): Promise<void> {
    if (syncing) return syncing;
    syncing = (async () => {
      loadingList.value = true;
      listError.value = '';
      try {
        const connectionError = await refreshConnections();
        const data = await get<{ items: ChatConversationSummary[] }>('/api/chat/conversations');
        const items = data.items || [];
        conversations.value = items;
        for (const id of Object.keys(runtimes)) {
          if (!items.some(item => item.id === id) && !runtimes[id]?.streaming) {
            if (runtimes[id]?.refreshTimer) window.clearTimeout(runtimes[id]!.refreshTimer!);
            delete runtimes[id];
          }
        }
        if (activeId.value && !items.some(item => item.id === activeId.value)) { activeId.value = null; writeActive(null); }
        if (!activeId.value) {
          const stored = readActive();
          const pick = items.find(item => item.id === stored) || items[0];
          if (pick) { activeId.value = pick.id; writeActive(pick.id); }
        }
        if (!activeId.value) {
          if (modelGroups.value.length) await createConversationInternal();
        } else {
          const id = activeId.value!;
          const runtime = runtimes[id];
          if (!runtime?.loaded && !runtime?.streaming) await loadConversation(id);
        }
        if (connectionError) listError.value = connectionError;
      } catch (error: any) {
        listError.value = error?.message || '加载对话失败';
      } finally {
        loadingList.value = false;
        syncing = null;
      }
    })();
    return syncing;
  }

  async function selectConversation(id: string) {
    if (!conversations.value.some(item => item.id === id)) return;
    if (activeId.value !== id) { activeId.value = id; writeActive(id); }
    const runtime = ensureRuntime(id);
    if (!runtime.loaded && !runtime.loading && !runtime.streaming) await loadConversation(id);
  }

  async function newConversation(): Promise<{ item?: ChatConversationSummary; reused?: boolean; error?: string }> {
    if (creating.value) return {};
    const empty = conversations.value.find(item => item.title === '新对话' && item.messageCount === 0 && !isConversationBusy(item.id) && (runtimes[item.id]?.messages.length ?? 0) === 0);
    if (empty) {
      if (activeId.value !== empty.id) await selectConversation(empty.id);
      return { item: empty, reused: true };
    }
    if (!modelGroups.value.length) return { error: '尚未配置可用的文本模型，请先到 设置 → LLM 服务 添加' };
    creating.value = true;
    try {
      const item = await createConversationInternal();
      return { item, reused: false };
    } catch (error: any) {
      return { error: error?.message || '新建对话失败' };
    } finally {
      creating.value = false;
    }
  }

  async function deleteConversation(id: string): Promise<{ ok: boolean; error?: string }> {
    const summary = conversations.value.find(item => item.id === id);
    if (!summary) return { ok: true };
    const runtime = runtimes[id];
    if (runtime?.streaming) return { ok: false, error: '回复生成中，暂不能删除该对话' };
    try {
      await del(`/api/chat/conversations/${id}`);
    } catch (error: any) {
      return { ok: false, error: error?.message || '删除对话失败' };
    }
    if (runtime?.refreshTimer) window.clearTimeout(runtime.refreshTimer);
    delete runtimes[id];
    conversations.value = conversations.value.filter(item => item.id !== id);
    if (activeId.value === id) {
      activeId.value = null;
      writeActive(null);
      const next = conversations.value[0];
      if (next) await selectConversation(next.id);
      else if (modelGroups.value.length) { try { await createConversationInternal(); } catch { /* 保留空状态，稍后可手动新建 */ } }
    }
    return { ok: true };
  }

  async function selectModel(connectionId: string, modelId: string): Promise<{ ok: boolean; error?: string }> {
    const conversation = activeConversation.value;
    if (!conversation) return { ok: false, error: '请先新建对话' };
    if (conversation.connectionId === connectionId && conversation.modelId === modelId) return { ok: true };
    if (activeRuntime.value?.streaming) return { ok: false, error: '回复生成中，暂不能切换模型' };
    try {
      const data = await patch<{ item: ChatConversationSummary }>(`/api/chat/conversations/${conversation.id}`, { connectionId, modelId });
      upsertSummary(data.item);
      return { ok: true };
    } catch (error: any) {
      return { ok: false, error: error?.message || '切换模型失败' };
    }
  }

  async function renameConversation(id: string, title: string): Promise<{ ok: boolean; error?: string; item?: ChatConversationSummary }> {
    const value = String(title).replace(/\s+/g, ' ').trim();
    if (!value) return { ok: false, error: '对话标题不能为空' };
    if (value.length > 80) return { ok: false, error: '对话标题不能超过 80 个字符' };
    const existing = conversations.value.find(item => item.id === id);
    if (!existing) return { ok: false, error: '对话不存在或已删除' };
    if (existing.title === value) return { ok: true, item: existing };
    try {
      const data = await patch<{ item: ChatConversationSummary }>(`/api/chat/conversations/${id}`, { title: value });
      upsertSummary(data.item);
      return { ok: true, item: data.item };
    } catch (error: any) {
      return { ok: false, error: error?.message || '修改标题失败' };
    }
  }

  async function addImageFiles(files: File[], options: { pasted?: boolean } = {}): Promise<{ ok: boolean; added: number; error?: string }> {
    const conversation = activeConversation.value;
    if (!conversation) return { ok: false, added: 0, error: '请先新建对话' };
    const runtime = ensureRuntime(conversation.id);
    if (!runtime.loaded) return { ok: false, added: 0, error: '对话仍在加载，请稍候' };
    if (!activeModelVisionAllowed.value) return { ok: false, added: 0, error: '当前模型不支持图片输入，请先切换支持视觉的模型' };
    const list = files.filter(Boolean);
    if (!list.length) return { ok: true, added: 0 };
    if (runtime.attachments.length + list.length > CHAT_ATTACHMENTS_MAX) return { ok: false, added: 0, error: `每条消息最多添加 ${CHAT_ATTACHMENTS_MAX} 张图片` };
    for (const file of list) {
      if (!ATTACHMENT_TYPES.has(file.type)) return { ok: false, added: 0, error: '仅支持 PNG、JPEG、WebP 或 GIF 图片' };
      if (!file.size) return { ok: false, added: 0, error: '图片内容为空' };
      if (file.size > MAX_ATTACHMENT_BYTES) return { ok: false, added: 0, error: '单张图片不能超过 20 MB' };
    }
    try {
      const added = await Promise.all(list.map(async (file, index) => ({
        id: `att_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`,
        name: (file.name || (options.pasted ? '粘贴图片' : '图片')).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || '图片',
        dataUrl: await fileToDataUrl(file),
      })));
      if (!conversations.value.some(item => item.id === conversation.id)) return { ok: false, added: 0, error: '对话已删除，图片未添加' };
      const target = ensureRuntime(conversation.id);
      if (target.attachments.length + added.length > CHAT_ATTACHMENTS_MAX) return { ok: false, added: 0, error: `每条消息最多添加 ${CHAT_ATTACHMENTS_MAX} 张图片` };
      target.attachments.push(...added);
      return { ok: true, added: added.length };
    } catch {
      return { ok: false, added: 0, error: '读取图片失败，请重试' };
    }
  }

  function removeAttachment(id: string) {
    const conversation = activeConversation.value;
    if (!conversation) return;
    const runtime = ensureRuntime(conversation.id);
    runtime.attachments = runtime.attachments.filter(item => item.id !== id);
  }

  function setDraft(value: string) {
    if (!activeId.value) return;
    ensureRuntime(activeId.value).draft = value;
  }
  function clearError(id?: string | null) {
    const key = id ?? activeId.value;
    if (key && runtimes[key]) runtimes[key]!.error = '';
  }
  function stopMessage(id?: string | null) {
    const key = id ?? activeId.value;
    if (key) runtimes[key]?.controller?.abort();
  }

  async function sendMessage(contentOverride?: string): Promise<{ ok: boolean; error?: string }> {
    const conversation = activeConversation.value;
    if (!conversation) return { ok: false, error: '请先新建对话' };
    const runtime = ensureRuntime(conversation.id);
    if (runtime.streaming) return { ok: false, error: '正在回复中，请稍候' };
    if (!runtime.loaded) return { ok: false, error: '对话仍在加载，请稍候' };
    const attachments = runtime.attachments.slice();
    const content = String(contentOverride ?? runtime.draft ?? '').trim();
    if (!content && !attachments.length) return { ok: false, error: '请输入消息内容或添加图片' };
    if (!isBindingAvailable(conversation.connectionId, conversation.modelId)) return { ok: false, error: '当前模型不可用，请先切换到已启用的模型' };
    if (attachments.length && !activeModelVisionAllowed.value) return { ok: false, error: '当前模型不支持图片输入，请先切换支持视觉的模型' };

    const localUserId = `local_u_${Date.now()}`;
    const localAssistantId = `local_a_${Date.now()}`;
    const nowIso = new Date().toISOString();
    runtime.error = '';
    runtime.draft = '';
    runtime.attachments = [];
    runtime.messages.push({ id: localUserId, role: 'user', content, images: attachments.map(item => ({ name: item.name, dataUrl: item.dataUrl })), status: 'done', error: '', createdAt: nowIso });
    runtime.messages.push({ id: localAssistantId, role: 'assistant', content: '', images: [], status: 'generating', error: '', createdAt: nowIso });
    runtime.streaming = true;
    const controller = new AbortController();
    runtime.controller = controller;
    let metaReceived = false;
    let assistantId = localAssistantId;

    try {
      const response = await fetch(`/api/chat/conversations/${conversation.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ content, ...(attachments.length ? { images: attachments.map(item => ({ dataUrl: item.dataUrl, name: item.name })) } : {}) }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = `请求失败（HTTP ${response.status}）`;
        try { const payload = await response.json(); message = payload?.error?.message || payload?.message || message; } catch { /* ignore */ }
        throw new Error(message);
      }
      if (!response.body) throw new Error('浏览器未收到流式响应');
      const reader = response.body.getReader();
      const textDecoder = new TextDecoder();
      const decoder = createSseDecoder((event, data) => {
        const target = runtimes[conversation.id];
        if (!target) return;
        if (event === 'meta') {
          metaReceived = true;
          if (data.conversation) upsertSummary(data.conversation, true);
          if (data.userMessage) {
            const index = target.messages.findIndex(message => message.id === localUserId);
            if (index >= 0) target.messages[index] = data.userMessage;
          }
          if (data.assistantMessage) {
            const index = target.messages.findIndex(message => message.id === localAssistantId);
            if (index >= 0) target.messages[index] = data.assistantMessage;
            assistantId = data.assistantMessage.id;
          }
        } else if (event === 'delta') {
          if (typeof data.text !== 'string' || !data.text) return;
          const message = target.messages.find(item => item.id === assistantId);
          if (message) { message.content += data.text; message.status = 'generating'; }
        } else if (event === 'done') {
          if (data.conversation) upsertSummary(data.conversation, true);
          const message = target.messages.find(item => item.id === assistantId);
          if (message && data.assistantMessage) Object.assign(message, data.assistantMessage);
          target.streaming = false;
        } else if (event === 'error') {
          if (data.conversation) upsertSummary(data.conversation, true);
          const message = target.messages.find(item => item.id === assistantId);
          if (message && data.assistantMessage) Object.assign(message, data.assistantMessage);
          else if (message) { message.status = 'failed'; message.error = data.message || '模型回复失败'; }
          target.error = data.message || '模型回复失败';
          target.streaming = false;
        }
      });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        decoder.push(textDecoder.decode(value, { stream: true }));
      }
      decoder.push(textDecoder.decode());
      decoder.flush();
      const current = runtimes[conversation.id];
      if (current?.streaming) {
        const message = current.messages.find(item => item.id === assistantId);
        const reason = '连接意外中断，请重试';
        if (message) { message.status = 'failed'; message.error = reason; }
        current.error = reason;
        current.streaming = false;
      }
    } catch (error: any) {
      const current = runtimes[conversation.id];
      const aborted = controller.signal.aborted || error?.name === 'AbortError';
      if (current) {
        current.streaming = false;
        if (!metaReceived) {
          current.messages = current.messages.filter(message => message.id !== localUserId && message.id !== localAssistantId);
          if (!current.draft) current.draft = content;
          if (!current.attachments.length) current.attachments = attachments;
          if (!aborted) current.error = error?.message || '发送失败，请检查 LLM 服务配置';
        } else {
          const message = current.messages.find(item => item.id === assistantId);
          const reason = aborted ? '已停止生成' : (error?.message || '发送失败，请检查 LLM 服务配置');
          if (message) { message.status = 'failed'; message.error = reason; }
          current.error = reason;
        }
      }
    } finally {
      const current = runtimes[conversation.id];
      if (current) {
        current.streaming = false;
        if (current.controller === controller) current.controller = null;
      }
    }
    return { ok: true };
  }

  function openDrawer() { open.value = true; writeOpen(true); }
  function closeDrawer() { open.value = false; writeOpen(false); }
  function toggleDrawer() { if (open.value) closeDrawer(); else openDrawer(); }

  return {
    open, conversations, activeId, runtimes, connections, preferences, connectionsLoaded, loadingList, creating, listError,
    activeConversation, activeRuntime, activeModel, activeModelVisionAllowed, modelGroups, totalModelCount, resolvedDefaultBinding, activeBindingAvailable,
    isBindingAvailable, isConversationBusy, refreshConnections, syncOnOpen, selectConversation, loadConversation, newConversation,
    deleteConversation, selectModel, renameConversation, addImageFiles, removeAttachment, setDraft, clearError, stopMessage, sendMessage, openDrawer, closeDrawer, toggleDrawer,
  };
});

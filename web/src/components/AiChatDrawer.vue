<template>
  <Teleport to="body">
    <div class="chat-layer" :class="{ 'is-open': chat.open, 'theme-light': themeLight }">
      <!-- 右下角全局入口 -->
      <button type="button" class="chat-fab" :class="{ hidden: chat.open }" title="AI 对话" aria-label="打开 AI 对话" @click="chat.openDrawer()">
        <span class="fab-halo" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M20.6 11.4a8.4 8.4 0 0 1-8.5 8.4H7.2L3.4 22.2v-5.3A8.4 8.4 0 1 1 20.6 11.4Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          <path d="m11.7 7.2.85 2.25 2.25.85-2.25.85-.85 2.25-.85-2.25-2.25-.85 2.25-.85.85-2.25Z" fill="currentColor" />
        </svg>
      </button>

      <!-- 右侧非模态抽屉：不设遮罩，左侧页面可继续切换与操作 -->
      <aside class="chat-drawer" :class="{ open: chat.open }" :inert="!chat.open" aria-label="AI 对话" @dragenter.prevent="onDrawerDragEnter" @dragover.prevent="onDrawerDragOver" @dragleave="onDrawerDragLeave" @drop.prevent="onDrawerDrop">
        <section class="session-pane" aria-label="对话列表">
          <div class="sp-head">
            <span class="sp-title">对话</span>
            <span v-if="chat.conversations.length" class="sp-count">{{ chat.conversations.length }}</span>
            <button type="button" class="sp-add" :disabled="!canCreateConversation || chat.creating" :title="addButtonTitle" aria-label="新建对话" @click="onNewConversation">
              <LoaderCircle v-if="chat.creating" :size="14" class="spin" />
              <Plus v-else :size="15" />
            </button>
          </div>
          <div ref="listRef" class="sp-list">
            <template v-if="chat.loadingList && !chat.conversations.length">
              <div v-for="n in 4" :key="n" class="sk sp-skel" />
            </template>
            <div v-else-if="!chat.conversations.length" class="sp-empty">{{ chat.connectionsLoaded ? '暂无对话' : '正在加载…' }}</div>
            <template v-else>
              <template v-for="conversation in chat.conversations" :key="conversation.id">
                <div v-if="isEditingListTitle(conversation)" class="conv-row editing">
                  <input :ref="setTitleInput" v-model="titleDraft" class="conv-title-input" type="text" maxlength="80" placeholder="输入对话标题" aria-label="编辑对话标题" @keydown.enter.prevent.stop="commitTitle" @keydown.esc.prevent.stop="cancelEditTitle" @blur="commitTitle" />
                </div>
                <div v-else class="conv-row" :class="{ active: conversation.id === chat.activeId, busy: isBusy(conversation.id) }">
                  <button type="button" class="conv-open" :title="`${conversation.title || '新对话'}（双击重命名）`" @click="onSelectConversation(conversation.id)" @dblclick.stop="startEditTitle(conversation, 'list')">{{ conversation.title || '新对话' }}</button>
                  <span v-if="isBusy(conversation.id)" class="conv-busy" aria-label="正在回复"><i></i><i></i><i></i></span>
                  <button v-else type="button" class="conv-del" title="删除对话" :aria-label="`删除对话 ${conversation.title || '新对话'}`" @click="confirmDelete(conversation)"><X :size="12" /></button>
                </div>
              </template>
            </template>
          </div>
        </section>

        <section class="chat-pane">
          <header class="chat-head">
            <div class="chat-brand">
              <span class="brand-orb"><Sparkles :size="15" /></span>
              <div class="brand-copy">
                <div class="brand-title-row">
                  <input v-if="isEditingHeader" :ref="setTitleInput" v-model="titleDraft" class="title-input" type="text" maxlength="80" placeholder="输入对话标题" aria-label="编辑对话标题" @keydown.enter.prevent.stop="commitTitle" @keydown.esc.prevent.stop="cancelEditTitle" @blur="commitTitle" />
                  <template v-else>
                    <span class="brand-title" :class="{ editable: Boolean(activeConversation) }" :title="activeConversation ? `${activeConversation.title || '新对话'}（双击编辑标题）` : 'Lumina AI'" @dblclick="startEditTitle()">{{ headerTitle }}</span>
                    <button v-if="activeConversation" type="button" class="title-edit-btn" title="编辑标题" aria-label="编辑对话标题" @click="startEditTitle()"><Pencil :size="11.5" /></button>
                  </template>
                </div>
                <div class="brand-status" :class="{ busy: activeStreaming }"><i class="status-dot"></i><span class="brand-status-text">{{ headerSubText }}</span></div>
              </div>
            </div>
            <div class="head-actions">
              <div ref="modelWrapRef" class="model-wrap">
                <button type="button" class="model-btn" :class="{ open: modelMenuOpen, warn: !modelDisplay.available && chat.connectionsLoaded }" :aria-expanded="modelMenuOpen" aria-haspopup="listbox" :title="modelButtonTitle" @click="toggleModelMenu">
                  <span class="model-provider">{{ modelDisplay.connectionName }}</span>
                  <span class="model-name">{{ modelDisplay.modelId }}</span>
                  <ChevronDown :size="13" class="model-caret" />
                </button>
                <div v-if="modelMenuOpen" class="model-menu" role="listbox" aria-label="选择模型">
                  <div class="mm-head"><strong>选择模型</strong><span>来自已配置的 LLM 服务</span></div>
                  <label v-if="chat.totalModelCount > 6" class="mm-search">
                    <Search :size="13" />
                    <input v-model="modelQuery" type="text" placeholder="搜索模型…" autocomplete="off" spellcheck="false" />
                  </label>
                  <div class="mm-scroll">
                    <template v-if="filteredGroups.length">
                      <div v-for="group in filteredGroups" :key="group.connectionId" class="mm-group">
                        <div class="mm-group-head">
                          <span class="mm-badge">{{ group.connectionName.slice(0, 1).toUpperCase() }}</span>
                          <div class="mm-group-copy"><strong>{{ group.connectionName }}</strong><small>{{ protocolName(group.protocol) }} · 已启用</small></div>
                          <span class="mm-group-count">{{ group.models.length }} 个模型</span>
                        </div>
                        <button v-for="model in group.models" :key="model.id" type="button" class="mm-item" :class="{ selected: isCurrentModel(group.connectionId, model.id) }" role="option" :aria-selected="isCurrentModel(group.connectionId, model.id)" :disabled="activeStreaming || switchingModel || isVisionBlocked(model)" :title="modelItemTitle(model)" @click="onSelectModel(group.connectionId, model.id)">
                          <span class="mm-item-name">{{ model.id }}</span>
                          <span v-if="model.isDefault" class="mm-tag">默认</span>
                          <span v-if="model.vision === 'supported'" class="mm-tag vision">视觉</span>
                          <Check v-if="isCurrentModel(group.connectionId, model.id)" :size="13" class="mm-check" />
                          <span v-else class="mm-check ghost"></span>
                        </button>
                      </div>
                    </template>
                    <div v-else class="mm-empty">{{ chat.connectionsLoaded ? (modelQuery.trim() ? '没有匹配的模型，换个关键词试试' : '尚未配置可用的文本模型') : '正在读取已配置的服务…' }}</div>
                  </div>
                  <button type="button" class="mm-manage" @click="goLlmSettings"><Settings2 :size="13" /><span>管理 LLM 服务</span><ChevronRight :size="13" /></button>
                </div>
              </div>
              <button type="button" class="head-icon" title="收起对话（Esc）" aria-label="收起对话" @click="chat.closeDrawer()"><PanelRightClose :size="17" /></button>
            </div>
          </header>

          <div ref="scrollRef" class="chat-scroll" @scroll="onScroll">
            <div v-if="!chat.activeConversation" class="chat-state">
              <div class="state-orb"><Sparkles :size="23" /></div>
              <h3>{{ chat.loadingList ? '正在准备对话…' : '还没有可用的对话模型' }}</h3>
              <p>{{ chat.loadingList ? '正在读取已配置的模型与会话记录。' : '先在「设置 → LLM 服务」添加并启用服务与文本模型，再回来开始对话。' }}</p>
              <button v-if="!chat.loadingList" type="button" class="state-cta" @click="goLlmSettings"><Settings2 :size="14" />去配置 LLM 服务</button>
            </div>
            <div v-else-if="activeRuntime && !activeRuntime.loaded && activeRuntime.loading" class="chat-state">
              <LoaderCircle :size="20" class="spin muted-icon" />
              <p>正在读取对话…</p>
            </div>
            <template v-else-if="activeRuntime">
              <div v-if="!visibleMessages.length" class="chat-state empty-chat">
                <div class="state-orb"><Sparkles :size="23" /></div>
                <h3>{{ attachments.length ? '图片已就绪' : '今天想聊点什么？' }}</h3>
                <p>{{ attachments.length ? '可以直接发送让 AI 反推出提示词，或在下方补充你的要求。' : '我可以帮你润色提示词、翻译文案，或一起拆解创作思路。' }}</p>
                <div class="sugg-list">
                  <button v-for="suggestion in SUGGESTIONS" :key="suggestion.label" type="button" class="sugg" :disabled="!canSend || activeStreaming" @click="onSuggestion(suggestion)">
                    <span class="sugg-ico"><component :is="suggestion.icon" :size="13" /></span>
                    <span class="sugg-text">{{ suggestion.label }}</span>
                    <ArrowRight :size="12" class="sugg-arrow" />
                  </button>
                </div>
                <p v-if="emptyHint" class="empty-hint">{{ emptyHint }}</p>
              </div>
              <template v-else>
                <div v-for="message in visibleMessages" :key="message.id" class="msg" :class="[message.role, message.status]">
                  <template v-if="message.role === 'user'">
                    <div class="user-bubble" :class="{ 'has-images': message.images?.length, 'images-only': message.images?.length && !message.content }">
                      <div v-if="message.images?.length" class="user-images" :class="{ single: message.images.length === 1 }">
                        <button v-for="(image, imageIndex) in message.images" :key="imageIndex" type="button" class="user-image-btn" :title="image.name || '查看图片'" :aria-label="`查看图片 ${image.name || ''}`" @click="openPreview(messageImageSrc(image))">
                          <img :src="messageImageSrc(image)" :alt="image.name || '图片'" loading="lazy" draggable="false" />
                        </button>
                      </div>
                      <div v-if="message.content" class="user-text">{{ message.content }}</div>
                    </div>
                  </template>
                  <template v-else>
                    <span class="msg-avatar"><Sparkles :size="13" /></span>
                    <div class="msg-main">
                      <div class="assistant-card">
                        <div v-if="message.status === 'generating' && !message.content" class="typing" aria-label="AI 正在输入"><i></i><i></i><i></i></div>
                        <template v-else>
                          <div class="msg-md" v-html="renderChatMarkdown(message.content)"></div>
                          <span v-if="message.status === 'generating'" class="stream-caret" aria-hidden="true"></span>
                        </template>
                        <div v-if="message.status === 'failed' && message.content.trim()" class="msg-note">回复已中断</div>
                        <div v-if="message.status === 'done' && message.content.trim()" class="msg-actions">
                          <button type="button" class="msg-act" title="复制回复" @click="onCopy(message)"><Copy :size="12" /><span>{{ copiedId === message.id ? '已复制' : '复制' }}</span></button>
                          <button type="button" class="msg-act primary" title="把回复填入创作页提示词输入框" @click="onFillCreate(message)"><Wand2 :size="12" /><span>填入创作页</span></button>
                        </div>
                      </div>
                    </div>
                  </template>
                </div>
              </template>
            </template>
          </div>

          <footer class="composer-area">
            <div v-if="activeRuntime?.error" class="chat-error" role="alert">
              <AlertCircle :size="14" />
              <span>{{ activeRuntime.error }}</span>
              <button type="button" title="关闭提示" aria-label="关闭错误提示" @click="chat.clearError()"><X :size="12" /></button>
            </div>
            <div class="composer" :class="{ disabled: !composerEnabled, dragging: draggingFiles }" @paste="onComposerPaste">
              <div v-if="attachments.length" class="attach-strip">
                <div v-for="attachment in attachments" :key="attachment.id" class="attach-item">
                  <img :src="attachment.dataUrl" :alt="attachment.name" draggable="false" @click="openPreview(attachment.dataUrl)" />
                  <button type="button" class="attach-remove" title="移除图片" :aria-label="`移除图片 ${attachment.name}`" @click="removeAttachment(attachment.id)"><X :size="10" /></button>
                </div>
                <span class="attach-count">{{ attachments.length }}/{{ CHAT_ATTACHMENTS_MAX }}</span>
              </div>
              <textarea ref="inputRef" v-model="draft" rows="1" :disabled="!composerEnabled" :placeholder="placeholder" aria-label="输入消息" @input="autoGrow" @keydown="onInputKeydown"></textarea>
              <div class="composer-tools">
                <div class="tools-left">
                  <button type="button" class="composer-tool" :disabled="!canAttach" :title="attachButtonTitle" aria-label="添加图片" @click="fileInputRef?.click()"><ImagePlus :size="15" /></button>
                  <span class="composer-hint">{{ composerHint }}</span>
                </div>
                <div class="tools-right">
                  <button v-if="activeStreaming" type="button" class="send-btn stop" title="停止生成" aria-label="停止生成" @click="stopGenerating"><Square :size="11" fill="currentColor" /></button>
                  <button v-else type="button" class="send-btn" :disabled="!canSubmit" title="发送（Enter）" aria-label="发送" @click="onSend"><ArrowUp :size="16" /></button>
                </div>
              </div>
            </div>
            <input ref="fileInputRef" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden @change="onFilePicked" />
            <div class="composer-foot">
              <span class="foot-state" :class="{ busy: activeStreaming }"><i></i><span>{{ footStateText }}</span></span>
              <span class="foot-note">内容由 AI 生成，请核对重要信息</span>
            </div>
          </footer>
        </section>
      </aside>

      <div v-if="draggingFiles" class="drop-mask" aria-hidden="true">
        <div class="drop-box"><ImagePlus :size="26" /><strong>松开鼠标添加图片</strong><span>支持 PNG、JPEG、WebP、GIF，每条消息最多 {{ CHAT_ATTACHMENTS_MAX }} 张</span></div>
      </div>
      <div v-if="previewUrl" class="chat-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" @click.self="closePreview">
        <button type="button" class="lightbox-close" title="关闭预览" aria-label="关闭预览" @click="closePreview"><X :size="18" /></button>
        <img :src="previewUrl" alt="图片预览" @click.stop />
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type Component } from 'vue';
import { useRouter } from 'vue-router';
import { useDialog, useMessage } from 'naive-ui';
import {
  AlertCircle, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Copy, Film, ImagePlus, Languages, LoaderCircle,
  PanelRightClose, Pencil, Plus, Search, Settings2, Sparkles, Square, Wand2, X,
} from 'lucide-vue-next';
import { useChatStore } from '@/stores/chat';
import { useStudioStore } from '@/stores/studio';
import { CHAT_ATTACHMENTS_MAX, type ChatConversationSummary, type ChatMessage, type ChatMessageImage } from '@/chat-types';
import { renderChatMarkdown } from '@/chat-format';
import { cleanPrompt, copyToClipboard } from '@/api';

const SUGGESTIONS: { label: string; icon: Component; sample: string }[] = [
  { label: '优化一段提示词', icon: Sparkles, sample: '帮我优化一段提示词：清晨的街角咖啡馆，一个女生坐在窗边看书，9:16 竖构图' },
  { label: '把提示词翻译成英文', icon: Languages, sample: '把这段提示词翻译成英文：清晨的街角咖啡馆，女生靠窗看书，35mm 胶片质感' },
  { label: '构思 4 个分镜脚本', icon: Film, sample: '帮我构思 4 个 30 秒春季新品短片的分镜' },
];

const PROTOCOL_NAMES: Record<string, string> = {
  'openai-compatible': 'OpenAI 兼容', glm: 'GLM', deepseek: 'DeepSeek', ollama: 'Ollama 原生',
};

const chat = useChatStore();
const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();
const dialog = useDialog();

const listRef = ref<HTMLElement | null>(null);
const scrollRef = ref<HTMLElement | null>(null);
const modelWrapRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLTextAreaElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const titleInputEl = ref<HTMLInputElement | null>(null);
const editingTitle = ref<{ id: string; source: 'header' | 'list' } | null>(null);
const titleDraft = ref('');
const titleSaving = ref(false);
const previewUrl = ref('');
const draggingFiles = ref(false);
let dragDepth = 0;
const themeLight = computed(() => !studio.isDark);
const modelMenuOpen = ref(false);
const modelQuery = ref('');
const switchingModel = ref(false);
const stickBottom = ref(true);
const copiedId = ref('');
let copyTimer = 0;

const activeConversation = computed(() => chat.activeConversation);
const activeRuntime = computed(() => chat.activeRuntime);
const activeStreaming = computed(() => Boolean(activeRuntime.value?.streaming));
const attachments = computed(() => activeRuntime.value?.attachments ?? []);
const visibleMessages = computed<ChatMessage[]>(() => (activeRuntime.value?.messages || []).filter(message => !(message.role === 'assistant' && message.status === 'failed' && !message.content.trim())));
const canCreateConversation = computed(() => chat.modelGroups.length > 0);
const composerEnabled = computed(() => Boolean(activeConversation.value && chat.activeBindingAvailable && activeRuntime.value?.loaded && chat.modelGroups.length));
const canSend = computed(() => composerEnabled.value && !activeStreaming.value);
const canAttach = computed(() => composerEnabled.value && chat.activeModelVisionAllowed && attachments.value.length < CHAT_ATTACHMENTS_MAX);
const isEditingHeader = computed(() => Boolean(editingTitle.value && activeConversation.value && editingTitle.value.source === 'header' && editingTitle.value.id === activeConversation.value.id));
const headerTitle = computed(() => activeConversation.value?.title || 'Lumina AI');

const modelDisplay = computed(() => {
  const conversation = activeConversation.value;
  if (conversation) {
    const connection = chat.connections.find(item => item.id === conversation.connectionId);
    return {
      connectionName: connection?.name || conversation.connectionName || '不可用',
      modelId: conversation.modelId,
      available: chat.isBindingAvailable(conversation.connectionId, conversation.modelId),
    };
  }
  const fallback = chat.resolvedDefaultBinding;
  if (fallback) return { connectionName: fallback.connectionName, modelId: fallback.modelId, available: true };
  return { connectionName: '未配置', modelId: chat.connectionsLoaded ? '请添加模型' : '加载中…', available: false };
});
const modelButtonTitle = computed(() => (modelDisplay.value.available ? `${modelDisplay.value.connectionName} / ${modelDisplay.value.modelId}` : '选择或配置模型'));
const addButtonTitle = computed(() => (canCreateConversation.value ? '新建对话' : chat.connectionsLoaded ? '请先在设置中配置文本模型' : '正在读取 LLM 配置…'));

const filteredGroups = computed(() => {
  const query = modelQuery.value.trim().toLowerCase();
  if (!query) return chat.modelGroups;
  return chat.modelGroups
    .map(group => ({ ...group, models: group.models.filter(model => model.id.toLowerCase().includes(query)) }))
    .filter(group => group.models.length > 0);
});

const statusText = computed(() => {
  if (activeStreaming.value) return '正在回复…';
  if (!chat.connectionsLoaded) return '正在读取配置…';
  if (!chat.modelGroups.length) return '未配置模型';
  if (activeConversation.value && !chat.activeBindingAvailable) return '模型不可用';
  if (activeRuntime.value?.error) return '上次回复中断';
  return '在线 · 随时待命';
});
const headerSubText = computed(() => (activeConversation.value ? `Lumina AI · ${statusText.value}` : statusText.value));

const emptyHint = computed(() => {
  if (!chat.connectionsLoaded) return '';
  if (!chat.modelGroups.length) return '尚未配置可用的文本模型，请先在设置中添加 LLM 服务。';
  if (activeConversation.value && !chat.activeBindingAvailable) return '当前会话的模型已不可用，请在右上角切换模型。';
  return '';
});

const placeholder = computed(() => {
  if (!chat.connectionsLoaded) return '正在读取模型配置…';
  if (!chat.modelGroups.length) return '请先配置 LLM 服务与文本模型';
  if (!activeConversation.value) return '正在准备对话…';
  if (!chat.activeBindingAvailable) return '当前模型不可用，请先切换模型';
  if (!activeRuntime.value?.loaded) return '正在读取对话…';
  if (attachments.value.length) {
    if (!chat.activeModelVisionAllowed) return '当前模型不支持图片输入，请切换模型或移除图片';
    return '补充要求，或直接发送让 AI 反推提示词…（Enter 发送）';
  }
  return '给 AI 发消息…（Enter 发送 / Shift+Enter 换行）';
});

const draft = computed({
  get: () => activeRuntime.value?.draft ?? '',
  set: (value: string) => chat.setDraft(value),
});
const canSubmit = computed(() => canSend.value && (draft.value.trim().length > 0 || attachments.value.length > 0) && (!attachments.value.length || chat.activeModelVisionAllowed));
const attachButtonTitle = computed(() => {
  if (!composerEnabled.value) return '请先准备对话';
  if (!chat.activeModelVisionAllowed) return '当前模型不支持图片输入，请切换支持视觉的模型';
  if (attachments.value.length >= CHAT_ATTACHMENTS_MAX) return `每条消息最多添加 ${CHAT_ATTACHMENTS_MAX} 张图片`;
  return '添加图片（也可直接粘贴或拖入）';
});

const composerHint = computed(() => {
  if (activeStreaming.value) return '正在生成回复…';
  if (!composerEnabled.value) return '';
  return 'Enter 发送 · Shift+Enter 换行';
});

const footStateText = computed(() => {
  if (activeStreaming.value) return '正在生成…';
  if (!chat.connectionsLoaded) return '读取配置中';
  if (!chat.modelGroups.length) return '未配置模型';
  if (activeConversation.value && !chat.activeBindingAvailable) return '模型不可用';
  return activeConversation.value ? '已就绪' : '等待配置';
});

function protocolName(value: string) { return PROTOCOL_NAMES[value] || value; }
function isBusy(id: string) { return chat.isConversationBusy(id); }
function isCurrentModel(connectionId: string, modelId: string) {
  return Boolean(activeConversation.value && activeConversation.value.connectionId === connectionId && activeConversation.value.modelId === modelId);
}
function isVisionBlocked(model: { vision: string }) {
  return attachments.value.length > 0 && model.vision === 'unsupported';
}
function modelItemTitle(model: { id: string; vision: string }) {
  if (activeStreaming.value) return '回复生成中，暂不能切换模型';
  if (isVisionBlocked(model)) return '该模型不支持图片输入';
  return model.id;
}
function messageImageSrc(image: ChatMessageImage) {
  if (image.dataUrl) return image.dataUrl;
  return image.file ? `/api/chat/images/${encodeURIComponent(image.file)}` : '';
}
function setTitleInput(element: unknown) {
  titleInputEl.value = element instanceof HTMLInputElement ? element : null;
}
function isEditingListTitle(conversation: ChatConversationSummary) {
  return Boolean(editingTitle.value && editingTitle.value.source === 'list' && editingTitle.value.id === conversation.id);
}

function autoGrow() {
  const el = inputRef.value;
  if (!el) return;
  el.style.height = 'auto';
  const height = Math.min(Math.max(el.scrollHeight, 22), 112);
  el.style.height = `${height}px`;
  el.style.overflowY = el.scrollHeight > 112 ? 'auto' : 'hidden';
}

function scrollToBottom(smooth = false) {
  const el = scrollRef.value;
  if (!el) return;
  if (smooth && typeof el.scrollTo === 'function') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  else el.scrollTop = el.scrollHeight;
}
function onScroll() {
  const el = scrollRef.value;
  if (!el) return;
  stickBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 56;
}

async function syncAfterOpen() {
  await chat.syncOnOpen();
  if (!chat.open) return;
  stickBottom.value = true;
  await nextTick();
  scrollToBottom(false);
  autoGrow();
  if (composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}

async function onSelectConversation(id: string) {
  if (id === chat.activeId) { if (composerEnabled.value) inputRef.value?.focus({ preventScroll: true }); return; }
  modelMenuOpen.value = false;
  stickBottom.value = true;
  await chat.selectConversation(id);
  await nextTick();
  scrollToBottom(false);
  autoGrow();
  if (chat.open && composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}

async function onNewConversation() {
  if (chat.creating) return;
  modelMenuOpen.value = false;
  const result = await chat.newConversation();
  if (result.error) { msg.warning(result.error); return; }
  stickBottom.value = true;
  await nextTick();
  scrollToBottom(false);
  autoGrow();
  if (chat.open && composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}

function confirmDelete(conversation: ChatConversationSummary) {
  if (isBusy(conversation.id)) { msg.warning('回复生成中，暂不能删除该对话'); return; }
  dialog.warning({
    title: '删除对话',
    content: `将删除「${conversation.title || '新对话'}」及其全部消息，删除后无法恢复。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const result = await chat.deleteConversation(conversation.id);
      if (!result.ok) msg.error(result.error || '删除对话失败');
    },
  });
}

function toggleModelMenu() {
  if (modelMenuOpen.value) { modelMenuOpen.value = false; return; }
  modelQuery.value = '';
  modelMenuOpen.value = true;
  void chat.refreshConnections();
}

async function onSelectModel(connectionId: string, modelId: string) {
  if (activeStreaming.value || switchingModel.value) return;
  if (isCurrentModel(connectionId, modelId)) { modelMenuOpen.value = false; return; }
  switchingModel.value = true;
  const result = await chat.selectModel(connectionId, modelId);
  switchingModel.value = false;
  if (!result.ok) { msg.error(result.error || '切换模型失败'); return; }
  modelMenuOpen.value = false;
  modelQuery.value = '';
  if (composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}

function startEditTitle(conversation?: ChatConversationSummary, source: 'header' | 'list' = 'header') {
  const target = conversation || activeConversation.value;
  if (!target) return;
  modelMenuOpen.value = false;
  if (chat.activeId !== target.id) void chat.selectConversation(target.id);
  titleDraft.value = target.title || '';
  editingTitle.value = { id: target.id, source };
  nextTick(() => {
    const input = titleInputEl.value;
    if (input) { input.focus(); input.select(); }
  });
}
function cancelEditTitle() {
  editingTitle.value = null;
  titleDraft.value = '';
}
async function commitTitle() {
  const edit = editingTitle.value;
  if (!edit || titleSaving.value) return;
  const current = chat.conversations.find(item => item.id === edit.id);
  if (!current) { editingTitle.value = null; titleDraft.value = ''; return; }
  const value = titleDraft.value.replace(/\s+/g, ' ').trim();
  if (!value) {
    msg.warning('对话标题不能为空');
    nextTick(() => titleInputEl.value?.focus());
    return;
  }
  if (value === current.title) { editingTitle.value = null; titleDraft.value = ''; return; }
  titleSaving.value = true;
  const result = await chat.renameConversation(edit.id, value);
  titleSaving.value = false;
  if (!result.ok) {
    msg.error(result.error || '修改标题失败');
    nextTick(() => titleInputEl.value?.focus());
    return;
  }
  editingTitle.value = null;
  titleDraft.value = '';
  await nextTick();
  if (chat.open && composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}

async function onAddFiles(files: File[], pasted = false) {
  if (!files.length) return;
  const result = await chat.addImageFiles(files, { pasted });
  if (!result.ok && result.error) { msg.warning(result.error); return; }
  await nextTick();
  autoGrow();
  if (chat.open && composerEnabled.value) inputRef.value?.focus({ preventScroll: true });
}
function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (files.length) void onAddFiles(files, false);
}
function onComposerPaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data) return;
  const files: File[] = [];
  for (const item of Array.from(data.items || [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) {
    for (const file of Array.from(data.files || [])) if (file.type.startsWith('image/')) files.push(file);
  }
  if (!files.length) return;
  event.preventDefault();
  void onAddFiles(files, true);
}
function removeAttachment(id: string) {
  chat.removeAttachment(id);
  nextTick(() => { if (composerEnabled.value) inputRef.value?.focus({ preventScroll: true }); });
}
function openPreview(url: string) { if (url) previewUrl.value = url; }
function closePreview() { previewUrl.value = ''; }
function hasDraggedFiles(event: DragEvent) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}
function onDrawerDragEnter(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  dragDepth += 1;
  draggingFiles.value = canAttach.value;
}
function onDrawerDragOver(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  draggingFiles.value = canAttach.value;
  if (event.dataTransfer) event.dataTransfer.dropEffect = canAttach.value ? 'copy' : 'none';
}
function onDrawerDragLeave(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) draggingFiles.value = false;
}
function onDrawerDrop(event: DragEvent) {
  dragDepth = 0;
  draggingFiles.value = false;
  const all = Array.from(event.dataTransfer?.files || []);
  if (!all.length) return;
  const images = all.filter(file => file.type.startsWith('image/'));
  if (!images.length) { msg.warning('仅支持 PNG、JPEG、WebP 或 GIF 图片'); return; }
  void onAddFiles(images, false);
}

function goLlmSettings() {
  modelMenuOpen.value = false;
  chat.closeDrawer();
  void router.push({ path: '/settings', query: { section: 'llm' } });
}

async function onSend() {
  if (activeStreaming.value || !canSubmit.value) return;
  stickBottom.value = true;
  const pending = chat.sendMessage();
  await nextTick();
  scrollToBottom(false);
  autoGrow();
  inputRef.value?.focus({ preventScroll: true });
  const result = await pending;
  if (!result.ok && result.error) msg.warning(result.error);
}

async function onSuggestion(suggestion: { sample: string }) {
  if (activeStreaming.value || !canSend.value) return;
  stickBottom.value = true;
  const pending = chat.sendMessage(suggestion.sample);
  await nextTick();
  scrollToBottom(false);
  const result = await pending;
  if (!result.ok && result.error) msg.warning(result.error);
}

function stopGenerating() { chat.stopMessage(); }

function onInputKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (!activeStreaming.value) void onSend();
}

async function onCopy(message: ChatMessage) {
  await copyToClipboard(message.content);
  copiedId.value = message.id;
  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => { if (copiedId.value === message.id) copiedId.value = ''; }, 1600);
}

function onFillCreate(message: ChatMessage) {
  const prompt = cleanPrompt(message.content).trim();
  if (!prompt) { msg.warning('这条回复没有可填入的文本'); return; }
  studio.sendToCreate({ prompt });
  chat.closeDrawer();
  void router.push('/create');
  msg.success('已填入创作页提示词');
}

function onDocPointerDown(event: PointerEvent) {
  if (!modelMenuOpen.value) return;
  const wrap = modelWrapRef.value;
  if (wrap && event.target instanceof Node && !wrap.contains(event.target)) modelMenuOpen.value = false;
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !chat.open) return;
  if (previewUrl.value) { previewUrl.value = ''; event.stopPropagation(); return; }
  if (document.querySelector('.n-dialog, .n-modal')) return;
  if (modelMenuOpen.value) { modelMenuOpen.value = false; event.stopPropagation(); return; }
  chat.closeDrawer();
}

watch(() => chat.open, (isOpen) => {
  if (!isOpen) {
    modelMenuOpen.value = false;
    editingTitle.value = null;
    titleDraft.value = '';
    previewUrl.value = '';
    draggingFiles.value = false;
    dragDepth = 0;
    return;
  }
  void syncAfterOpen();
});
watch(() => chat.activeId, async () => {
  modelMenuOpen.value = false;
  modelQuery.value = '';
  if (editingTitle.value && editingTitle.value.source === 'header' && editingTitle.value.id !== chat.activeId) {
    editingTitle.value = null;
    titleDraft.value = '';
  }
  stickBottom.value = true;
  await nextTick();
  scrollToBottom(false);
  autoGrow();
  const row = listRef.value?.querySelector('.conv-row.active');
  if (row instanceof HTMLElement) row.scrollIntoView({ block: 'nearest' });
});
watch(() => {
  const runtime = chat.activeRuntime;
  const last = runtime?.messages[runtime.messages.length - 1];
  return [chat.activeId, runtime?.loaded, runtime?.messages.length ?? 0, last?.content.length ?? 0, last?.status ?? '', runtime?.error ?? ''].join('|');
}, async () => {
  if (!chat.open) return;
  await nextTick();
  if (stickBottom.value) scrollToBottom(false);
});
watch(draft, async () => { await nextTick(); autoGrow(); });

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true);
  window.addEventListener('keydown', onWindowKeydown);
  if (chat.open) void syncAfterOpen();
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true);
  window.removeEventListener('keydown', onWindowKeydown);
  window.clearTimeout(copyTimer);
});
</script>

<style scoped>
.chat-layer {
  --ct-bg: linear-gradient(180deg, rgba(25, 28, 42, 0.975) 0%, rgba(15, 18, 29, 0.97) 100%);
  --ct-side: rgba(255, 255, 255, 0.035);
  --ct-side-line: rgba(255, 255, 255, 0.075);
  --ct-card: rgba(255, 255, 255, 0.055);
  --ct-card-border: rgba(255, 255, 255, 0.09);
  --ct-card-shadow: 0 12px 26px -20px rgba(0, 0, 0, 0.6);
  --ct-input: rgba(255, 255, 255, 0.06);
  --ct-input-border: rgba(255, 255, 255, 0.12);
  --ct-user-bg: rgba(var(--pc-primary-rgb), 0.26);
  --ct-user-ink: #eef1ff;
  --ct-user-border: rgba(var(--pc-primary-rgb), 0.3);
  --ct-hover: rgba(255, 255, 255, 0.065);
  --ct-active: rgba(var(--pc-primary-rgb), 0.22);
  --ct-line: rgba(255, 255, 255, 0.08);
  --ct-line-strong: rgba(255, 255, 255, 0.14);
  --ct-ink: #eef1f8;
  --ct-ink-2: #c3cbdb;
  --ct-muted: #8f99af;
  --ct-faint: #707b92;
  --ct-panel: #1b1f2e;
  --ct-panel-shadow: 0 28px 60px -22px rgba(0, 0, 0, 0.7), 0 2px 8px rgba(0, 0, 0, 0.35);
  --ct-badge-bg: rgba(var(--pc-primary-rgb), 0.22);
  --ct-accent-ink: var(--pc-primary);
  --ct-accent-ink: color-mix(in srgb, var(--pc-primary) 42%, #ffffff);
  --ct-shadow: -28px 0 70px -26px rgba(0, 0, 0, 0.68), inset 1px 0 0 rgba(255, 255, 255, 0.06);
  --ct-danger: #fda4af;
  --ct-danger-bg: rgba(244, 63, 94, 0.13);
  --ct-danger-border: rgba(244, 63, 94, 0.28);
  --ct-on-ink: #151926;
  position: fixed;
  inset: 0;
  z-index: 80;
  pointer-events: none;
  color: var(--ct-ink);
  font-family: var(--font, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
}

.chat-layer.theme-light {
  --ct-bg: linear-gradient(180deg, rgba(253, 253, 255, 0.98) 0%, rgba(247, 248, 253, 0.97) 100%);
  --ct-side: #f1f3f9;
  --ct-side-line: rgba(15, 23, 42, 0.08);
  --ct-card: #ffffff;
  --ct-card-border: rgba(15, 23, 42, 0.07);
  --ct-card-shadow: 0 9px 22px -19px rgba(30, 41, 59, 0.38);
  --ct-input: #ffffff;
  --ct-input-border: rgba(15, 23, 42, 0.12);
  --ct-user-bg: rgba(var(--pc-primary-rgb), 0.11);
  --ct-user-ink: var(--pc-text);
  --ct-user-border: rgba(var(--pc-primary-rgb), 0.16);
  --ct-hover: rgba(var(--pc-primary-rgb), 0.06);
  --ct-active: rgba(var(--pc-primary-rgb), 0.12);
  --ct-line: rgba(15, 23, 42, 0.08);
  --ct-line-strong: rgba(15, 23, 42, 0.15);
  --ct-ink: var(--pc-text);
  --ct-ink-2: #364152;
  --ct-muted: #697386;
  --ct-faint: #929caf;
  --ct-panel: #ffffff;
  --ct-panel-shadow: 0 26px 54px -20px rgba(30, 27, 75, 0.32), 0 3px 10px rgba(15, 23, 42, 0.06);
  --ct-badge-bg: rgba(var(--pc-primary-rgb), 0.11);
  --ct-accent-ink: var(--pc-primary);
  --ct-accent-ink: color-mix(in srgb, var(--pc-primary) 74%, #111827);
  --ct-shadow: -28px 0 70px -28px rgba(30, 27, 75, 0.42), inset 1px 0 0 rgba(255, 255, 255, 0.85);
  --ct-danger: #dc2626;
  --ct-danger-bg: rgba(244, 63, 94, 0.08);
  --ct-danger-border: rgba(244, 63, 94, 0.22);
  --ct-on-ink: #ffffff;
}

/* ---------- 悬浮入口 ---------- */
.chat-fab {
  position: absolute;
  right: 26px;
  bottom: 26px;
  width: 56px;
  height: 56px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #fff;
  cursor: pointer;
  pointer-events: auto;
  background: linear-gradient(140deg, var(--pc-primary) 0%, color-mix(in srgb, var(--pc-primary) 76%, #ffffff) 48%, var(--pc-accent) 140%);
  box-shadow: 0 16px 34px -10px rgba(var(--pc-primary-rgb), 0.68), 0 4px 10px -2px rgba(15, 23, 42, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.4);
  transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease, box-shadow 0.2s ease;
}
.chat-fab:hover { transform: translateY(-2px) scale(1.045); box-shadow: 0 20px 40px -10px rgba(var(--pc-primary-rgb), 0.75), 0 4px 10px -2px rgba(15, 23, 42, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.44); }
.chat-fab:active { transform: translateY(0) scale(0.96); }
.chat-fab:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 4px; }
.chat-fab svg { width: 26px; height: 26px; display: block; position: relative; z-index: 1; }
.fab-halo { position: absolute; inset: -7px; border-radius: 50%; background: radial-gradient(circle, rgba(var(--pc-primary-rgb), 0.55), rgba(var(--pc-primary-rgb), 0) 68%); filter: blur(7px); opacity: 0.72; pointer-events: none; }
.chat-fab.hidden { opacity: 0; pointer-events: none; transform: scale(0.72) translateY(8px); }

/* ---------- 抽屉骨架 ---------- */
.chat-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(560px, calc(100vw - 12px));
  display: flex;
  overflow: hidden;
  background: var(--ct-bg);
  backdrop-filter: blur(26px) saturate(140%);
  -webkit-backdrop-filter: blur(26px) saturate(140%);
  border-left: 1px solid var(--ct-side-line);
  border-radius: 24px 0 0 24px;
  box-shadow: var(--ct-shadow);
  color: var(--ct-ink);
  pointer-events: none;
  visibility: hidden;
  opacity: 0;
  transform: translateX(calc(100% + 36px));
  transition: transform 0.34s cubic-bezier(0.22, 0.9, 0.3, 1), opacity 0.22s ease, visibility 0s linear 0.34s;
}
.chat-drawer.open {
  pointer-events: auto;
  visibility: visible;
  opacity: 1;
  transform: translateX(0);
  transition: transform 0.34s cubic-bezier(0.22, 0.9, 0.3, 1), opacity 0.22s ease, visibility 0s;
}

/* ---------- 紧凑会话列表 ---------- */
.session-pane {
  flex-shrink: 0;
  width: 148px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 12px 8px 10px;
  background: var(--ct-side);
  border-right: 1px solid var(--ct-side-line);
}
.sp-head { display: flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 2px 4px 9px 6px; }
.sp-title { font-size: 14px; font-weight: 800; letter-spacing: -0.01em; line-height: 1.2; }
.sp-count { font-size: 10.5px; font-weight: 700; line-height: 1.5; padding: 1px 6px; border-radius: 999px; background: var(--ct-badge-bg); color: var(--ct-accent-ink); font-variant-numeric: tabular-nums; }
.sp-add {
  margin-left: auto;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--ct-line);
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--ct-muted);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.sp-add:hover:not(:disabled) { background: var(--ct-active); color: var(--ct-accent-ink); border-color: transparent; }
.sp-add:disabled { opacity: 0.42; cursor: not-allowed; }
.sp-add:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 1px; }
.sp-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; padding-right: 1px; scrollbar-width: thin; }
.sp-skel { height: 30px; flex-shrink: 0; margin-bottom: 2px; border-radius: 9px; }
.sp-empty { padding: 18px 6px; font-size: 11.5px; line-height: 1.6; color: var(--ct-faint); text-align: center; }
.conv-row { position: relative; display: flex; align-items: center; flex-shrink: 0; }
.conv-row.active::before { content: ""; position: absolute; left: 0; top: 8px; bottom: 8px; width: 2.5px; border-radius: 999px; background: var(--pc-primary); z-index: 1; pointer-events: none; }
.conv-open {
  width: 100%;
  height: 32px;
  padding: 0 27px 0 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--ct-ink-2);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.conv-open:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: -2px; }
.conv-title-input { width: 100%; height: 32px; padding: 0 8px; border: 1px solid rgba(var(--pc-primary-rgb), 0.55); border-radius: 9px; background: var(--ct-card); color: var(--ct-ink); font: inherit; font-size: 12.5px; font-weight: 600; outline: none; box-shadow: 0 0 0 2px rgba(var(--pc-primary-rgb), 0.12); }
.conv-row:hover .conv-open { background: var(--ct-hover); color: var(--ct-ink); }
.conv-row.active .conv-open { background: var(--ct-active); color: var(--ct-accent-ink); font-weight: 650; }
.conv-del {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--ct-faint);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.conv-row:hover .conv-del, .conv-row:focus-within .conv-del { opacity: 1; pointer-events: auto; }
.conv-del:hover { background: rgba(244, 63, 94, 0.14); color: #f43f5e; }
.conv-busy { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); display: inline-flex; align-items: center; gap: 2px; pointer-events: none; }
.conv-busy i { width: 3px; height: 3px; border-radius: 50%; background: var(--pc-primary); opacity: 0.55; animation: ctBlink 1.1s infinite ease-in-out; }
.conv-busy i:nth-child(2) { animation-delay: 0.15s; }
.conv-busy i:nth-child(3) { animation-delay: 0.3s; }
@keyframes ctBlink { 0%, 100% { opacity: 0.3; transform: translateY(0); } 45% { opacity: 1; transform: translateY(-2px); } }

/* ---------- 对话区 ---------- */
.chat-pane { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; position: relative; }
.chat-head { position: relative; z-index: 10; flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 13px 14px 11px 16px; border-bottom: 1px solid var(--ct-line); }
.chat-brand { flex: 1; display: flex; align-items: center; gap: 9px; min-width: 0; }
.brand-orb { width: 32px; height: 32px; flex-shrink: 0; border-radius: 10px; display: grid; place-items: center; color: #fff; background: linear-gradient(135deg, var(--pc-primary), var(--pc-accent)); box-shadow: 0 8px 16px -8px rgba(var(--pc-primary-rgb), 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.34); }
.brand-copy { flex: 1; min-width: 0; }
.brand-title-row { display: flex; align-items: center; gap: 3px; min-width: 0; }
.brand-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 800; letter-spacing: -0.015em; line-height: 1.2; color: var(--ct-ink); }
.brand-title.editable { cursor: text; }
.title-edit-btn { flex-shrink: 0; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px; display: grid; place-items: center; background: transparent; color: var(--ct-faint); cursor: pointer; transition: background 0.14s ease, color 0.14s ease; }
.title-edit-btn:hover { background: var(--ct-hover); color: var(--ct-accent-ink); }
.title-edit-btn:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 1px; }
.title-input { flex: 1; width: 100%; min-width: 64px; height: 24px; padding: 0 6px; border: 1px solid rgba(var(--pc-primary-rgb), 0.55); border-radius: 7px; background: var(--ct-card); color: var(--ct-ink); font: inherit; font-size: 13px; font-weight: 700; outline: none; box-shadow: 0 0 0 2px rgba(var(--pc-primary-rgb), 0.12); }
.brand-status { display: flex; align-items: center; gap: 5px; margin-top: 3px; min-width: 0; font-size: 10.5px; line-height: 1.15; color: var(--ct-muted); white-space: nowrap; }
.brand-status-text { overflow: hidden; text-overflow: ellipsis; }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: #10b981; box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.13); flex-shrink: 0; }
.brand-status.busy .status-dot { background: var(--pc-primary); box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.16); animation: ctPulse 1.1s ease-in-out infinite; }
.head-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.head-icon { width: 30px; height: 30px; padding: 0; border: 0; border-radius: 9px; display: grid; place-items: center; background: transparent; color: var(--ct-muted); cursor: pointer; transition: background 0.14s, color 0.14s; }
.head-icon:hover { background: var(--ct-hover); color: var(--ct-ink); }
.head-icon:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 1px; }

/* model picker */
.model-wrap { position: relative; }
.model-btn {
  height: 32px;
  max-width: 205px;
  padding: 0 7px 0 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--ct-line-strong);
  border-radius: 10px;
  background: var(--ct-card);
  color: var(--ct-ink);
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}
.model-btn:hover, .model-btn.open { border-color: rgba(var(--pc-primary-rgb), 0.5); box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.1); }
.model-btn.warn { border-color: var(--ct-danger-border); }
.model-btn:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 1px; }
.model-provider { height: 19px; max-width: 62px; padding: 0 6px; flex-shrink: 0; display: inline-flex; align-items: center; overflow: hidden; text-overflow: ellipsis; border-radius: 6px; background: var(--ct-badge-bg); color: var(--ct-accent-ink); font-size: 10.5px; font-weight: 750; letter-spacing: 0.01em; }
.model-name { min-width: 0; max-width: 104px; overflow: hidden; text-overflow: ellipsis; font-size: 11.5px; font-weight: 650; color: var(--ct-ink); }
.model-caret { flex-shrink: 0; color: var(--ct-muted); transition: transform 0.18s ease; }
.model-btn.open .model-caret { transform: rotate(180deg); color: var(--ct-accent-ink); }

.model-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 30;
  width: min(332px, calc(100vw - 24px));
  max-height: min(432px, calc(100vh - 100px));
  display: flex;
  flex-direction: column;
  padding: 8px;
  border-radius: 16px;
  border: 1px solid var(--ct-line-strong);
  background: var(--ct-panel);
  box-shadow: var(--ct-panel-shadow);
  color: var(--ct-ink);
}
.mm-head { display: flex; flex-direction: column; gap: 2px; padding: 5px 8px 8px; flex-shrink: 0; }
.mm-head strong { font-size: 13px; font-weight: 750; letter-spacing: -0.01em; }
.mm-head span { font-size: 10.5px; color: var(--ct-muted); }
.mm-search { display: flex; align-items: center; gap: 6px; flex-shrink: 0; height: 32px; margin: 0 4px 6px; padding: 0 9px; border-radius: 10px; background: var(--ct-hover); color: var(--ct-muted); }
.mm-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 12px; color: var(--ct-ink); }
.mm-search input::placeholder { color: var(--ct-faint); }
.mm-scroll { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; padding-right: 2px; }
.mm-group { display: flex; flex-direction: column; gap: 1px; }
.mm-group-head { display: flex; align-items: center; gap: 8px; padding: 6px 7px 7px; margin-bottom: 1px; border-radius: 11px; background: linear-gradient(120deg, rgba(var(--pc-primary-rgb), 0.09), rgba(var(--pc-primary-rgb), 0.035)); }
.mm-badge { width: 24px; height: 24px; flex-shrink: 0; border-radius: 8px; display: grid; place-items: center; background: linear-gradient(135deg, var(--pc-primary), var(--pc-accent)); color: #fff; font-size: 10.5px; font-weight: 800; }
.mm-group-copy { min-width: 0; }
.mm-group-copy strong { display: block; font-size: 12px; font-weight: 750; line-height: 1.2; color: var(--ct-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm-group-copy small { display: block; margin-top: 2px; font-size: 10px; color: var(--ct-muted); }
.mm-group-count { margin-left: auto; flex-shrink: 0; font-size: 10px; font-weight: 550; color: var(--ct-muted); white-space: nowrap; }
.mm-item { width: 100%; display: flex; align-items: center; gap: 6px; padding: 7px 8px; border: 0; border-radius: 9px; background: transparent; color: var(--ct-ink-2); font-size: 12px; font-weight: 550; text-align: left; cursor: pointer; transition: background 0.12s ease, color 0.12s ease; }
.mm-item:hover:not(:disabled) { background: var(--ct-hover); color: var(--ct-ink); }
.mm-item.selected { background: var(--ct-active); color: var(--ct-accent-ink); font-weight: 700; }
.mm-item:disabled { opacity: 0.55; cursor: not-allowed; }
.mm-item-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mm-tag { flex-shrink: 0; font-size: 9px; font-weight: 700; line-height: 1; padding: 3px 5px; border-radius: 5px; background: var(--ct-badge-bg); color: var(--ct-accent-ink); letter-spacing: 0.02em; }
.mm-tag.vision { background: rgba(6, 182, 212, 0.14); color: #67e8f9; }
.chat-layer.theme-light .mm-tag.vision { color: #0e7490; }
.mm-check { flex-shrink: 0; color: var(--ct-accent-ink); }
.mm-check.ghost { width: 13px; height: 13px; }
.mm-empty { padding: 20px 10px; text-align: center; font-size: 11.5px; line-height: 1.6; color: var(--ct-muted); }
.mm-manage { flex-shrink: 0; display: flex; align-items: center; gap: 6px; width: 100%; margin-top: 6px; padding: 9px 8px 5px; border: 0; border-top: 1px solid var(--ct-line); background: transparent; color: var(--ct-accent-ink); font-size: 11.5px; font-weight: 650; cursor: pointer; }
.mm-manage span { flex: 1; text-align: left; }
.mm-manage:hover { color: var(--pc-primary); }

/* ---------- 消息区 ---------- */
.chat-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 16px 6px; display: flex; flex-direction: column; gap: 14px; scrollbar-width: thin; scrollbar-color: rgba(128, 138, 160, 0.3) transparent; }
.chat-state { margin: auto; display: flex; flex-direction: column; align-items: center; text-align: center; padding: 12px 8px 20px; width: 100%; }
.chat-state h3 { margin: 0; font-size: 16px; font-weight: 800; letter-spacing: -0.02em; color: var(--ct-ink); }
.chat-state p { margin: 6px 0 16px; max-width: 292px; font-size: 12px; line-height: 1.7; color: var(--ct-muted); }
.state-orb { width: 54px; height: 54px; margin-bottom: 14px; border-radius: 18px; display: grid; place-items: center; color: #fff; background: linear-gradient(140deg, var(--pc-primary) 0%, color-mix(in srgb, var(--pc-primary) 76%, #ffffff) 52%, var(--pc-accent) 140%); box-shadow: 0 16px 32px -12px rgba(var(--pc-primary-rgb), 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.34); }
.muted-icon { color: var(--ct-muted); margin-bottom: 2px; }
.state-cta { height: 34px; padding: 0 14px; display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: 10px; background: var(--pc-primary); color: #fff; font-size: 12.5px; font-weight: 650; cursor: pointer; box-shadow: 0 8px 18px -8px rgba(var(--pc-primary-rgb), 0.65); transition: filter 0.15s, transform 0.15s; }
.state-cta:hover { filter: brightness(1.07); transform: translateY(-1px); }
.sugg-list { display: flex; flex-direction: column; gap: 7px; width: 100%; max-width: 322px; }
.sugg { display: flex; align-items: center; gap: 8px; width: 100%; padding: 9px 10px; border: 1px solid var(--ct-line); border-radius: 12px; background: var(--ct-card); color: var(--ct-ink-2); font-size: 12px; font-weight: 550; text-align: left; cursor: pointer; transition: border-color 0.15s, color 0.15s, transform 0.15s, box-shadow 0.15s; }
.sugg:hover:not(:disabled) { border-color: rgba(var(--pc-primary-rgb), 0.38); color: var(--ct-accent-ink); transform: translateY(-1px); box-shadow: 0 10px 20px -16px rgba(var(--pc-primary-rgb), 0.5); }
.sugg:disabled { opacity: 0.48; cursor: not-allowed; }
.sugg-ico { width: 24px; height: 24px; flex-shrink: 0; border-radius: 8px; display: grid; place-items: center; background: var(--ct-badge-bg); color: var(--ct-accent-ink); }
.sugg-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sugg-arrow { flex-shrink: 0; color: var(--ct-faint); }
.empty-hint { margin: 10px 0 0 !important; font-size: 11px !important; color: var(--ct-muted); }

.msg { display: flex; align-items: flex-start; }
.msg.user { justify-content: flex-end; }
.user-bubble { max-width: 86%; width: fit-content; margin-left: auto; padding: 9px 13px; border-radius: 15px 15px 5px 15px; background: var(--ct-user-bg); border: 1px solid var(--ct-user-border); color: var(--ct-user-ink); font-size: 12.8px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.user-bubble.has-images { padding: 6px; }
.user-bubble.images-only { padding: 5px; }
.user-bubble.has-images .user-text { margin-top: 6px; padding: 0 5px 2px; }
.user-bubble.images-only .user-text { margin-top: 0; padding: 0; }
.user-images { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; width: 228px; max-width: 100%; }
.user-images.single { grid-template-columns: 1fr; width: auto; }
.user-image-btn { display: grid; place-items: center; min-width: 0; padding: 0; border: 0; border-radius: 10px; overflow: hidden; background: var(--ct-hover); cursor: zoom-in; }
.user-images:not(.single) .user-image-btn { height: 92px; }
.user-images.single .user-image-btn { min-width: 72px; min-height: 72px; max-width: 232px; }
.user-image-btn img { display: block; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
.user-images.single .user-image-btn img { width: auto; height: auto; max-width: 232px; max-height: 220px; }
.user-image-btn:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 2px; }
.msg-avatar { width: 27px; height: 27px; flex-shrink: 0; margin-top: 1px; border-radius: 9px; display: grid; place-items: center; color: #fff; background: linear-gradient(135deg, var(--pc-primary), var(--pc-accent)); box-shadow: 0 6px 14px -8px rgba(var(--pc-primary-rgb), 0.65); }
.msg-main { flex: 1; min-width: 0; margin-left: 9px; }
.assistant-card { width: 100%; padding: 10px 12px 7px; border-radius: 5px 15px 15px 15px; background: var(--ct-card); border: 1px solid var(--ct-card-border); box-shadow: var(--ct-card-shadow); }
.typing { display: inline-flex; align-items: center; gap: 4px; height: 21px; padding: 0 2px; }
.typing i { width: 5px; height: 5px; border-radius: 50%; background: var(--pc-primary); opacity: 0.45; animation: ctTyping 1.15s infinite ease-in-out; }
.typing i:nth-child(2) { animation-delay: 0.15s; }
.typing i:nth-child(3) { animation-delay: 0.3s; }
@keyframes ctTyping { 0%, 60%, 100% { transform: translateY(0); opacity: 0.38; } 30% { transform: translateY(-4px); opacity: 1; } }
.stream-caret { display: inline-block; width: 6px; height: 13px; margin-left: 2px; vertical-align: -2px; border-radius: 1.5px; background: var(--pc-primary); animation: ctCaret 1s steps(2, start) infinite; }
@keyframes ctCaret { 0%, 55% { opacity: 1; } 56%, 100% { opacity: 0.15; } }
.msg-md { font-size: 12.8px; line-height: 1.72; color: var(--ct-ink-2); overflow-wrap: anywhere; word-break: break-word; }
.msg-md :deep(p) { margin: 0 0 9px; }
.msg-md :deep(p:last-child) { margin-bottom: 0; }
.msg-md :deep(h4) { margin: 2px 0 8px; font-size: 13px; font-weight: 750; color: var(--ct-ink); }
.msg-md :deep(ul), .msg-md :deep(ol) { margin: 0 0 9px; padding-left: 18px; }
.msg-md :deep(li) { margin: 3px 0; }
.msg-md :deep(li::marker) { color: var(--pc-primary); }
.msg-md :deep(blockquote) { margin: 0 0 9px; padding: 6px 10px; border-left: 2px solid var(--pc-primary); border-radius: 0 8px 8px 0; background: var(--ct-hover); }
.msg-md :deep(blockquote p) { margin: 0; }
.msg-md :deep(strong) { color: var(--ct-ink); font-weight: 700; }
.msg-md :deep(code) { padding: 1px 5px; border-radius: 5px; background: var(--ct-hover); font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 11.5px; }
.msg-md :deep(.md-code) { margin: 0 0 9px; padding: 10px 11px; overflow-x: auto; border-radius: 10px; background: var(--ct-hover); border: 1px solid var(--ct-line); }
.msg-md :deep(.md-code code) { padding: 0; background: transparent; font-size: 11.5px; line-height: 1.6; white-space: pre; }
.msg-note { margin-top: 4px; font-size: 10.5px; color: var(--ct-muted); }
.msg-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin: 7px 0 0 -6px; }
.msg-act { height: 26px; padding: 0 8px; border: 0; border-radius: 8px; display: inline-flex; align-items: center; gap: 4px; background: transparent; color: var(--ct-muted); font-size: 11px; font-weight: 550; cursor: pointer; white-space: nowrap; transition: background 0.14s, color 0.14s; }
.msg-act:hover { background: var(--ct-hover); color: var(--ct-ink); }
.msg-act.primary { background: var(--ct-badge-bg); color: var(--ct-accent-ink); font-weight: 650; }
.msg-act.primary:hover { background: var(--ct-active); }

/* ---------- 输入区 ---------- */
.composer-area { flex-shrink: 0; padding: 8px 14px 10px; }
.chat-error { display: flex; align-items: flex-start; gap: 7px; margin-bottom: 8px; padding: 8px 9px; border-radius: 10px; background: var(--ct-danger-bg); border: 1px solid var(--ct-danger-border); color: var(--ct-danger); font-size: 11.5px; line-height: 1.5; }
.chat-error > svg { flex-shrink: 0; margin-top: 2px; }
.chat-error span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.chat-error button { flex-shrink: 0; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 6px; display: grid; place-items: center; background: transparent; color: inherit; cursor: pointer; opacity: 0.7; }
.chat-error button:hover { opacity: 1; background: rgba(244, 63, 94, 0.12); }
.composer { padding: 9px 9px 7px 12px; border-radius: 16px; border: 1px solid var(--ct-input-border); background: var(--ct-input); box-shadow: 0 10px 26px -22px rgba(15, 23, 42, 0.42); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.composer:focus-within { border-color: rgba(var(--pc-primary-rgb), 0.55); box-shadow: 0 0 0 3px rgba(var(--pc-primary-rgb), 0.12), 0 10px 26px -22px rgba(15, 23, 42, 0.42); }
.composer.disabled { opacity: 0.72; }
.composer.disabled:focus-within { border-color: var(--ct-input-border); box-shadow: 0 10px 26px -22px rgba(15, 23, 42, 0.42); }
.attach-strip { display: flex; align-items: center; gap: 6px; padding: 0 2px 8px; flex-wrap: wrap; }
.attach-item { position: relative; width: 52px; height: 52px; flex-shrink: 0; border-radius: 10px; overflow: hidden; border: 1px solid var(--ct-line); background: var(--ct-hover); }
.attach-item img { display: block; width: 100%; height: 100%; object-fit: cover; cursor: zoom-in; }
.attach-remove { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 6px; display: grid; place-items: center; background: rgba(17, 24, 39, 0.72); color: #fff; cursor: pointer; transition: background 0.14s ease; }
.attach-remove:hover { background: rgba(225, 29, 72, 0.92); }
.attach-count { margin-left: auto; padding-right: 2px; font-size: 10px; color: var(--ct-faint); }
.composer textarea { display: block; width: 100%; min-height: 22px; max-height: 112px; margin: 0; padding: 1px 2px 0; border: 0; outline: 0; resize: none; background: transparent; color: var(--ct-ink); font: inherit; font-size: 12.8px; line-height: 1.62; }
.composer textarea::placeholder { color: var(--ct-faint); }
.composer textarea:disabled { cursor: not-allowed; }
.composer-tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 30px; margin-top: 5px; }
.tools-left { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; }
.tools-right { flex-shrink: 0; display: flex; align-items: center; gap: 6px; }
.composer-tool { flex-shrink: 0; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; display: grid; place-items: center; background: transparent; color: var(--ct-muted); cursor: pointer; transition: background 0.14s ease, color 0.14s ease; }
.composer-tool:hover:not(:disabled) { background: var(--ct-hover); color: var(--ct-accent-ink); }
.composer-tool:disabled { opacity: 0.38; cursor: not-allowed; }
.composer-tool:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 1px; }
.composer-hint { min-width: 0; font-size: 10px; color: var(--ct-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.send-btn { flex-shrink: 0; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 10px; display: grid; place-items: center; background: var(--pc-primary); color: #fff; cursor: pointer; box-shadow: 0 8px 16px -8px rgba(var(--pc-primary-rgb), 0.72); transition: transform 0.14s ease, filter 0.14s ease, background 0.14s ease, box-shadow 0.14s ease; }
.send-btn:not(:disabled):hover { transform: translateY(-1px); filter: brightness(1.06); }
.send-btn:not(:disabled):active { transform: scale(0.95); }
.send-btn:disabled { background: var(--ct-hover); color: var(--ct-faint); box-shadow: none; cursor: not-allowed; }
.send-btn.stop { background: var(--ct-ink); color: var(--ct-on-ink); box-shadow: 0 8px 16px -10px rgba(15, 23, 42, 0.55); }
.send-btn:focus-visible { outline: 2px solid var(--pc-primary); outline-offset: 2px; }
.composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 4px 0; font-size: 10px; color: var(--ct-faint); white-space: nowrap; overflow: hidden; }
.foot-state { display: inline-flex; align-items: center; gap: 5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.foot-state i { width: 5px; height: 5px; flex-shrink: 0; border-radius: 50%; background: #10b981; }
.foot-state.busy i { background: var(--pc-primary); animation: ctPulse 1.1s infinite ease-in-out; }
.foot-note { flex-shrink: 0; }
@keyframes ctPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
.spin { animation: ctSpin 0.9s linear infinite; }
@keyframes ctSpin { to { transform: rotate(360deg); } }

.drop-mask { position: absolute; top: 0; right: 0; bottom: 0; width: min(560px, 100vw); z-index: 88; display: grid; place-items: center; border-radius: 24px 0 0 24px; background: rgba(15, 23, 42, 0.58); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); pointer-events: none; }
.drop-box { display: flex; flex-direction: column; align-items: center; gap: 8px; width: calc(100% - 56px); padding: 30px 20px; border: 1.5px dashed rgba(255, 255, 255, 0.55); border-radius: 18px; background: rgba(255, 255, 255, 0.08); color: #fff; text-align: center; }
.drop-box strong { font-size: 14px; font-weight: 700; }
.drop-box span { font-size: 11.5px; line-height: 1.6; color: rgba(255, 255, 255, 0.72); }
.chat-lightbox { position: absolute; inset: 0; z-index: 96; display: grid; place-items: center; padding: 48px 28px; background: rgba(6, 8, 16, 0.78); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); pointer-events: auto; }
.chat-lightbox img { max-width: 86vw; max-height: 82vh; border-radius: 16px; object-fit: contain; background: rgba(255, 255, 255, 0.04); box-shadow: 0 30px 80px -24px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.12); }
.lightbox-close { position: absolute; top: 20px; right: 22px; width: 38px; height: 38px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center; background: rgba(255, 255, 255, 0.14); color: #fff; cursor: pointer; transition: background 0.15s ease; }
.lightbox-close:hover { background: rgba(255, 255, 255, 0.26); }

@media (max-width: 640px) {
  .chat-fab { right: 16px; bottom: 16px; width: 52px; height: 52px; }
  .drop-mask { width: 100vw; border-radius: 0; }
  .chat-drawer { width: 100vw; border-radius: 0; }
  .session-pane { width: 112px; padding: 10px 6px 8px; }
  .sp-head { padding-left: 4px; }
  .conv-open { font-size: 12px; padding-left: 7px; }
  .chat-head { padding: 11px 10px 10px 12px; }
  .brand-status { display: none; }
  .chat-scroll { padding: 14px 12px 6px; }
  .composer-area { padding: 8px 10px 9px; }
  .foot-note { display: none; }
  .model-btn { max-width: 164px; }
  .model-name { max-width: 76px; }
}
@media (prefers-reduced-motion: reduce) {
  .chat-drawer, .chat-fab, .sugg, .send-btn { transition: none !important; }
  .conv-busy i, .typing i, .stream-caret, .status-dot, .spin { animation: none !important; }
}
</style>

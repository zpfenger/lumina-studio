export const CHAT_ATTACHMENTS_MAX = 4;

export interface ChatConversationSummary {
  id: string;
  title: string;
  connectionId: string;
  connectionName: string;
  modelId: string;
  preview: string;
  messageCount: number;
  generating: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ChatMessageRole = 'user' | 'assistant';
export type ChatMessageStatus = 'done' | 'generating' | 'failed';

export interface ChatMessageImage {
  /** 服务端保存的 PNG 快照文件名；本地乐观消息使用 dataUrl 预览 */
  file?: string;
  name: string;
  width?: number;
  height?: number;
  dataUrl?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  dataUrl: string;
}

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
  images: ChatMessageImage[];
  status: ChatMessageStatus;
  error: string;
  createdAt: string;
}

export interface ChatConversationDetail extends ChatConversationSummary {
  messages: ChatMessage[];
}

export interface ChatModelGroup {
  connectionId: string;
  connectionName: string;
  protocol: string;
  models: { id: string; text: string; vision: string; source: string; verifiedAt: string | null; isDefault: boolean }[];
}

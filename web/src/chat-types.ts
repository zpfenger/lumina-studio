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

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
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

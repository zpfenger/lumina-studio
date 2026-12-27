export type LlmCapability = 'supported' | 'unsupported' | 'unknown';
export type LlmOperation = 'optimize' | 'translate' | 'generate' | 'reverse';
export interface LlmImageInput { assetId?: string; imageId?: number; kind?: string; file?: string; url?: string; name?: string; dataUrl?: string }
export interface LlmModel { id: string; text: LlmCapability; vision: LlmCapability; source: string; verifiedAt: string | null }
export interface LlmConnection {
  id: string; name: string; protocol: 'openai-compatible' | 'glm' | 'deepseek' | 'ollama'; baseUrl: string; apiPrefix: string; chatPath: string; modelsPath: string;
  hasKey: boolean; keyMasked: string; enabled: boolean; useProxy: boolean; allowNoKey: boolean; timeout: number; concurrency: number; location: 'local' | 'cloud' | 'unknown'; models: LlmModel[];
}
export type LlmBinding = { connectionId: string; modelId: string } | null;
export interface LlmDefaults { text: LlmBinding; vision: LlmBinding; translate?: LlmBinding; optimize?: LlmBinding; generate?: LlmBinding; concurrency: number }
export interface LlmJob {
  id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'; operation: LlmOperation; connectionId: string; modelId: string;
  input: Record<string, any>; result: string; error: string; retryOf: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
export interface PromptLocalization { language: string; content: string; stale: boolean; modelId: string; connectionId: string; updatedAt: string }

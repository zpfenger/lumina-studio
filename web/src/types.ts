import type { GenerationChannel } from './generation-channels';

export interface ThemeConfig {
  mode: 'light' | 'dark' | 'system';
  primaryColor: string;
  accentColor: string;
  surfaceOpacity: number;
  bgImage: string;
  bgPreset: string;
  bgBlur: number;
  bgOpacity: number;
  radius: number;
}

export interface ProxySetting {
  url: string;
  enabled: boolean;
}

export interface QueueSettings {
  maxConcurrency: number;
  paused: boolean;
  autoRetry: number;
}

export interface ProviderOptions {
  type?: 'openai-compatible' | 'comfyui';
  modelsPath?: string;
  probePath?: string;
  quotaPath?: string;
  tasksPath?: string;
  sizeStyle?: 'pixel' | 'ratio';
  sizeWhitelist?: string[];
  editMode?: 'multipart' | 'image-field' | 'none';
  sendModel?: boolean;
  sendN?: boolean;
  maxN?: number;
  account?: string;
  quotaText?: string;
  maxRefBytes?: number;
  extraBody?: Record<string, unknown>;
}

export interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  apiPath: string;
  keyMasked: string;
  hasKey: boolean;
  enabled: boolean;
  concurrency: number;
  useProxy: boolean;
  options: ProviderOptions;
  note: string;
  sort: number;
  createdAt: string;
  updatedAt: string;
}

export interface SizeOption {
  value: string;
  label: string;
  group?: string;
  w?: number;
  h?: number;
}

export interface ModelCaps {
  sizes: SizeOption[];
  customSize?: boolean;
  comfyResolution?: { defaultAspectRatio: string; defaultMegapixels: number };
  qualities?: string[];
  formats?: string[];
  backgrounds?: string[];
  maxCount?: number;
  edit?: boolean;
  maxRefs?: number;
  negativePrompt?: boolean;
  requireRefs?: boolean;
  seed?: boolean;
  loras?: boolean;
}

export interface ModelEndpoint {
  id: string;
  modelId: string;
  providerId: string;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
}

export interface Model {
  id: string;
  name: string;
  description: string;
  tag: string;
  group: string;
  enabled: boolean;
  sort: number;
  caps: ModelCaps;
  endpoints: ModelEndpoint[];
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  color: string;
  count?: number;
  created_at?: string;
}

export interface RefItem {
  kind: 'image' | 'ref' | 'url';
  assetId?: string;
  file?: string;
  url: string;
  name?: string;
  /** 参考图来源：gallery / image 为图片库作品，upload / url 等其他来源可直接删除 */
  sourceType?: string;
}

export interface ReferenceAsset {
  id: string; hash: string; file: string; url: string; name: string; sourceType: string; sourceFile: string; sourceUrl: string;
  favorite: boolean; tags: string[]; width: number; height: number; bytes: number; useCount: number;
  lastUsedAt: string | null; createdAt: string; deletedAt: string | null; missing: boolean;
}

export interface GenParams {
  size?: string;
  aspectRatio?: string;
  megapixels?: number;
  quality?: string;
  format?: string;
  background?: string;
  n?: number;
  seed?: number;
  loras?: { name: string; strength: number }[];
  unet?: string;
  clip?: string;
  /** ComfyUI：采样步数（留空使用工作流默认） */
  steps?: number;
  /** ComfyUI：提示词引导强度 CFG */
  cfg?: number;
  /** ComfyUI：采样器名称 */
  sampler?: string;
  /** ComfyUI：调度器名称 */
  scheduler?: string;
  /** ComfyUI：降噪强度（0–1） */
  denoise?: number;
  [k: string]: unknown;
}

export interface ImageItem {
  id: number;
  file: string;
  url: string;
  thumb: string;
  projectId: string | null;
  taskId: string | null;
  prompt: string;
  negativePrompt: string;
  revisedPrompt: string;
  model: string;
  modelId: string | null;
  provider: string;
  mode: string;
  size: string;
  width: number;
  height: number;
  ratio: string;
  bytes: number;
  favorite: boolean;
  tags: string[];
  elapsed: number;
  note: string;
  createdAt: string;
  deletedAt: string | null;
  params?: Record<string, unknown>;
  response?: unknown;
  refs?: RefItem[];
}

export interface FacetItem { v: string; n: number }

export interface ImageFacets {
  models: FacetItem[];
  providers: FacetItem[];
  ratios: FacetItem[];
  tags: FacetItem[];
  total: number;
  favorites: number;
  trash: number;
  totalBytes: number;
}

export type TaskStatus = 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'canceled';

export interface TaskItem {
  id: string;
  status: TaskStatus;
  modelId: string | null;
  modelName: string;
  providerId: string | null;
  forcedProvider: string | null;
  prompt: string;
  negativePrompt: string;
  params: GenParams;
  refs: RefItem[];
  projectId: string | null;
  source: string;
  meta: Record<string, unknown>;
  error: string;
  warning?: string;
  attempts: number;
  imageIds: number[];
  images: ImageItem[];
  response: unknown;
  pullUrls?: string[];
  estimateMs: number;
  elapsed: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface TaskStats {
  counts: Record<string, number>;
  running: number;
  perProvider: Record<string, number>;
  settings: QueueSettings;
}

export interface PromptTemplate {
  id: string;
  title: string;
  category: string;
  content: string;
  negative: string;
  params: Record<string, unknown>;
  favorite: boolean;
  use_count: number;
  created_at: string;
  updated_at: string;
  images: string[];
  sourceId: string | null;
  sourceName: string | null;
  sourceUrl: string;
  externalId: string;
  author: string;
  importedAt: string | null;
  localEdited: boolean;
}

export interface PromptSource {
  id: string;
  name: string;
  url: string;
  adapter: string;
  typeLabel: string;
  typeGroup: string;
  builtin: boolean;
  sort: number;
  maxItems: number;
  createdAt: string;
  updatedAt: string;
  status: 'idle' | 'syncing' | 'success' | 'partial' | 'failed';
  totalCount: number;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastCount: number;
  lastSuccessCount: number;
  addedCount: number;
  updatedCount: number;
  failedCount: number;
  error: string;
  note?: string;
  phase?: '' | 'fetching' | 'saving';
  progressDone?: number;
  progressTotal?: number;
}

export interface PromptVersion {
  id: string;
  prompt_id: string;
  content: string;
  negative: string;
  note: string;
  created_at: string;
}

export interface ParamPreset {
  id: string;
  name: string;
  model_id: string | null;
  params: Record<string, unknown>;
  created_at: string;
}

export interface CanvasNode {
  id: string;
  type: 'image' | 'note' | 'prompt';
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  locked?: boolean;
  groupId?: string | null;
  // image
  imageId?: number;
  referenceAssetId?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  file?: string;
  url?: string;
  thumb?: string;
  refKind?: 'image' | 'ref' | 'url';
  title?: string;
  prompt?: string;
  model?: string;
  // note
  text?: string;
  color?: string;
  // prompt card
  modelId?: string;
  size?: string;
  negativePrompt?: string;
  refNodeIds?: string[];
  taskId?: string;
  channels?: GenerationChannel[];
  generationBatchIds?: string[];
  generationBatchLayouts?: CanvasBatchLayout[];
  pendingGenerationSubmissions?: CanvasPendingSubmission[];
  generationDismissedImageIds?: number[];
  generationBatchId?: string;
  generationChannelId?: string;
  generationTaskId?: string;
  generationImageIndex?: number;
  params?: GenParams;
  batchCount?: number;
}

export interface CanvasBatchLayout {
  batchId: string;
  x: number;
  y: number;
  height: number;
  channels: { channelId: string; position: number }[];
}

export interface CanvasPendingSubmission {
  submissionKey: string;
  fingerprint: string;
  layout: Omit<CanvasBatchLayout, 'batchId'>;
  body?: Record<string, unknown>;
  createdAt: string;
}

export interface CanvasGroup {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

export type CanvasEdgeStyle = 'bezier' | 'step' | 'straight';

export interface CanvasEdgeMeta {
  bend?: { x: number; y: number };
  style?: CanvasEdgeStyle;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
}

export interface CanvasData {
  viewport: { x: number; y: number; zoom: number };
  nodes: CanvasNode[];
  groups: CanvasGroup[];
  edges?: CanvasEdge[];
  edgeMeta?: Record<string, CanvasEdgeMeta>;
}

export interface CanvasRecord {
  id: string;
  name: string;
  data?: CanvasData;
  created_at: string;
  updated_at: string;
}

export interface HandoffDraft {
  prompt?: string;
  negativePrompt?: string;
  modelId?: string | null;
  modelName?: string;
  providerId?: string | null;
  params?: GenParams;
  refs?: RefItem[];
  projectId?: string | null;
}

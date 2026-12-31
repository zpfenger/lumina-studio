<template>
  <section class="transfer-panel" aria-labelledby="transfer-title">
    <div class="transfer-head">
      <div>
        <div id="transfer-title" class="transfer-title"><Archive :size="18" /><span>数据导入 / 导出</span></div>
        <p class="transfer-help muted-3">按类型导出或导入 ZIP 数据包，导入前先校验并确认重复处理方式。</p>
      </div>
    </div>

    <div class="transfer-grid">
      <article v-for="item in types" :key="item.id" class="transfer-card">
        <div class="type-title"><component :is="item.icon" :size="18" /><span>{{ item.label }}</span></div>
        <p class="type-description muted-3">{{ item.description }}</p>
        <div v-if="item.id === 'config'" class="secret-option">
          <n-checkbox v-model:checked="includeSecrets" :disabled="locked">包含 API 密钥</n-checkbox>
          <span v-if="includeSecrets" class="secret-hint">数据包包含密钥，请妥善保管。</span>
        </div>
        <div v-if="item.id === 'images'" class="secret-option">
          <span class="range-label">按创建时间范围导出</span>
          <n-date-picker v-model:value="imageDateRange" type="daterange" size="small" clearable :disabled="locked" style="width: 100%" />
          <span class="secret-hint">{{ rangeHint }}</span>
        </div>
        <div class="type-actions">
          <n-button secondary :disabled="locked" :loading="isWorking(item.id, 'export')" @click="exportData(item.id)">
            <template #icon><Download :size="15" /></template>导出
          </n-button>
          <n-button type="primary" secondary :disabled="locked" :loading="isWorking(item.id, 'preview')" @click="chooseFile(item.id)">
            <template #icon><Upload :size="15" /></template>导入
          </n-button>
        </div>
      </article>
    </div>
    <input ref="fileInput" type="file" accept=".zip,application/zip,application/x-zip-compressed" hidden @change="onFileChange" />

    <p v-if="operation" class="operation-status muted" role="status">
      {{ labelFor(operation.type) }}：{{ operation.action === 'export' ? '正在打包下载…' : operation.action === 'preview' ? '正在校验数据包…' : '正在导入，请稍候…' }}
    </p>
    <n-alert v-if="errorMessage" type="error" :show-icon="true" class="transfer-result" role="alert">{{ errorMessage }}</n-alert>
    <n-alert v-if="lastResult" type="success" :show-icon="true" class="transfer-result" role="status">
      {{ labelFor(lastResult.type) }}导入完成：新增 {{ lastResult.inserted }} 条，覆盖 {{ lastResult.updated }} 条，跳过 {{ lastResult.skipped }} 条。
    </n-alert>

    <n-modal
      :show="exportPlan !== null"
      preset="card"
      :title="`${exportPlan ? labelFor(exportPlan.type) : ''}导出`"
      style="width: min(620px, 94vw)"
      :mask-closable="operation === null"
      :close-on-esc="operation === null"
      :closable="operation === null"
      @update:show="(show: boolean) => { if (!show) clearExportPlan(); }"
    >
      <template v-if="exportPlan">
        <p v-if="exportPlan.rangeLabel" class="transfer-help muted-3">导出范围：{{ exportPlan.rangeLabel }} 创建的图片。</p>
        <p v-if="exportPlan.totalParts > 1" class="transfer-help muted-3">内容已拆分为 {{ exportPlan.totalParts }} 个独立数据包，请逐包下载并逐包导入。关联数据重复时可选择跳过。</p>
        <p v-else class="transfer-help muted-3">请检查导出内容后下载数据包。</p>
        <n-alert v-if="exportPlan.warnings?.length" type="warning" :show-icon="true" class="export-warning" role="status">
          以下文件未能包含，请检查后下载。
          <ul class="export-warnings"><li v-for="(warning, index) in exportPlan.warnings" :key="index">{{ warning }}</li></ul>
        </n-alert>
        <div class="export-parts">
          <div v-for="part in exportPlan.parts" :key="part.part" class="export-part">
            <div class="export-part-info">
              <strong>第 {{ part.part }} 包</strong>
              <span class="muted-3">{{ part.records }} 条记录 · {{ fmtBytes(part.bytes) }}</span>
            </div>
            <div class="export-part-actions">
              <n-tag v-if="downloadedParts.has(part.part)" size="small" type="success" :bordered="false">已下载</n-tag>
              <n-button size="small" secondary :loading="downloadingPart === part.part" :disabled="operation !== null" @click="exportPart(part.part)">
                <template #icon><Download :size="14" /></template>下载第 {{ part.part }} 包
              </n-button>
            </div>
          </div>
        </div>
        <n-alert v-if="exportError" type="error" :show-icon="true" class="transfer-result" role="alert">{{ exportError }}</n-alert>
        <div class="modal-actions"><n-button :disabled="operation !== null" @click="clearExportPlan">关闭</n-button></div>
      </template>
    </n-modal>

    <n-modal
      :show="preview !== null"
      preset="card"
      title="确认导入数据"
      style="width: min(620px, 94vw)"
      :mask-closable="!importing"
      :close-on-esc="!importing"
      :closable="!importing"
      @update:show="onModalVisibility"
    >
      <template v-if="preview && pending">
        <div class="import-file">
          <span class="import-filename">{{ pending.file.name }}</span>
          <span class="muted-3">{{ labelFor(pending.type) }} · {{ fmtBytes(pending.file.size) }}</span>
        </div>
        <div class="preview-counts">
          <div><strong>{{ preview.total }}</strong><span class="muted-3">总计</span></div>
          <div><strong>{{ preview.newItems }}</strong><span class="muted-3">新增</span></div>
          <div><strong>{{ preview.duplicates }}</strong><span class="muted-3">重复</span></div>
        </div>
        <div v-if="preview.details?.length" class="preview-details">
          <table>
            <thead><tr><th>数据类型</th><th>总计</th><th>新增</th><th>重复</th></tr></thead>
            <tbody><tr v-for="(detail, index) in preview.details" :key="index"><td>{{ detail.label }}</td><td>{{ detail.total }}</td><td>{{ detail.newItems }}</td><td>{{ detail.duplicates }}</td></tr></tbody>
          </table>
        </div>
        <div class="strategy-block">
          <div class="strategy-title">重复数据处理方式</div>
          <n-radio-group v-model:value="strategy" :disabled="importing" name="import-conflict-strategy">
            <div class="strategy-options">
              <n-radio value="skip">跳过重复，保留本地数据</n-radio>
              <n-radio value="overwrite">覆盖重复，使用导入内容</n-radio>
            </div>
          </n-radio-group>
          <p class="muted-3 strategy-description">{{ strategy === 'skip' ? '只添加新数据，已有数据保持原样。' : '匹配到的已有数据将被导入内容更新。' }}未包含在数据包中的记录会保留。</p>
        </div>
        <n-alert v-if="importError" type="error" :show-icon="true" role="alert">{{ importError }}</n-alert>
        <div class="modal-actions">
          <n-button :disabled="importing" @click="clearPreview">取消</n-button>
          <n-button type="primary" :loading="importing" :disabled="importing || preview.total === 0" @click="confirmImport">确认导入</n-button>
        </div>
      </template>
    </n-modal>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useMessage } from 'naive-ui';
import { Archive, Download, Upload, Settings, Images, BookMarked, PanelsTopLeft } from 'lucide-vue-next';
import { api, fmtBytes } from '@/api';
import { useStudioStore } from '@/stores/studio';

type TransferType = 'config' | 'images' | 'prompts' | 'canvases';
type Strategy = 'skip' | 'overwrite';
type Action = 'export' | 'preview' | 'import';
interface PreviewDetail { label: string; total: number; newItems: number; duplicates: number }
interface Preview { type: TransferType; total: number; newItems: number; duplicates: number; details?: PreviewDetail[] }
interface ImportResult { type: TransferType; total: number; inserted: number; updated: number; skipped: number }
interface ExportPart { part: number; records: number; bytes: number }
interface ExportPlan { type: TransferType; totalParts: number; parts: ExportPart[]; warnings?: string[] }

const emit = defineEmits<{ imported: [type: TransferType]; status: [summary: string] }>();
const msg = useMessage();
const studio = useStudioStore();
const types = [
  { id: 'config' as const, label: '配置信息', icon: Settings, description: '主题、代理、队列、供应商、模型路由、参数预设、提示词来源及背景图。' },
  { id: 'images' as const, label: '图片', icon: Images, description: '图库原图与提示词、生成参数等元数据，包含标签、项目及参考图。' },
  { id: 'prompts' as const, label: '提示词', icon: BookMarked, description: '个人及已拉取的提示词，包含参数、收藏、版本历史和示例图片。' },
  { id: 'canvases' as const, label: '画布', icon: PanelsTopLeft, description: '保存的画布布局、节点、分组、连线及引用图片。' },
];
const fileInput = ref<HTMLInputElement | null>(null);
const selectedType = ref<TransferType | null>(null);
const operation = ref<{ type: TransferType; action: Action } | null>(null);
const pending = ref<{ type: TransferType; file: File } | null>(null);
const preview = ref<Preview | null>(null);
const strategy = ref<Strategy>('skip');
const includeSecrets = ref(false);
const imageDateRange = ref<[number, number] | null>(null);
const errorMessage = ref('');
const importError = ref('');
const lastResult = ref<ImportResult | null>(null);
type ExportRange = { from?: string; to?: string };
const exportPlan = ref<(ExportPlan & { includeSecrets: boolean; range: ExportRange; rangeLabel: string }) | null>(null);
const downloadedParts = ref<Set<number>>(new Set());
const downloadingPart = ref<number | null>(null);
const exportError = ref('');
const importing = computed(() => operation.value?.action === 'import');
const locked = computed(() => operation.value !== null || pending.value !== null || exportPlan.value !== null);
let controller: AbortController | null = null;
let unmounted = false;

const labelFor = (type: TransferType) => types.find((item) => item.id === type)?.label || type;
const formatDay = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const rangeLabel = computed(() => imageDateRange.value ? `${formatDay(imageDateRange.value[0])} 至 ${formatDay(imageDateRange.value[1])}` : '');
const rangeHint = computed(() => rangeLabel.value ? `仅导出该时间段内创建的图片。` : '留空导出全部图片。');
function currentRange(type: TransferType): ExportRange {
  if (type !== 'images' || !imageDateRange.value) return {};
  return { from: new Date(imageDateRange.value[0]).toISOString(), to: new Date(imageDateRange.value[1] + 86400000 - 1).toISOString() };
}
const operationSummary = computed(() => operation.value ? `${labelFor(operation.value.type)}：${operation.value.action === 'export' ? '正在导出' : operation.value.action === 'preview' ? '正在校验数据包' : '正在导入'}` : exportPlan.value ? `${labelFor(exportPlan.value.type)}：${exportPlan.value.totalParts} 个分包待下载` : pending.value ? `${labelFor(pending.value.type)}：等待确认导入` : errorMessage.value || importError.value || exportError.value ? '数据操作失败，可返回数据管理查看' : lastResult.value ? `${labelFor(lastResult.value.type)}导入完成` : '');
watch(operationSummary, summary => emit('status', summary), { immediate: true });
const isWorking = (type: TransferType, action: Action) => operation.value?.type === type && operation.value.action === action;
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试';

function clearPreview() {
  if (importing.value) return;
  preview.value = null;
  pending.value = null;
  importError.value = '';
  strategy.value = 'skip';
}
function onModalVisibility(show: boolean) {
  if (!show) clearPreview();
}
function chooseFile(type: TransferType) {
  if (locked.value || !fileInput.value) return;
  selectedType.value = type;
  fileInput.value.value = '';
  fileInput.value.click();
}

async function exportData(type: TransferType) {
  if (locked.value) return;
  errorMessage.value = '';
  operation.value = { type, action: 'export' };
  controller = new AbortController();
  try {
    const secrets = type === 'config' && includeSecrets.value;
    const range = currentRange(type);
    const params = new URLSearchParams();
    if (secrets) params.set('includeSecrets', '1');
    if (range.from) params.set('from', range.from);
    if (range.to) params.set('to', range.to);
    const query = params.toString();
    const plan = await api<ExportPlan>(`/api/data-transfer/${type}/export-plan${query ? `?${query}` : ''}`, { signal: controller.signal });
    if (unmounted) return;
    if (plan.type !== type || !Number.isInteger(plan.totalParts) || plan.totalParts < 1 || !Array.isArray(plan.parts) || plan.parts.length !== plan.totalParts) throw new Error('导出分包信息无效');
    if (plan.totalParts === 1 && !plan.warnings?.length) await downloadPart(type, 1, secrets, controller.signal, range);
    else {
      exportPlan.value = { ...plan, includeSecrets: secrets, range, rangeLabel: type === 'images' ? rangeLabel.value : '' };
      downloadedParts.value = new Set();
      exportError.value = '';
    }
  } catch (error) {
    if (!unmounted) errorMessage.value = `${labelFor(type)}：${errorText(error)}`;
  } finally {
    operation.value = null;
    controller = null;
  }
}

function clearExportPlan() {
  if (operation.value) return;
  exportPlan.value = null;
  downloadedParts.value = new Set();
  exportError.value = '';
}

async function downloadPart(type: TransferType, part: number, secrets: boolean, signal: AbortSignal, range: ExportRange = {}) {
  const query = new URLSearchParams({ part: String(part) });
  if (secrets) query.set('includeSecrets', '1');
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  const response = await fetch(`/api/data-transfer/${type}/export?${query}`, { signal });
  if (!response.ok) {
    const body = await response.text();
    let message = `导出失败（HTTP ${response.status}）`;
    try { const data = JSON.parse(body); message = data?.error?.message || data?.message || message; } catch { /* use status */ }
    throw new Error(message);
  }
  const blob = await response.blob();
  if (unmounted) return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  anchor.href = url;
  anchor.download = `lumina-${type}-${stamp}-part-${part}.zip`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  msg.success(`${labelFor(type)}第 ${part} 包已开始下载`);
}

async function exportPart(part: number) {
  if (!exportPlan.value || operation.value) return;
  const { type, includeSecrets: secrets, range } = exportPlan.value;
  operation.value = { type, action: 'export' };
  downloadingPart.value = part;
  exportError.value = '';
  controller = new AbortController();
  try {
    await downloadPart(type, part, secrets, controller.signal, range);
    if (!unmounted) downloadedParts.value = new Set([...downloadedParts.value, part]);
  } catch (error) {
    if (!unmounted) exportError.value = errorText(error);
  } finally {
    operation.value = null;
    downloadingPart.value = null;
    controller = null;
  }
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const type = selectedType.value;
  input.value = '';
  selectedType.value = null;
  if (!file || !type || locked.value) return;
  errorMessage.value = '';
  lastResult.value = null;
  if (!/\.zip$/i.test(file.name) || !file.size) {
    errorMessage.value = '请选择有效的 ZIP 数据包。';
    return;
  }
  if (file.size > 200 * 1024 * 1024) {
    errorMessage.value = '数据包超过 200 MB，无法导入。';
    return;
  }
  operation.value = { type, action: 'preview' };
  controller = new AbortController();
  try {
    const result = await api<Preview>(`/api/data-transfer/${type}/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal: controller.signal,
    });
    if (unmounted) return;
    if (result.type !== type || !Number.isInteger(result.total) || result.total < 0) throw new Error('数据包校验结果无效');
    pending.value = { type, file };
    strategy.value = 'skip';
    importError.value = '';
    preview.value = result;
  } catch (error) {
    if (!unmounted) errorMessage.value = `${labelFor(type)}：${errorText(error)}`;
  } finally {
    operation.value = null;
    controller = null;
  }
}

async function confirmImport() {
  if (!pending.value || !preview.value || operation.value) return;
  const { type, file } = pending.value;
  operation.value = { type, action: 'import' };
  importError.value = '';
  controller = new AbortController();
  try {
    const result = await api<ImportResult>(`/api/data-transfer/${type}/import?strategy=${strategy.value}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal: controller.signal,
    });
    if (unmounted) return;
    lastResult.value = result;
    studio.notifyDataImported(type);
    preview.value = null;
    pending.value = null;
    msg.success(`${labelFor(type)}导入完成`);
    try {
      await studio.bootstrap();
      if (!unmounted) emit('imported', type);
    } catch {
      if (!unmounted) msg.warning('数据已导入，界面刷新失败，请刷新页面查看。');
    }
  } catch (error) {
    if (!unmounted) importError.value = errorText(error);
  } finally {
    operation.value = null;
    controller = null;
  }
}

onUnmounted(() => { unmounted = true; controller?.abort(); });
</script>

<style scoped>
.transfer-panel { margin-bottom: 4px; }
.transfer-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.transfer-title, .type-title { display: flex; align-items: center; gap: 8px; font-weight: 700; }
.transfer-title { font-size: 16px; }
.transfer-help { margin: 8px 0 20px; font-size: 13px; line-height: 1.6; }
.transfer-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.transfer-card { min-width: 0; padding: 18px 20px; border: 1px solid var(--pc-border); border-radius: 12px; background: var(--pc-surface-2); display: flex; flex-direction: column; gap: 12px; }
.type-title { font-size: 15px; }
.type-description { font-size: 13px; line-height: 1.7; margin: 0; }
.type-actions { display: flex; gap: 10px; margin-top: auto; padding-top: 6px; }
.secret-option { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.range-label { font-size: 13px; color: var(--pc-text-2); }
.secret-hint { color: var(--pc-text-2); font-size: 12px; line-height: 1.5; }
.operation-status { font-size: 12px; margin: 12px 0 0; }
.transfer-result { margin-top: 12px; }
.import-file { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.import-filename { overflow-wrap: anywhere; font-size: 14px; font-weight: 600; }
.preview-counts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 18px 0; }
.preview-counts > div { display: flex; flex-direction: column; gap: 5px; text-align: center; padding: 12px 8px; border: 1px solid var(--pc-border); border-radius: 8px; }
.preview-counts strong { font-size: 22px; }
.preview-counts span { font-size: 12px; }
.preview-details { overflow: auto; max-height: 220px; margin-bottom: 18px; }
.preview-details table { width: 100%; border-collapse: collapse; font-size: 12px; }
.preview-details th, .preview-details td { padding: 8px; text-align: right; border-bottom: 1px solid var(--pc-border); }
.preview-details th:first-child, .preview-details td:first-child { text-align: left; }
.strategy-title { font-size: 13px; font-weight: 600; margin-bottom: 10px; }
.strategy-options { display: flex; flex-direction: column; gap: 10px; }
.strategy-description { font-size: 12px; line-height: 1.6; margin: 12px 0 0; }
.strategy-block { margin-bottom: 18px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
.export-parts { display: flex; flex-direction: column; gap: 10px; max-height: 50vh; overflow-y: auto; }
.export-part { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px; border: 1px solid var(--pc-border); border-radius: 8px; }
.export-part-info { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.export-part-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.export-warning { margin-bottom: 14px; }
.export-warnings { max-height: 180px; overflow-y: auto; padding-left: 18px; margin: 8px 0 0; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
@media (max-width: 760px) { .transfer-grid { grid-template-columns: minmax(0, 1fr); } }
</style>

<template>
  <div class="page-wrap glass-panel settings-page">
    <div class="page-title-row"><div class="page-title"><Settings :size="22" /><span>设置</span></div></div>
    <div class="settings-layout">
      <nav class="settings-nav" role="tablist" aria-label="设置分类">
        <button v-for="(category, index) in categories" :id="`settings-tab-${category.id}`" :key="category.id" type="button" role="tab" :aria-selected="selectedCategory === category.id" :aria-controls="`settings-panel-${category.id}`" :tabindex="selectedCategory === category.id ? 0 : -1" :class="{ active: selectedCategory === category.id }" @click="selectedCategory = category.id" @keydown="keyboardCategory($event, index)"><component :is="category.icon" :size="18" /><span>{{ category.label }}</span></button>
      </nav>
      <div class="settings-content">
        <section v-show="selectedCategory === 'appearance'" id="settings-panel-appearance" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-appearance">
          <div class="settings-section-head"><div><h2>外观与主题</h2><p class="muted-3">调整主题、配色和背景，效果即时预览。</p></div><span class="settings-save-status" :class="{ failed: studio.themeSaveState.status === 'error' }" role="status">{{ themeStatusText }}</span></div>
          <n-alert v-if="studio.themeSaveState.status === 'error'" type="error" class="settings-alert">{{ studio.themeSaveState.error }} <n-button size="small" @click="studio.retryThemeSave">重试保存</n-button></n-alert>
          <div class="appearance-grid">
            <div class="appearance-fields">
              <div class="setting-field"><span class="field-title">主题模式</span><div class="mode-grid"><button v-for="mode in modes" :key="mode.id" type="button" :class="{ active: studio.theme.mode === mode.id }" :aria-pressed="studio.theme.mode === mode.id" @click="studio.updateTheme({ mode: mode.id })"><component :is="mode.icon" :size="16" />{{ mode.label }}</button></div></div>
              <div class="setting-field"><div class="field-heading"><span class="field-title">主色调</span><n-color-picker :value="studio.theme.primaryColor" :show-alpha="false" size="small" class="color-picker" @update:value="(value: string) => studio.updateTheme({ primaryColor: value })" /></div><div class="swatch-row"><button v-for="swatch in COLOR_SWATCHES" :key="swatch.color" type="button" class="swatch" :class="{ active: studio.theme.primaryColor.toLowerCase() === swatch.color.toLowerCase() }" :style="{ background: swatch.color }" :title="swatch.name" :aria-label="swatch.name" :aria-pressed="studio.theme.primaryColor.toLowerCase() === swatch.color.toLowerCase()" @click="studio.updateTheme({ primaryColor: swatch.color })" /></div></div>
              <div class="setting-field"><span class="field-title">背景类型</span><n-select :value="backgroundType" :options="backgroundOptions" aria-label="背景类型" @update:value="selectBackgroundType" />
                <div v-if="backgroundType === 'ambient'" class="preset-grid"><button v-for="preset in BG_PRESETS" :key="preset.id" type="button" class="preset-item" :class="{ active: !studio.theme.bgImage && studio.theme.bgPreset === preset.id }" @click="selectPreset(preset.id)"><span class="preset-thumb" :style="{ backgroundImage: preset.css, backgroundSize: preset.id === 'mesh' ? '12px 12px' : 'cover' }" /><span>{{ preset.name }}</span></button></div>
                <div v-if="backgroundType === 'image'" class="background-controls">
                  <div class="inline-actions"><n-button size="small" secondary :loading="uploading" @click="fileRef?.click()"><template #icon><Upload :size="14" /></template>上传本地图片</n-button><n-button size="small" secondary @click="showPicker = true"><template #icon><Images :size="14" /></template>从图库选择</n-button><n-button v-if="studio.theme.bgImage" size="small" text type="error" @click="clearBg">清除当前背景</n-button><input ref="fileRef" type="file" accept="image/*" hidden @change="onUploadBg" /></div>
                  <div class="url-input-row"><n-input v-model:value="bgUrlInput" placeholder="图片地址 URL 或 /files/out/..." clearable aria-label="背景图片地址" /><n-button size="small" secondary @click="applyUrlBg">应用地址</n-button></div>
                  <div v-if="savedBgs.length" class="saved-backgrounds"><span class="field-title">已保存背景</span><div class="saved-bgs"><article v-for="background in savedBgs" :key="background.file" class="saved-bg" :class="{ active: studio.theme.bgImage === background.url }"><button class="saved-bg-image" type="button" :style="{ backgroundImage: `url(${JSON.stringify(background.url)})` }" :aria-label="`应用背景 ${background.file}`" @click="studio.updateTheme({ bgImage: background.url }); bgUrlInput = background.url" /><button class="saved-bg-del" type="button" :aria-label="`删除背景 ${background.file}`" @click="removeBg(background.file)">×</button></article></div></div>
                </div>
              </div>
            </div>
            <aside class="appearance-preview" aria-label="外观实时预览"><div class="preview-label muted-3">工作台预览<span>{{ studio.isDark ? '暗色' : '亮色' }}</span></div><div class="preview-stage"><div class="preview-media" :style="previewMediaStyle" /><div class="preview-nav"><i /><i /><i /></div><div class="preview-card" :style="previewSurfaceStyle"><b>Lumina</b><span class="preview-line" /><span class="preview-line short" /><div class="preview-art" /><span class="preview-action">生成图像</span></div></div><p class="muted-3 preview-help">当前主题、背景和卡片效果会同步到工作台。</p></aside>
          </div>
          <details class="advanced-appearance"><summary>高级外观</summary><div class="advanced-grid"><div class="setting-field"><div class="field-heading"><span>卡片不透明度</span><span class="muted mono">{{ Math.round(studio.theme.surfaceOpacity * 100) }}%</span></div><n-slider :value="studio.theme.surfaceOpacity" :min="0.52" :max="1" :step="0.02" @update:value="(value: number) => studio.updateTheme({ surfaceOpacity: value })" /></div><div class="setting-field"><div class="field-heading"><span>圆角大小</span><span class="muted mono">{{ studio.theme.radius }}px</span></div><n-slider :value="studio.theme.radius" :min="4" :max="20" :step="1" @update:value="(value: number) => studio.updateTheme({ radius: value })" /></div><div class="setting-field"><div class="field-heading"><span>背景不透明度</span><span class="muted mono">{{ Math.round(studio.theme.bgOpacity * 100) }}%</span></div><n-slider :value="studio.theme.bgOpacity" :min="0.05" :max="0.85" :step="0.02" @update:value="(value: number) => studio.updateTheme({ bgOpacity: value })" /></div><div class="setting-field"><div class="field-heading"><span>背景模糊度</span><span class="muted mono">{{ studio.theme.bgBlur }}px</span></div><n-slider :value="studio.theme.bgBlur" :min="0" :max="32" :step="1" @update:value="(value: number) => studio.updateTheme({ bgBlur: value })" /></div></div></details>
          <div class="appearance-footer"><n-button size="small" text @click="resetAllTheme">恢复默认外观</n-button></div>
        </section>
        <section v-show="selectedCategory === 'llm'" id="settings-panel-llm" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-llm"><div id="llm-services"><LlmSettingsPanel ref="llmPanel" hide-concurrency @preferences-changed="loadLlmQueue" /></div></section>
        <section v-show="selectedCategory === 'queue'" id="settings-panel-queue" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-queue">
          <div class="settings-section-head"><div><h2>生成与队列</h2><p class="muted-3">生图与 LLM 使用独立队列，各自管理并发。</p></div></div>
          <div class="settings-group"><h3>生图队列</h3><div class="setting-row" @focusout="confirmQueue($event)" @keydown.enter.prevent="saveQueue"><div><span class="field-title">全局最大并发数</span><p class="field-help muted-3">超过上限的任务继续排队。</p></div><n-input-number v-model:value="queueForm.maxConcurrency" :min="1" :max="16" aria-label="生图全局最大并发数" /></div><div class="setting-row" @focusout="confirmQueue($event)" @keydown.enter.prevent="saveQueue"><div><span class="field-title">失败自动重试次数</span><p class="field-help muted-3">0 表示关闭；已生成的结果会保留。</p></div><n-input-number v-model:value="queueForm.autoRetry" :min="0" :max="5" aria-label="失败自动重试次数" /></div><div class="inline-actions"><n-button size="small" secondary @click="saveQueue">保存生图设置</n-button><span role="status" :class="queueValidationError || queueSaveState.status === 'error' ? 'failed' : 'muted-3'">{{ queueValidationError || (queueDirty && queueSaveState.status !== 'saving' && queueSaveState.status !== 'error' ? '有未保存更改' : saveStateText(queueSaveState)) }}</span></div><p class="field-help muted-3">各供应商的独立并发在 <router-link to="/providers">API 配置</router-link> 中管理，任务进度在 <router-link to="/tasks">任务中心</router-link> 查看。</p></div>
          <div class="settings-group"><h3>LLM 队列</h3><n-alert v-if="llmQueueLoadError" type="error" class="settings-alert">{{ llmQueueLoadError }} <n-button size="small" @click="loadLlmQueue">重试读取</n-button></n-alert><div class="setting-row" @focusout="confirmQueue($event, true)" @keydown.enter.prevent="saveLlmQueue"><div><span class="field-title">LLM 全局最大并发数</span><p class="field-help muted-3">优化、翻译和反推不占用生图并发额度。</p></div><n-input-number v-model:value="llmConcurrency" :min="1" :max="16" aria-label="LLM全局最大并发数" /></div><div class="inline-actions"><n-button size="small" secondary @click="saveLlmQueue">保存 LLM 设置</n-button><span role="status" :class="llmValidationError || llmQueueSaveState.status === 'error' ? 'failed' : 'muted-3'">{{ llmValidationError || (llmQueueDirty && llmQueueSaveState.status !== 'saving' && llmQueueSaveState.status !== 'error' ? '有未保存更改' : saveStateText(llmQueueSaveState)) }}</span></div></div>
        </section>
        <section v-show="selectedCategory === 'comfyui'" id="settings-panel-comfyui" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-comfyui">
          <div class="settings-section-head"><div><h2>本地 ComfyUI</h2><p class="muted-3">配置本地 ComfyUI 的访问地址与本机模型目录，创作页的模型、CLIP、LoRA 下拉列表将从这里读取。</p></div>
            <span class="settings-save-status" :class="{ failed: Boolean(comfyError) || comfyStatusFailed }" role="status">{{ comfyError || comfyStatus || (comfyDirty ? '有未保存更改' : '配置已同步') }}</span>
          </div>
          <div class="settings-group">
            <h3>连接设置</h3>
            <div class="setting-row">
              <div><span class="field-title">主机地址</span><p class="field-help muted-3">ComfyUI 运行所在主机，本机通常为 127.0.0.1。</p></div>
              <n-input v-model:value="comfyForm.host" placeholder="127.0.0.1" aria-label="ComfyUI 主机地址" class="comfy-input" />
            </div>
            <div class="setting-row">
              <div><span class="field-title">端口</span><p class="field-help muted-3">保存后同步到「本地 ComfyUI」供应商的 Base URL（默认 8188）。</p></div>
              <n-input-number v-model:value="comfyForm.port" :min="1" :max="65535" :precision="0" :show-button="false" aria-label="ComfyUI 端口" />
            </div>
            <p class="field-help muted-3">当前接口地址：<code class="comfy-code">{{ comfyPayload?.baseUrl || '—' }}</code></p>
          </div>
          <div class="settings-group">
            <h3>本地模型路径</h3>
            <div class="setting-field">
              <span class="field-title">ComfyUI 主目录</span>
              <n-input v-model:value="comfyForm.installDir" placeholder="例如 G:\ComfyUI-aki-v3.2\ComfyUI（包含 models 文件夹）" aria-label="ComfyUI 主目录" />
              <p class="field-help muted-3">用于定位 models 目录以及 extra_model_paths.yaml；路径可留空，仅通过 ComfyUI 接口读取资源。</p>
            </div>
            <div class="setting-field">
              <span class="field-title">模型目录（可选）</span>
              <n-input v-model:value="comfyForm.modelsDir" placeholder="留空则使用 <ComfyUI 主目录>\models" aria-label="ComfyUI 模型目录" />
              <p class="field-help muted-3">优先于主目录下的 models；当前实际读取：<code class="comfy-code">{{ comfyPayload?.modelsDir || '未配置（仅使用 ComfyUI 接口）' }}</code><span v-if="comfyPayload?.modelsDir && !comfyPayload?.modelsDirExists" class="failed">（目录不存在）</span></p>
            </div>
            <div class="inline-actions">
              <n-button size="small" type="primary" :loading="comfySaving" @click="saveComfy(false)">保存 ComfyUI 配置</n-button>
              <n-button size="small" secondary :loading="comfySaving" @click="saveComfy(true)">保存并测试连接</n-button>
              <span class="muted-3">会扫描该目录下的 diffusion_models / unet、text_encoders / clip、loras 文件夹。</span>
            </div>
          </div>
        </section>
        <section v-show="selectedCategory === 'network'" id="settings-panel-network" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-network">
          <div class="settings-section-head"><div><h2>网络与存储</h2><p class="muted-3">查看本地保存目录，设置上游请求使用的代理。</p></div></div>
          <div class="settings-group"><h3>本地存储</h3><div class="storage-path"><span class="field-title">图片保存目录</span><code>{{ studio.outDir || 'out/' }}</code><div class="inline-actions"><n-button size="small" secondary @click="copyPath">复制路径</n-button><n-button size="small" secondary @click="openDir('out')"><template #icon><FolderOpen :size="14" /></template>打开图片目录</n-button><n-button size="small" secondary @click="openDir('trash')"><template #icon><Trash2 :size="14" /></template>打开回收站</n-button></div><p class="field-help muted-3">生成结果自动落盘，移入回收站的图片先保留在本地。</p></div></div>
          <form class="settings-group proxy-form" @submit.prevent="saveProxy"><h3>HTTP 代理</h3><div class="setting-row"><span class="field-title">启用全局 HTTP 代理</span><n-switch v-model:value="proxyForm.enabled" aria-label="启用全局HTTP代理" /></div><label class="setting-field"><span class="field-title">代理地址</span><n-input v-model:value="proxyForm.url" placeholder="http://127.0.0.1:7890" aria-label="HTTP代理地址" /><span class="field-help muted-3">仅支持 HTTP 代理。供应商和 LLM 连接可以独立选择是否使用，本地 LLM 默认关闭代理。</span></label><div class="inline-actions"><n-button size="small" type="primary" :loading="proxySaving" @click="saveProxy">保存代理</n-button><span role="status" :class="proxyError ? 'failed' : 'muted-3'">{{ proxyError || (proxySaving ? '正在保存…' : proxyDirty ? '有未保存更改' : proxySaved ? '代理已保存' : '修改后保存') }}</span></div></form>
        </section>
        <section v-show="selectedCategory === 'data'" id="settings-panel-data" class="settings-section" role="tabpanel" aria-labelledby="settings-tab-data"><div class="settings-section-head"><div><h2>数据管理</h2><p class="muted-3">按类型备份和迁移，导入前先校验内容。</p></div></div><DataTransferPanel @imported="dataImported" @status="transferSummary = $event" /></section>
      </div>
    </div>
    <div v-if="transferSummary && selectedCategory !== 'data'" class="transfer-summary" role="status"><span>{{ transferSummary }}</span><n-button size="tiny" text type="primary" @click="selectedCategory = 'data'">查看数据操作</n-button></div>
    <GalleryPickerModal v-model:show="showPicker" :max="1" @select="onPickBgFromGallery" />
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { LatestSettingsSaver, type SettingsSaveState } from '@/settings-save';
import type { LlmDefaults } from '@/llm-types';
import { useMessage } from 'naive-ui';
import {
  Settings, Palette, Wallpaper, HardDrive, SlidersHorizontal,
  Sun, Moon, Monitor, Upload, Images, FolderOpen, Trash2, Archive, Sparkles, Boxes,
} from 'lucide-vue-next';
import { useStudioStore, COLOR_SWATCHES, BG_PRESETS } from '@/stores/studio';
import { get, post, put, del, fileToDataUrl, copyToClipboard } from '@/api';
import type { ImageItem } from '@/types';
import GalleryPickerModal from '@/components/GalleryPickerModal.vue';
import DataTransferPanel from '@/components/DataTransferPanel.vue';
import LlmSettingsPanel from '@/components/LlmSettingsPanel.vue';

const studio = useStudioStore();
const msg = useMessage();
const route = useRoute();
type Category = 'appearance' | 'llm' | 'queue' | 'comfyui' | 'network' | 'data';
const categories = [
  { id: 'appearance' as const, label: '外观与主题', icon: Palette },
  { id: 'llm' as const, label: 'LLM 服务', icon: Sparkles },
  { id: 'queue' as const, label: '生成与队列', icon: SlidersHorizontal },
  { id: 'comfyui' as const, label: '本地 ComfyUI', icon: Boxes },
  { id: 'network' as const, label: '网络与存储', icon: HardDrive },
  { id: 'data' as const, label: '数据管理', icon: Archive },
];
function routeCategory(): Category | null { if (route.hash === '#llm-services') return 'llm'; const section = route.query.section; return categories.some(category => category.id === section) ? section as Category : null; }
const selectedCategory = ref<Category>(routeCategory() || 'appearance');
const transferSummary = ref('');
const llmPanel = ref<InstanceType<typeof LlmSettingsPanel> | null>(null);
const backgroundType = ref<'none' | 'ambient' | 'image'>(studio.theme.bgImage ? 'image' : studio.theme.bgPreset !== 'none' ? 'ambient' : 'none');
const backgroundOptions = [{ label: '无背景', value: 'none' }, { label: '氛围背景', value: 'ambient' }, { label: '图片背景', value: 'image' }];
const themeStatusText = computed(() => ({ idle: '实时预览，修改后自动保存', pending: '预览已更新，等待保存', saving: '正在保存外观…', saved: '外观已保存', error: '外观保存失败' })[studio.themeSaveState.status]);
const previewMediaStyle = computed(() => ({ backgroundImage: studio.theme.bgImage ? `url(${JSON.stringify(studio.theme.bgImage)})` : BG_PRESETS.find(p => p.id === studio.theme.bgPreset)?.css || 'none', backgroundSize: studio.theme.bgPreset === 'mesh' ? '12px 12px' : 'cover', opacity: studio.theme.bgOpacity, filter: `blur(${studio.theme.bgBlur}px)` }));
const previewSurfaceStyle = computed(() => ({ borderRadius: `${studio.theme.radius}px`, background: studio.isDark ? `rgba(20,23,32,${studio.theme.surfaceOpacity})` : `rgba(255,255,255,${studio.theme.surfaceOpacity})` }));
watch(() => [route.hash, route.query.section], () => { const category = routeCategory(); if (category) selectedCategory.value = category; });
watch(() => studio.theme.bgImage, image => { if (image) backgroundType.value = 'image'; });
function selectBackgroundType(value: 'none' | 'ambient' | 'image') {
  backgroundType.value = value;
  if (value === 'ambient') studio.updateTheme({ bgImage: '', bgPreset: studio.theme.bgPreset === 'none' ? 'aurora' : studio.theme.bgPreset });
  else studio.updateTheme({ bgImage: '', bgPreset: 'none' });
}
function selectPreset(id: string) { backgroundType.value = id === 'none' ? 'none' : 'ambient'; studio.updateTheme({ bgPreset: id, bgImage: '' }); }
function keyboardCategory(event: KeyboardEvent, index: number) {
  let next = index;
  if (['ArrowDown', 'ArrowRight'].includes(event.key)) next = (index + 1) % categories.length;
  else if (['ArrowUp', 'ArrowLeft'].includes(event.key)) next = (index + categories.length - 1) % categories.length;
  else if (event.key === 'Home') next = 0; else if (event.key === 'End') next = categories.length - 1; else return;
  event.preventDefault(); selectedCategory.value = categories[next].id; document.getElementById(`settings-tab-${categories[next].id}`)?.focus();
}

const fileRef = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const showPicker = ref(false);
const bgUrlInput = ref('');
const savedBgs = ref<{ file: string; url: string }[]>([]);

const proxyForm = reactive({ url: studio.proxy.url, enabled: studio.proxy.enabled });
const queueForm = reactive({ maxConcurrency: studio.queue.maxConcurrency || 4, autoRetry: studio.queue.autoRetry || 0 });
const queueSaveState = ref<SettingsSaveState>({ status: 'idle', error: '' });
const queueValidationError = ref('');
const queueDirty = computed(() => queueForm.maxConcurrency !== studio.queue.maxConcurrency || queueForm.autoRetry !== studio.queue.autoRetry);
const queueSaver = new LatestSettingsSaver<typeof studio.queue>(async (value, isCurrent) => { const result = await put('/api/settings/queue', { value }); if (isCurrent()) studio.queue = result.value; }, state => { queueSaveState.value = state; });
const proxySaving = ref(false); const proxySaved = ref(false); const proxyError = ref('');
let proxySaveRevision = 0;
const proxyDirty = computed(() => proxyForm.enabled !== studio.proxy.enabled || proxyForm.url.trim() !== studio.proxy.url);

interface ComfyConfigPayload {
  config: { host: string; port: number; installDir: string; modelsDir: string };
  baseUrl: string; modelsDir: string; modelsDirExists: boolean;
}
const comfyPayload = ref<ComfyConfigPayload | null>(null);
const comfyForm = reactive<{ host: string; port: number | null; installDir: string; modelsDir: string }>({ host: '127.0.0.1', port: 8188, installDir: '', modelsDir: '' });
const comfySaving = ref(false); const comfyStatus = ref(''); const comfyError = ref(''); const comfyStatusFailed = ref(false);
const comfyDirty = computed(() => {
  const saved = comfyPayload.value?.config;
  if (!saved) return true;
  return comfyForm.host.trim() !== saved.host || comfyForm.port !== saved.port
    || comfyForm.installDir.trim() !== (saved.installDir || '') || comfyForm.modelsDir.trim() !== (saved.modelsDir || '');
});
function applyComfyPayload(payload: ComfyConfigPayload) {
  comfyPayload.value = payload;
  comfyForm.host = payload.config.host;
  comfyForm.port = payload.config.port;
  comfyForm.installDir = payload.config.installDir || '';
  comfyForm.modelsDir = payload.config.modelsDir || '';
}
async function loadComfyConfig() {
  try {
    applyComfyPayload(await get<ComfyConfigPayload>('/api/comfyui/config'));
    if (comfyError.value) { comfyError.value = ''; comfyStatusFailed.value = false; }
  } catch (error: any) { comfyError.value = error.message || '读取 ComfyUI 配置失败'; }
}
async function saveComfy(test = false) {
  if (comfySaving.value) return;
  const port = comfyForm.port;
  if (!comfyForm.host.trim()) { comfyError.value = '请填写 ComfyUI 主机地址'; return; }
  if (port === null || !Number.isInteger(port) || port < 1 || port > 65535) { comfyError.value = '端口须为 1–65535 的整数'; return; }
  comfySaving.value = true; comfyError.value = ''; comfyStatusFailed.value = false; comfyStatus.value = '正在保存…';
  try {
    const payload = await put<ComfyConfigPayload>('/api/comfyui/config', {
      host: comfyForm.host.trim(), port,
      installDir: comfyForm.installDir.trim(), modelsDir: comfyForm.modelsDir.trim(),
    });
    applyComfyPayload(payload);
    await studio.refreshProviders();
    comfyStatus.value = `已保存 · 地址 ${payload.baseUrl}`;
    if (test) {
      comfyStatus.value = '已保存，正在测试连接…';
      const probe = await post<{ ok: boolean; message: string }>('/api/comfyui/test');
      if (probe.ok) { comfyStatus.value = `已保存 · ${probe.message}`; msg.success('ComfyUI 配置已保存，连接正常'); }
      else { comfyStatusFailed.value = true; comfyStatus.value = `已保存，但连接失败：${probe.message}`; msg.warning('配置已保存，但 ComfyUI 连接失败'); }
    } else msg.success('ComfyUI 配置已保存');
  } catch (error: any) {
    comfyError.value = error.message || '保存 ComfyUI 配置失败'; comfyStatus.value = '';
    msg.error(comfyError.value);
  } finally { comfySaving.value = false; }
}
const llmConcurrency = ref<number | null>(2); const llmSavedConcurrency = ref(2); const llmQueueLoadError = ref('');
const llmQueueSaveState = ref<SettingsSaveState>({ status: 'idle', error: '' }); const llmValidationError = ref('');
const llmQueueDirty = computed(() => llmConcurrency.value !== llmSavedConcurrency.value);
let llmQueueReadRevision = 0;
const llmQueueSaver = new LatestSettingsSaver<number>(async (concurrency, isCurrent) => { llmQueueReadRevision += 1; const result = await put<{ item: LlmDefaults }>('/api/llm/preferences', { concurrency }); if (isCurrent()) llmSavedConcurrency.value = result.item.concurrency; }, state => { llmQueueSaveState.value = state; });
async function loadLlmQueue() {
  const revision = ++llmQueueReadRevision;
  try { const result = await get<{ preferences: LlmDefaults }>('/api/llm/connections'); if (revision !== llmQueueReadRevision) return; if (llmConcurrency.value === llmSavedConcurrency.value) llmConcurrency.value = result.preferences.concurrency; llmSavedConcurrency.value = result.preferences.concurrency; llmQueueLoadError.value = ''; }
  catch (error: any) { if (revision === llmQueueReadRevision) llmQueueLoadError.value = error.message || '读取 LLM 队列配置失败'; }
}
watch(selectedCategory, category => { if (category === 'queue') loadLlmQueue(); });
function saveStateText(state: SettingsSaveState) { return ({ idle: '确认数值后保存', pending: '等待保存', saving: '正在保存…', saved: '已保存', error: state.error || '保存失败' })[state.status]; }
async function saveLlmQueue() {
  if (llmConcurrency.value === null || !Number.isInteger(llmConcurrency.value) || llmConcurrency.value < 1 || llmConcurrency.value > 16) { llmValidationError.value = 'LLM 并发须为 1 到 16 的整数'; return; }
  llmValidationError.value = ''; llmQueueSaver.schedule(llmConcurrency.value); await llmQueueSaver.flush();
}
function confirmQueue(event: FocusEvent, llm = false) { if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return; if (llm) void saveLlmQueue(); else void saveQueue(); }
async function copyPath() { try { await copyToClipboard(studio.outDir || 'out/'); msg.success('保存路径已复制'); } catch { msg.warning('复制失败，请手动复制路径'); } }const modes = [
  { id: 'light' as const, label: '亮色', icon: Sun },
  { id: 'dark' as const, label: '暗色', icon: Moon },
  { id: 'system' as const, label: '跟随系统', icon: Monitor },
];

async function loadBgs() {
  try {
    const r = await get('/api/backgrounds');
    savedBgs.value = r.items || [];
  } catch { /* ignore */ }
}

async function onUploadBg(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  uploading.value = true;
  try {
    const data = await fileToDataUrl(file);
    const r = await post('/api/backgrounds', { data });
    studio.updateTheme({ bgImage: r.url });
    bgUrlInput.value = r.url;
    await loadBgs();
    msg.success('背景图片已应用');
  } catch (err: any) {
    msg.error(err.message || '上传失败');
  } finally {
    uploading.value = false;
    if (fileRef.value) fileRef.value.value = '';
  }
}

function onPickBgFromGallery(imgs: ImageItem[]) {
  const first = imgs[0];
  if (!first) return;
  studio.updateTheme({ bgImage: first.url, bgOpacity: Math.max(studio.theme.bgOpacity, 0.3) });
  bgUrlInput.value = first.url;
  msg.success('已设为背景图片');
}

function applyUrlBg() {
  const url = bgUrlInput.value.trim();
  if (url && !/^https?:\/\//i.test(url) && !/^\/files\/(out|refs|backgrounds)\//.test(url)) return msg.warning('请填写 HTTP 图片地址或本地图片路径');
  studio.updateTheme({ bgImage: url });
}

function clearBg() {
  bgUrlInput.value = '';
  studio.updateTheme({ bgImage: '', bgPreset: 'none' });
}

async function removeBg(file: string) {
  try { await del(`/api/backgrounds/${encodeURIComponent(file)}`); if (studio.theme.bgImage.includes(encodeURIComponent(file))) clearBg(); await loadBgs(); }
  catch (error: any) { msg.error(error.message || '删除背景失败'); }
}

function resetAllTheme() {
  studio.resetTheme();
  backgroundType.value = studio.theme.bgImage ? 'image' : studio.theme.bgPreset !== 'none' ? 'ambient' : 'none';
  bgUrlInput.value = '';
  msg.success('已恢复默认外观');
}

async function openDir(target: 'out' | 'trash') {
  try {
    const r = await post('/api/open-out', { target });
    msg.info(`已打开：${r.dir}`);
  } catch (err: any) {
    msg.error(err.message || '打开失败');
  }
}

async function saveProxy() {
  if (proxySaving.value) return;
  const snapshot = { url: proxyForm.url.trim(), enabled: proxyForm.enabled };
  if (snapshot.enabled) { try { if (new URL(snapshot.url).protocol !== 'http:') throw new Error(); } catch { proxyError.value = '启用代理前请填写有效的 HTTP 代理地址'; return; } }
  proxySaving.value = true; proxyError.value = '';
  const revision = ++proxySaveRevision;
  try { const result = await put('/api/settings/proxy', { value: snapshot }); if (revision !== proxySaveRevision) return; studio.proxy = result.value; proxySaved.value = true; }
  catch (error: any) { if (revision === proxySaveRevision) proxyError.value = error.message || '保存代理失败'; }
  finally { if (revision === proxySaveRevision) proxySaving.value = false; }
}

async function saveQueue() {
  if (!Number.isInteger(queueForm.maxConcurrency) || queueForm.maxConcurrency < 1 || queueForm.maxConcurrency > 16 || !Number.isInteger(queueForm.autoRetry) || queueForm.autoRetry < 0 || queueForm.autoRetry > 5) { queueValidationError.value = '并发须为 1–16 的整数，重试次数须为 0–5 的整数'; return; }
  queueValidationError.value = ''; queueSaver.schedule({ ...studio.queue, ...queueForm }); await queueSaver.flush();
}

function refreshImportedSettings() {
  queueSaver.reset(); llmQueueSaver.reset(); llmQueueReadRevision += 1;
  proxySaveRevision += 1; proxySaving.value = false;
  queueValidationError.value = ''; llmValidationError.value = ''; proxyError.value = ''; proxySaved.value = false;
  backgroundType.value = studio.theme.bgImage ? 'image' : studio.theme.bgPreset !== 'none' ? 'ambient' : 'none';
  bgUrlInput.value = studio.theme.bgImage || '';
  proxyForm.url = studio.proxy.url;
  proxyForm.enabled = studio.proxy.enabled;
  loadComfyConfig();
  queueForm.maxConcurrency = studio.queue.maxConcurrency || 4;
  queueForm.autoRetry = studio.queue.autoRetry || 0;
  loadBgs();
}

function dataImported() { refreshImportedSettings(); loadLlmQueue(); llmPanel.value?.refresh(); }
onMounted(() => { refreshImportedSettings(); if (selectedCategory.value === 'queue') loadLlmQueue(); });
</script>

<style scoped>
.settings-page {
  gap: 24px;
  padding: 26px 32px;
}
.settings-page > .page-title-row .page-title { font-size: 24px; }
.settings-layout {
  display: flex;
  flex-direction: column;
  gap: 24px;
  flex: 1;
  min-height: 0;
}
.settings-nav {
  display: flex;
  flex-direction: row;
  gap: 6px;
  padding: 6px;
  flex-shrink: 0;
  overflow-x: auto;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  border-radius: 12px;
}
.settings-nav button {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid transparent;
  border-radius: 10px;
  padding: 14px 18px;
  justify-content: center;
  flex: 1 0 148px;
  color: var(--pc-text-2);
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-size: 15px;
  white-space: nowrap;
  transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}
.settings-nav button:hover {
  background: var(--pc-surface-2);
  color: var(--pc-text);
}
.settings-nav button.active {
  background: var(--pc-surface);
  border-color: rgba(var(--pc-primary-rgb), 0.25);
  color: var(--pc-primary);
  font-weight: 600;
}
.settings-content {
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  padding-right: 6px;
  padding-bottom: 24px;
}
.settings-section {
  width: 100%;
  max-width: 1400px;
  margin: 0 auto;
  padding: 10px 4px 24px;
  font-size: 15px;
}
.settings-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 32px;
}
h2 {
  font-size: 26px;
  font-weight: 650;
  margin: 0 0 8px;
}
h3 {
  font-size: 16px;
  font-weight: 600;
  margin: 0 0 16px;
}
.settings-section-head p {
  font-size: 14px;
  margin: 0;
  line-height: 1.7;
}
.settings-save-status {
  font-size: 13px;
  color: var(--pc-text-3);
  padding-top: 8px;
  white-space: nowrap;
}
.settings-alert {
  margin-bottom: 20px;
}
.settings-section :deep(.n-button) {
  font-size: 14px;
  min-height: 38px;
  padding: 0 16px;
}
.settings-section :deep(.n-input__input-el) { min-height: 38px; font-size: 14px; }
.settings-section :deep(.n-base-selection-label) { min-height: 38px; font-size: 14px; }
.settings-section :deep(.n-color-picker) { min-height: 38px; }
.settings-section :deep(.transfer-panel) { padding: 0; border: 0; background: transparent; box-shadow: none; }
.settings-section :deep(.llm-settings) {
  gap: 28px;
}
.settings-section :deep(.llm-settings h3) {
  font-size: 16px;
}
.settings-section :deep(.llm-settings p) {
  font-size: 13px;
}
.settings-section :deep(.connection-row) {
  padding: 18px 0;
}
.settings-section :deep(.editor) {
  padding: 26px;
  border-radius: 14px;
}
.settings-section :deep(.field) {
  font-size: 13px;
  gap: 9px;
}
.failed {
  color: var(--pc-danger, #d03050);
}
.appearance-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, .48fr);
  gap: 48px;
  align-items: start;
}
.appearance-fields {
  min-width: 0;
}
.setting-field {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 24px 0;
  border-bottom: 1px solid var(--pc-border);
  font-size: 14px;
}
.setting-field:first-child {
  padding-top: 0;
}
.setting-field:last-child {
  border-bottom: 0;
}
.field-title {
  font-size: 15px;
  font-weight: 550;
}
.field-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  font-size: 14px;
}
.field-heading .field-title {
  white-space: nowrap;
  flex-shrink: 0;
}
.field-heading :deep(.n-color-picker) {
  flex: 0 0 150px;
  width: 150px;
}
.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding: 5px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  border-radius: 10px;
}
.mode-grid button {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: center;
  padding: 14px 12px;
  background: transparent;
  border: 0;
  border-radius: 7px;
  color: var(--pc-text-2);
  cursor: pointer;
  font-size: 14px;
}
.mode-grid button.active {
  background: var(--pc-surface);
  color: var(--pc-primary);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}
.color-picker {
  width: 130px;
}
.swatch-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.swatch {
  width: 40px;
  height: 40px;
  border: 3px solid var(--pc-surface);
  border-radius: 50%;
  outline: 1px solid var(--pc-border);
  cursor: pointer;
  transition: transform 0.14s ease;
}
.swatch:hover {
  transform: scale(1.08);
}
.swatch.active {
  outline: 2px solid var(--pc-primary);
  outline-offset: 2px;
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(108px, 1fr));
  gap: 10px;
}
.preset-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  padding: 8px;
  border: 1px solid var(--pc-border);
  border-radius: 10px;
  background: var(--pc-surface);
  color: var(--pc-text-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease;
}
.preset-item:hover {
  border-color: var(--pc-border-strong);
}
.preset-item.active {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
}
.preset-thumb {
  width: 100%;
  height: 66px;
  background-color: var(--pc-bg);
  border-radius: 6px;
}
.background-controls {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.inline-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
.url-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.saved-backgrounds {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.saved-bgs {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 10px;
}
.saved-bg {
  position: relative;
  aspect-ratio: 16 / 10;
  border: 2px solid transparent;
  border-radius: 9px;
  overflow: hidden;
}
.saved-bg.active {
  border-color: var(--pc-primary);
}
.saved-bg-image {
  position: absolute;
  inset: 0;
  border: 0;
  background-position: center;
  background-size: cover;
  cursor: pointer;
}
.saved-bg-del {
  position: absolute;
  right: 4px;
  top: 4px;
  width: 22px;
  height: 22px;
  line-height: 18px;
  border: 0;
  border-radius: 50%;
  background: #0009;
  color: white;
  cursor: pointer;
  font-size: 16px;
}
.appearance-preview {
  position: sticky;
  top: 0;
}
.preview-label {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 10px;
}
.preview-stage {
  position: relative;
  display: flex;
  gap: 14px;
  padding: 22px;
  height: 280px;
  background: var(--pc-bg);
  border: 1px solid var(--pc-border);
  border-radius: 14px;
  overflow: hidden;
}
.preview-media {
  position: absolute;
  inset: -22px;
  background-position: center;
  pointer-events: none;
}
.preview-nav {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 26px;
  padding-top: 12px;
}
.preview-nav i {
  width: 22px;
  height: 6px;
  background: var(--pc-border);
  border-radius: 3px;
}
.preview-nav i:first-child {
  background: var(--pc-primary);
}
.preview-card {
  position: relative;
  flex: 1;
  padding: 16px;
  border: 1px solid var(--pc-border);
  backdrop-filter: blur(8px);
  min-width: 0;
}
.preview-card b {
  font-size: 12px;
}
.preview-line {
  display: block;
  width: 75%;
  height: 5px;
  background: var(--pc-border);
  margin: 10px 0;
  border-radius: 3px;
}
.preview-line.short {
  width: 45%;
}
.preview-art {
  height: 86px;
  border-radius: 7px;
  background: linear-gradient(140deg, rgba(var(--pc-primary-rgb), 0.12), var(--pc-surface-2));
  margin: 16px 0;
}
.preview-action {
  display: block;
  width: 62%;
  padding: 5px;
  border-radius: 5px;
  background: var(--pc-primary);
  color: white;
  text-align: center;
  font-size: 11px;
}
.preview-help {
  display: none;
}
.advanced-appearance {
  border-top: 1px solid var(--pc-border);
  padding-top: 22px;
  margin-top: 24px;
}
.advanced-appearance summary {
  font-size: 14px;
  font-weight: 550;
  cursor: pointer;
}
.advanced-grid {
  display:grid;
  grid-template-columns:repeat(2,minmax(0,1fr));
  gap:10px 30px;
  margin-top:15px
}
.advanced-grid .setting-field {
  border:0;
  padding:13px 0
}
.appearance-footer {
  margin-top: 24px;
}
.settings-group {
  border-bottom: 1px solid var(--pc-border);
  padding: 0 0 28px;
  margin-bottom: 28px;
}
.settings-group:last-child {
  border: 0;
  padding-bottom: 0;
  margin-bottom: 0;
}
.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 20px 0;
  border-bottom: 1px solid var(--pc-border);
  font-size: 14px;
}
.setting-row:last-of-type {
  border: 0;
}
.setting-row :deep(.n-input-number) {
  width: 176px;
  flex-shrink: 0;
}
.comfy-input { width: 240px; max-width: 100%; }
.comfy-input :deep(.n-input__input-el) { min-height: 38px; font-size: 14px; }
.comfy-code { font-family: Consolas, monospace; font-size: 13px; background: var(--pc-surface-2); padding: 2px 6px; border-radius: 4px; overflow-wrap: anywhere; }
.field-help {
  font-size: 14px;
  line-height: 1.75;
  margin: 6px 0 0;
}
.storage-path {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.storage-path code {
  display: block;
  color: var(--pc-text-2);
  font-size: 13px;
  overflow-wrap: anywhere;
  background: var(--pc-surface-2);
  padding: 14px 16px;
  border-radius: 8px;
}
.proxy-form .setting-field {
  border: 0;
}
.transfer-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border: 1px solid var(--pc-border);
  border-radius: 10px;
  background: var(--pc-surface);
  font-size: 13px;
}
.mono {
  font-family: Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.settings-nav button:focus-visible, .mode-grid button:focus-visible, .swatch:focus-visible, .preset-item:focus-visible, .saved-bg button:focus-visible, summary:focus-visible {
  outline: 2px solid var(--pc-primary);
  outline-offset: 3px;
}

@media (max-width: 1180px) {
  .appearance-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .appearance-preview {
    position: static;
    max-width: 380px;
  }
  .settings-layout { gap: 22px; }
}

@media (max-width: 800px) {
  .settings-page {
    padding: 16px;
  }
  .settings-layout {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    flex-shrink: 0;
    padding: 2px 2px 6px;
    gap: 6px;
  }
  .settings-nav button {
    flex-shrink: 0;
    padding: 12px 15px;
    font-size: 14px;
    flex: 0 0 auto;
  }
  .settings-content {
    padding-right: 0;
    flex: 1;
  }
  .settings-section {
    padding: 10px 2px 22px;
  }
  .settings-section-head {
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 20px;
  }
  .advanced-grid {
    grid-template-columns: 1fr;
  }
  .url-input-row {
    flex-direction: column;
    align-items: stretch;
  }
  .setting-row {
    gap: 14px;
  }
  .mode-grid button {
    flex-direction: column;
    font-size: 12px;
  }
  .setting-row :deep(.n-input-number) {
    width: 116px;
  }
  .appearance-grid {
    gap: 24px;
  }
}

</style>

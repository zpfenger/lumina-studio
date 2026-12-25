<template>
  <div class="page-wrap glass-panel">
    <div class="page-title-row">
      <div class="page-title">
        <Settings :size="20" style="color:var(--pc-primary)" />
        <span>系统与外观设置</span>
      </div>
      <n-button size="small" secondary @click="resetAllTheme">恢复默认外观</n-button>
    </div>

    <div class="page-scroll">
      <DataTransferPanel @imported="refreshImportedSettings" />
      <div class="settings-grid">
        <!-- 卡片 1：明暗模式与主题色 -->
        <section class="set-card glass-subtle">
          <div class="card-head">
            <div class="card-title"><Palette :size="16" /><span>主题模式与配色</span></div>
            <span class="muted-3" style="font-size: 12px">实时生效并自动保存</span>
          </div>

          <div class="field-block">
            <div class="field-sub">明暗外观</div>
            <div class="mode-grid">
              <button
                v-for="m in modes"
                :key="m.id"
                class="mode-btn"
                :class="{ active: studio.theme.mode === m.id }"
                @click="studio.updateTheme({ mode: m.id })"
              >
                <component :is="m.icon" :size="18" />
                <span>{{ m.label }}</span>
              </button>
            </div>
          </div>

          <div class="field-block">
            <div class="field-sub-row">
              <span>主色调</span>
              <n-color-picker
                :value="studio.theme.primaryColor"
                :show-alpha="false"
                size="small"
                style="width: 118px"
                @update:value="(v: string) => studio.updateTheme({ primaryColor: v })"
              />
            </div>
            <div class="swatch-row">
              <button
                v-for="s in COLOR_SWATCHES"
                :key="s.color"
                class="swatch"
                :class="{ active: studio.theme.primaryColor.toLowerCase() === s.color.toLowerCase() }"
                :style="{ background: s.color }"
                :title="s.name"
                @click="studio.updateTheme({ primaryColor: s.color })"
              />
            </div>
          </div>

          <div class="field-block">
            <div class="field-sub-row">
              <span>卡片毛玻璃不透明度</span>
              <span class="mono muted">{{ Math.round(studio.theme.surfaceOpacity * 100) }}%</span>
            </div>
            <n-slider
              :value="studio.theme.surfaceOpacity"
              :min="0.52"
              :max="1"
              :step="0.02"
              @update:value="(v: number) => studio.updateTheme({ surfaceOpacity: v })"
            />
          </div>

          <div class="field-block">
            <div class="field-sub-row">
              <span>圆角大小</span>
              <span class="mono muted">{{ studio.theme.radius }}px</span>
            </div>
            <n-slider
              :value="studio.theme.radius"
              :min="4"
              :max="20"
              :step="1"
              @update:value="(v: number) => studio.updateTheme({ radius: v })"
            />
          </div>
        </section>

        <!-- 卡片 2：背景图片与氛围 -->
        <section class="set-card glass-subtle">
          <div class="card-head">
            <div class="card-title"><Wallpaper :size="16" /><span>背景图片与氛围</span></div>
            <n-button v-if="studio.theme.bgImage" text type="error" size="tiny" @click="clearBg">清除背景图</n-button>
          </div>

          <div class="field-block">
            <div class="field-sub">氛围预设</div>
            <div class="preset-grid">
              <button
                v-for="p in BG_PRESETS"
                :key="p.id"
                class="preset-item"
                :class="{ active: !studio.theme.bgImage && studio.theme.bgPreset === p.id }"
                @click="studio.updateTheme({ bgPreset: p.id, bgImage: '' })"
              >
                <span class="preset-thumb" :style="{ backgroundImage: p.css, backgroundSize: p.id === 'mesh' ? '12px 12px' : 'cover' }" />
                <span>{{ p.name }}</span>
              </button>
            </div>
          </div>

          <div class="field-block">
            <div class="field-sub">自定义背景图片</div>
            <div style="display:flex; gap:8px; flex-wrap:wrap">
              <n-button size="small" secondary :loading="uploading" @click="fileRef?.click()">
                <template #icon><Upload :size="14" /></template>上传本地图片
              </n-button>
              <n-button size="small" secondary @click="showPicker = true">
                <template #icon><Images :size="14" /></template>从图库选一张
              </n-button>
              <input ref="fileRef" type="file" accept="image/*" hidden @change="onUploadBg" />
            </div>
            <n-input-group style="margin-top:8px">
              <n-input v-model:value="bgUrlInput" size="small" placeholder="或输入图片地址 URL / /files/out/..." clearable />
              <n-button size="small" type="primary" secondary @click="applyUrlBg">应用</n-button>
            </n-input-group>

            <div v-if="savedBgs.length" class="saved-bgs">
              <div
                v-for="b in savedBgs"
                :key="b.file"
                class="saved-bg"
                :class="{ active: studio.theme.bgImage === b.url }"
                :style="{ backgroundImage: `url(${b.url})` }"
                @click="studio.updateTheme({ bgImage: b.url }); bgUrlInput = b.url"
              >
                <button class="saved-bg-del" title="删除" @click.stop="removeBg(b.file)">×</button>
              </div>
            </div>
          </div>

          <div class="field-block">
            <div class="field-sub-row">
              <span>背景不透明度</span>
              <span class="mono muted">{{ Math.round(studio.theme.bgOpacity * 100) }}%</span>
            </div>
            <n-slider
              :value="studio.theme.bgOpacity"
              :min="0.05"
              :max="0.85"
              :step="0.02"
              @update:value="(v: number) => studio.updateTheme({ bgOpacity: v })"
            />
            <div class="field-sub-row" style="margin-top:6px">
              <span>背景模糊度</span>
              <span class="mono muted">{{ studio.theme.bgBlur }}px</span>
            </div>
            <n-slider
              :value="studio.theme.bgBlur"
              :min="0"
              :max="32"
              :step="1"
              @update:value="(v: number) => studio.updateTheme({ bgBlur: v })"
            />
          </div>
        </section>

        <!-- 卡片 3：本地存储与网络代理 -->
        <section class="set-card glass-subtle">
          <div class="card-head">
            <div class="card-title"><HardDrive :size="16" /><span>本地存储与网络代理</span></div>
          </div>

          <div class="info-row">
            <div>
              <div style="font-weight:600; font-size: 13px">出图自动保存至本地</div>
              <div class="muted mono" style="font-size: 12px; margin-top:2px">{{ studio.outDir || 'out/' }}</div>
            </div>
            <n-tag type="success" size="small" :bordered="false">已开启</n-tag>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap">
            <n-button size="small" secondary @click="openDir('out')">
              <template #icon><FolderOpen :size="14" /></template>打开图片目录
            </n-button>
            <n-button size="small" secondary @click="openDir('trash')">
              <template #icon><Trash2 :size="14" /></template>打开回收站目录
            </n-button>
          </div>

          <n-divider style="margin: 6px 0" />

          <div class="field-block">
            <div class="field-sub-row">
              <span>启用全局本地 HTTP 代理</span>
              <n-switch v-model:value="proxyForm.enabled" size="small" @update:value="saveProxy" />
            </div>
            <n-input-group>
              <n-input v-model:value="proxyForm.url" size="small" placeholder="例如 http://127.0.0.1:7890" />
              <n-button size="small" type="primary" secondary @click="saveProxy">保存代理</n-button>
            </n-input-group>
            <div class="muted-3" style="font-size: 12px">仅支持 HTTP 代理（如 Clash / Mihomo / v2rayN 的 HTTP 端口），单个供应商可在 API 配置中独立开关。</div>
          </div>
        </section>

        <!-- 卡片 4：任务队列默认设置 -->
        <section class="set-card glass-subtle">
          <div class="card-head">
            <div class="card-title"><SlidersHorizontal :size="16" /><span>任务队列默认参数</span></div>
          </div>

          <div class="info-row">
            <span>全局最大并发数</span>
            <n-input-number v-model:value="queueForm.maxConcurrency" :min="1" :max="16" size="small" style="width:110px" @update:value="saveQueue" />
          </div>
          <div class="info-row">
            <span>失败自动重试次数</span>
            <n-input-number v-model:value="queueForm.autoRetry" :min="0" :max="5" size="small" style="width:110px" @update:value="saveQueue" />
          </div>
          <div class="muted-3" style="font-size: 12px; line-height:1.5">
            不同服务商的独立并发上限可在「任务中心」或「API 配置」页面中单独调整。
          </div>
        </section>
      </div>
    </div>

    <GalleryPickerModal v-model:show="showPicker" :max="1" @select="onPickBgFromGallery" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useMessage } from 'naive-ui';
import {
  Settings, Palette, Wallpaper, HardDrive, SlidersHorizontal,
  Sun, Moon, Monitor, Upload, Images, FolderOpen, Trash2,
} from 'lucide-vue-next';
import { useStudioStore, COLOR_SWATCHES, BG_PRESETS } from '@/stores/studio';
import { get, post, put, del, fileToDataUrl } from '@/api';
import type { ImageItem } from '@/types';
import GalleryPickerModal from '@/components/GalleryPickerModal.vue';
import DataTransferPanel from '@/components/DataTransferPanel.vue';

const studio = useStudioStore();
const msg = useMessage();

const fileRef = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const showPicker = ref(false);
const bgUrlInput = ref('');
const savedBgs = ref<{ file: string; url: string }[]>([]);

const proxyForm = reactive({ url: studio.proxy.url, enabled: studio.proxy.enabled });
const queueForm = reactive({ maxConcurrency: studio.queue.maxConcurrency || 4, autoRetry: studio.queue.autoRetry || 0 });

const modes = [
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
  studio.updateTheme({ bgImage: bgUrlInput.value.trim() });
}

function clearBg() {
  bgUrlInput.value = '';
  studio.updateTheme({ bgImage: '' });
}

async function removeBg(file: string) {
  await del(`/api/backgrounds/${encodeURIComponent(file)}`);
  if (studio.theme.bgImage.includes(encodeURIComponent(file))) clearBg();
  await loadBgs();
}

function resetAllTheme() {
  studio.resetTheme();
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
  try {
    const r = await put('/api/settings/proxy', { value: { url: proxyForm.url.trim(), enabled: proxyForm.enabled } });
    studio.proxy = r.value;
    msg.success('代理配置已保存');
  } catch (err: any) {
    msg.error(err.message || '代理地址无效');
  }
}

async function saveQueue() {
  const next = { ...studio.queue, maxConcurrency: queueForm.maxConcurrency, autoRetry: queueForm.autoRetry };
  await put('/api/settings/queue', { value: next });
  studio.queue = next;
}

function refreshImportedSettings() {
  bgUrlInput.value = studio.theme.bgImage || '';
  proxyForm.url = studio.proxy.url;
  proxyForm.enabled = studio.proxy.enabled;
  queueForm.maxConcurrency = studio.queue.maxConcurrency || 4;
  queueForm.autoRetry = studio.queue.autoRetry || 0;
  loadBgs();
}

onMounted(refreshImportedSettings);
</script>

<style scoped>
.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(400px, 100%), 1fr));
  gap: 12px;
  align-items: start;
}

.set-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 700;
}

.field-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.field-sub {
  font-size: 13px;
  font-weight: 600;
  color: var(--pc-text-2);
}

.field-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
  color: var(--pc-text-2);
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.mode-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px 8px;
  border-radius: 10px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface);
  color: var(--pc-text-2);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.16s ease;
}

.mode-btn:hover {
  border-color: var(--pc-border-strong);
  color: var(--pc-text);
}

.mode-btn.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.14);
  color: var(--pc-primary);
  font-weight: 600;
}

.swatch-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.swatch {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 2px solid transparent;
  cursor: pointer;
  transition: transform 0.15s ease;
}

.swatch:hover { transform: scale(1.1); }
.swatch.active {
  border-color: var(--pc-text);
  box-shadow: 0 0 0 2px var(--pc-bg);
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
}

.preset-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid var(--pc-border);
  background: var(--pc-surface);
  color: var(--pc-text-2);
  cursor: pointer;
  font-size: 11px;
  align-items: center;
}

.preset-item.active {
  border-color: var(--pc-primary);
  color: var(--pc-primary);
  font-weight: 600;
}

.preset-thumb {
  width: 100%;
  height: 34px;
  border-radius: 6px;
  background-color: var(--pc-bg);
}

.saved-bgs {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 6px;
  margin-top: 4px;
}

.saved-bg {
  position: relative;
  aspect-ratio: 16 / 10;
  border-radius: 8px;
  background-size: cover;
  background-position: center;
  border: 2px solid transparent;
  cursor: pointer;
}

.saved-bg.active {
  border-color: var(--pc-primary);
}

.saved-bg-del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: none;
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
}

.info-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
}
</style>

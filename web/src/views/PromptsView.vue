<template>
  <div class="page-wrap glass-panel">
    <div class="page-title-row">
      <div class="page-title">
        <BookMarked :size="20" style="color:var(--pc-primary)" />
        <span>提示词与预设管理</span>
      </div>
      <n-button type="primary" size="small" @click="openEditor()">
        <template #icon><Plus :size="14" /></template>新建模板
      </n-button>
    </div>

    <n-tabs v-model:value="tab" type="segment" size="small" class="page-tabs">
      <n-tab name="templates" :tab="`提示词模板 (${prompts.length})`" />
      <n-tab name="presets" :tab="`常用参数组合 (${presets.length})`" />
      <n-tab name="history" tab="一键复用历史任务" />
    </n-tabs>

    <!-- Tab 1: 提示词模板库 -->
    <template v-if="tab === 'templates'">
      <div class="bar">
        <n-input v-model:value="search" size="small" clearable placeholder="搜索模板名称或内容…" style="width:260px" @update:value="debouncedLoadPrompts">
          <template #prefix><Search :size="14" /></template>
        </n-input>
        <div class="cat-pills">
          <button class="cat-pill" :class="{ active: !category }" @click="category = ''; loadPrompts()">全部</button>
          <button
            v-for="c in categories"
            :key="c.v"
            class="cat-pill"
            :class="{ active: category === c.v }"
            @click="category = c.v; loadPrompts()"
          >
            {{ c.v }} ({{ c.n }})
          </button>
        </div>
      </div>

      <div class="page-scroll">
        <div v-if="!prompts.length" class="empty-wrap">
          <EmptyState
            :icon="BookMarked"
            :title="search || category ? '没有匹配的模板' : '还没有提示词模板'"
            :hint="search || category ? '换个关键词，或切回「全部」分类再看。' : '把常用的画面描述存成模板，出图时可一键套用并填充变量。'"
          >
            <n-button v-if="search || category" size="small" secondary @click="search = ''; category = ''; loadPrompts()">
              清空筛选
            </n-button>
            <n-button v-else size="small" type="primary" @click="openEditor()">新建模板</n-button>
          </EmptyState>
        </div>
        <div v-else class="tpl-grid">
          <div v-for="p in prompts" :key="p.id" class="tpl-card glass-subtle">
            <div class="tpl-top">
              <div class="tpl-title-wrap">
                <b class="tpl-title" :title="p.title">{{ p.title }}</b>
                <n-tag v-if="p.category && p.category !== p.title" size="tiny" :bordered="false">{{ p.category }}</n-tag>
                <n-tag v-if="extractVars(p.content).length" size="tiny" type="info" :bordered="false">
                  {{ extractVars(p.content).length }} 变量
                </n-tag>
              </div>
              <button class="ico-btn" :class="{ fav: p.favorite }" title="收藏" @click="toggleFav(p)">
                <Star :size="14" :fill="p.favorite ? 'currentColor' : 'none'" />
              </button>
            </div>

            <div class="tpl-body line-clamp-3">{{ p.content }}</div>
            <div v-if="p.negative" class="tpl-neg line-clamp-2">负面：{{ p.negative }}</div>

            <div class="tpl-foot">
              <span class="muted-3" style="font-size: 11px">使用 {{ p.use_count || 0 }} 次</span>
              <div class="tpl-ops">
                <n-button size="tiny" type="primary" @click="useTemplate(p)">使用</n-button>
                <n-button size="tiny" secondary @click="openEditor(p)">编辑</n-button>
                <n-button size="tiny" secondary @click="openVersions(p)">版本</n-button>
                <n-button size="tiny" secondary title="复制提示词内容" @click="copy(p.content)">复制</n-button>
                <n-popconfirm @positive-click="removePrompt(p.id)">
                  <template #trigger>
                    <n-button size="tiny" quaternary type="error" title="删除模板">
                      <Trash2 :size="13" />
                    </n-button>
                  </template>
                  确定删除模板「{{ p.title }}」？
                </n-popconfirm>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Tab 2: 常用参数组合 -->
    <template v-else-if="tab === 'presets'">
      <div class="page-scroll">
        <div v-if="!presets.length" class="empty-wrap">
          <EmptyState
            :icon="SlidersHorizontal"
            title="还没有常用参数组合"
            hint="在创作页右上角「预设 → 保存当前参数为预设」，下次就能一键还原尺寸、质量与张数。"
          >
            <n-button size="small" type="primary" @click="router.push('/create')">去创作页设置</n-button>
          </EmptyState>
        </div>
        <div v-else class="tpl-grid">
          <div v-for="pr in presets" :key="pr.id" class="tpl-card glass-subtle">
            <div class="tpl-top">
              <b>{{ pr.name }}</b>
              <n-tag v-if="pr.model_id" size="tiny" type="primary" :bordered="false">
                {{ studio.modelMap.get(pr.model_id)?.name || pr.model_id }}
              </n-tag>
            </div>
            <div class="preset-kv mono">
              <span v-for="(v, k) in pr.params" :key="k" class="kv-chip">{{ k }}: {{ v }}</span>
            </div>
            <div class="tpl-foot">
              <span class="muted-3" style="font-size: 11px">{{ fmtTime(pr.created_at) }}</span>
              <div class="tpl-ops">
                <n-button size="tiny" type="primary" @click="applyPreset(pr)">带入创作</n-button>
                <n-popconfirm @positive-click="removePreset(pr.id)">
                  <template #trigger>
                    <n-button size="tiny" quaternary type="error">删除</n-button>
                  </template>
                  确定删除预设「{{ pr.name }}」？
                </n-popconfirm>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Tab 3: 一键复用历史任务 -->
    <template v-else>
      <div class="page-scroll">
        <div v-if="!historyItems.length" class="empty-wrap">
          <EmptyState
            :icon="History"
            title="还没有可复用的历史任务"
            hint="成功出图后，这里会按时间列出最近的任务参数，可一键带回创作页。"
          >
            <n-button size="small" type="primary" @click="router.push('/create')">去创作页生成</n-button>
          </EmptyState>
        </div>
        <div v-else class="history-list">
          <div v-for="h in historyItems" :key="h.key" class="hist-card glass-subtle">
            <img v-if="h.thumb" :src="h.thumb" class="hist-thumb" loading="lazy" />
            <div class="hist-main">
              <div class="hist-meta">
                <n-tag size="tiny" type="primary" :bordered="false">{{ h.model || '未知模型' }}</n-tag>
                <n-tag v-if="h.provider" size="tiny" :bordered="false">{{ studio.providerMap.get(h.provider)?.name || h.provider }}</n-tag>
                <span v-if="h.size" class="mono muted-3" style="font-size: 11px">{{ h.size }}</span>
                <span class="muted-3" style="font-size: 11px; margin-left:auto">{{ fmtTime(h.createdAt) }}</span>
              </div>
              <div class="hist-prompt line-clamp-2">{{ h.prompt }}</div>
              <div class="hist-ops">
                <n-button size="tiny" type="primary" @click="reuseHistory(h)">一键复用去创作</n-button>
                <n-button size="tiny" secondary @click="saveHistoryAsTemplate(h)">存为模板</n-button>
                <n-button size="tiny" secondary @click="copy(h.prompt)">复制提示词</n-button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- 编辑/新建模板弹窗 -->
    <n-modal v-model:show="editorShow" preset="card" :title="editForm.id ? '编辑提示词模板' : '新建提示词模板'" style="width: 600px">
      <div style="display:flex; flex-direction:column; gap:12px">
        <div style="display:grid; grid-template-columns: 1fr 160px; gap:10px">
          <n-input v-model:value="editForm.title" placeholder="模板标题" />
          <n-input v-model:value="editForm.category" placeholder="分类（如 人像/海报）" />
        </div>
        <div>
          <div class="muted" style="font-size: 12px; margin-bottom:4px">提示词内容（支持 <code v-pre>{{变量名}}</code> 语法自动生成变量表单）</div>
          <n-input v-model:value="editForm.content" type="textarea" :autosize="{ minRows: 5, maxRows: 12 }" placeholder="输入提示词…" />
        </div>
        <div v-if="extractVars(editForm.content).length" style="display:flex; gap:6px; flex-wrap:wrap; align-items:center">
          <span class="muted" style="font-size: 12px">识别到变量：</span>
          <n-tag v-for="v in extractVars(editForm.content)" :key="v" size="small" type="info">{{ v }}</n-tag>
        </div>
        <div>
          <div class="muted" style="font-size: 12px; margin-bottom:4px">负面提示词（可选）</div>
          <n-input v-model:value="editForm.negative" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" placeholder="不希望出现的元素…" />
        </div>
        <n-input v-if="editForm.id" v-model:value="editForm.versionNote" size="small" placeholder="本次版本修改备注（可选）" />
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="editorShow = false">取消</n-button>
          <n-button type="primary" @click="savePrompt">保存</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 变量替换并带入创作 -->
    <n-modal v-model:show="varShow" preset="card" :title="`变量替换 · ${activeTpl?.title || ''}`" style="width: 540px">
      <div style="display:flex; flex-direction:column; gap:10px">
        <div v-for="v in activeVars" :key="v">
          <div style="font-size: 12px; margin-bottom:4px; font-weight:600">{{ v }}</div>
          <n-input v-model:value="varMap[v]" :placeholder="`填写 ${v}`" />
        </div>
        <div>
          <div style="font-size: 12px; margin-bottom:4px" class="muted">生成结果预览</div>
          <div class="preview-box">{{ previewReplaced }}</div>
        </div>
      </div>
      <template #footer>
        <div style="display:flex; justify-content:flex-end; gap:8px">
          <n-button @click="varShow = false">取消</n-button>
          <n-button secondary @click="copy(previewReplaced)">仅复制</n-button>
          <n-button type="primary" @click="confirmUseReplaced">带入创作页</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 版本历史弹窗 -->
    <n-modal v-model:show="versionShow" preset="card" :title="`版本历史 · ${versionTarget?.title || ''}`" style="width: 640px">
      <div class="ver-list">
        <div v-for="(v, i) in versions" :key="v.id" class="ver-card glass-subtle">
          <div class="ver-head">
            <div style="display:flex; align-items:center; gap:8px">
              <n-tag size="tiny" :type="i === 0 ? 'primary' : 'default'">v{{ versions.length - i }}</n-tag>
              <span style="font-size: 12px; font-weight:600">{{ v.note || '更新' }}</span>
            </div>
            <div style="display:flex; align-items:center; gap:8px">
              <span class="muted-3" style="font-size: 11px">{{ fmtTime(v.created_at) }}</span>
              <n-button size="tiny" secondary @click="copy(v.content)">复制</n-button>
              <n-button v-if="i > 0" size="tiny" secondary type="primary" @click="restoreVersion(v)">恢复此版本</n-button>
            </div>
          </div>
          <div class="ver-content">{{ v.content }}</div>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import { BookMarked, Plus, Search, Star, Trash2, SlidersHorizontal, History } from 'lucide-vue-next';
import { get, post, patch, del, fmtTime, copyToClipboard } from '@/api';
import EmptyState from '@/components/EmptyState.vue';
import { useStudioStore } from '@/stores/studio';
import type { ImageItem, ParamPreset, PromptTemplate, PromptVersion } from '@/types';

const studio = useStudioStore();
const router = useRouter();
const msg = useMessage();

const tab = ref('templates');
const search = ref('');
const category = ref('');
const prompts = ref<PromptTemplate[]>([]);
const categories = ref<{ v: string; n: number }[]>([]);
const presets = ref<ParamPreset[]>([]);
const galleryHistory = ref<ImageItem[]>([]);

const editorShow = ref(false);
const editForm = reactive({ id: '', title: '', category: '', content: '', negative: '', versionNote: '' });

const varShow = ref(false);
const activeTpl = ref<PromptTemplate | null>(null);
const activeVars = ref<string[]>([]);
const varMap = ref<Record<string, string>>({});

const versionShow = ref(false);
const versionTarget = ref<PromptTemplate | null>(null);
const versions = ref<PromptVersion[]>([]);

function extractVars(text: string): string[] {
  const set = new Set<string>();
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) set.add(m[1].trim());
  return [...set];
}

const previewReplaced = computed(() => {
  if (!activeTpl.value) return '';
  return activeTpl.value.content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, k) => varMap.value[k.trim()] || `{{${k.trim()}}}`);
});

let searchTimer: any = null;
function debouncedLoadPrompts() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadPrompts, 200);
}

async function loadPrompts() {
  const qs = new URLSearchParams();
  if (search.value.trim()) qs.set('q', search.value.trim());
  if (category.value) qs.set('category', category.value);
  const r = await get(`/api/prompts?${qs.toString()}`);
  prompts.value = r.items || [];
  categories.value = r.categories || [];
}

async function loadPresets() {
  const r = await get('/api/presets');
  presets.value = r.items || [];
}

async function loadHistory() {
  const r = await get('/api/images');
  galleryHistory.value = (r.items || []).filter((i: ImageItem) => i.prompt).slice(0, 80);
}

/** 合并任务历史 + 历史图片（包含老项目迁移过来的带提示词图片） */
const historyItems = computed(() => {
  const list: any[] = [];
  const seen = new Set<string>();
  for (const t of studio.tasks) {
    if (!t.prompt) continue;
    const key = `task_${t.id}`;
    seen.add(t.prompt + t.modelName);
    list.push({
      key,
      prompt: t.prompt,
      negativePrompt: t.negativePrompt,
      modelId: t.modelId,
      model: t.modelName,
      provider: t.providerId,
      size: t.params?.size || '',
      params: t.params,
      refs: t.refs,
      thumb: t.images?.[0] ? `${t.images[0].thumb}?w=256` : '',
      createdAt: t.createdAt,
    });
  }
  for (const img of galleryHistory.value) {
    if (seen.has(img.prompt + img.model)) continue;
    seen.add(img.prompt + img.model);
    list.push({
      key: `img_${img.id}`,
      prompt: img.prompt,
      negativePrompt: img.negativePrompt,
      modelId: img.modelId,
      model: img.model,
      provider: img.provider,
      size: img.size,
      params: { size: img.size },
      refs: [],
      thumb: `${img.thumb}?w=256`,
      createdAt: img.createdAt,
    });
  }
  return list;
});

function openEditor(p?: PromptTemplate) {
  if (p) {
    Object.assign(editForm, { id: p.id, title: p.title, category: p.category, content: p.content, negative: p.negative, versionNote: '' });
  } else {
    Object.assign(editForm, { id: '', title: '', category: category.value || '常用', content: '', negative: '', versionNote: '' });
  }
  editorShow.value = true;
}

async function savePrompt() {
  if (!editForm.content.trim()) return msg.warning('请填写提示词内容');
  if (editForm.id) {
    await patch(`/api/prompts/${editForm.id}`, {
      title: editForm.title,
      category: editForm.category,
      content: editForm.content,
      negative: editForm.negative,
      versionNote: editForm.versionNote || '编辑更新',
    });
    msg.success('模板已更新（已记录新版本）');
  } else {
    await post('/api/prompts', {
      title: editForm.title || '未命名模板',
      category: editForm.category || '默认',
      content: editForm.content,
      negative: editForm.negative,
    });
    msg.success('模板已创建');
  }
  editorShow.value = false;
  await loadPrompts();
}

async function toggleFav(p: PromptTemplate) {
  await patch(`/api/prompts/${p.id}`, { favorite: !p.favorite });
  await loadPrompts();
}

async function removePrompt(id: string) {
  await del(`/api/prompts/${id}`);
  await loadPrompts();
  msg.success('已删除');
}

function useTemplate(p: PromptTemplate) {
  const vars = extractVars(p.content);
  if (vars.length) {
    activeTpl.value = p;
    activeVars.value = vars;
    varMap.value = Object.fromEntries(vars.map((v) => [v, '']));
    varShow.value = true;
    return;
  }
  patch(`/api/prompts/${p.id}`, { bumpUse: true }).catch(() => {});
  studio.sendToCreate({ prompt: p.content, negativePrompt: p.negative });
  router.push('/create');
  msg.success('已带入创作页');
}

function confirmUseReplaced() {
  if (!activeTpl.value) return;
  patch(`/api/prompts/${activeTpl.value.id}`, { bumpUse: true }).catch(() => {});
  studio.sendToCreate({ prompt: previewReplaced.value, negativePrompt: activeTpl.value.negative });
  varShow.value = false;
  router.push('/create');
}

async function openVersions(p: PromptTemplate) {
  versionTarget.value = p;
  const r = await get(`/api/prompts/${p.id}/versions`);
  versions.value = r.items || [];
  versionShow.value = true;
}

async function restoreVersion(v: PromptVersion) {
  if (!versionTarget.value) return;
  await patch(`/api/prompts/${versionTarget.value.id}`, {
    content: v.content,
    negative: v.negative,
    versionNote: `恢复自 ${fmtTime(v.created_at)}`,
  });
  versionShow.value = false;
  await loadPrompts();
  msg.success('已恢复该版本');
}

function applyPreset(pr: ParamPreset) {
  studio.sendToCreate({ modelId: pr.model_id, params: pr.params as any });
  router.push('/create');
  msg.success(`已载入预设「${pr.name}」`);
}

async function removePreset(id: string) {
  await del(`/api/presets/${id}`);
  await loadPresets();
}

function reuseHistory(h: any) {
  studio.sendToCreate({
    prompt: h.prompt,
    negativePrompt: h.negativePrompt,
    modelId: h.modelId,
    modelName: h.model,
    providerId: h.provider,
    params: h.params,
    refs: h.refs,
  });
  router.push('/create');
  msg.success('已一键复用历史任务参数');
}

async function saveHistoryAsTemplate(h: any) {
  await post('/api/prompts', {
    title: h.prompt.slice(0, 24),
    category: '历史收藏',
    content: h.prompt,
    negative: h.negativePrompt || '',
  });
  await loadPrompts();
  msg.success('已保存到提示词模板库');
}

function copy(text: string) {
  copyToClipboard(text).then(() => msg.success('提示词已复制'));
}

onMounted(() => {
  loadPrompts();
  loadPresets();
  loadHistory();
});
</script>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.cat-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.cat-pill {
  border: 1px solid var(--pc-border);
  background: var(--pc-surface-2);
  color: var(--pc-text-2);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 12px;
  cursor: pointer;
}

.cat-pill.active {
  border-color: var(--pc-primary);
  background: rgba(var(--pc-primary-rgb), 0.16);
  color: var(--pc-primary);
  font-weight: 600;
}

.empty-wrap {
  height: 100%;
  min-height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
  gap: 12px;
}

.tpl-card {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tpl-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.tpl-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.tpl-title {
  font-size: 14px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ico-btn {
  border: none;
  background: transparent;
  color: var(--pc-text-3);
  cursor: pointer;
  padding: 2px;
}

.ico-btn.fav {
  color: #f59e0b;
}

.tpl-body {
  font-size: 13px;
  line-height: 1.55;
  color: var(--pc-text-2);
  white-space: pre-wrap;
}

.tpl-neg {
  font-size: 12px;
  color: #fb7185;
  opacity: 0.85;
}

.tpl-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid var(--pc-border);
}

.tpl-ops {
  display: flex;
  gap: 6px;
}

.preset-kv {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.kv-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(var(--pc-primary-rgb), 0.12);
  color: var(--pc-text);
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hist-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  align-items: center;
}

.hist-thumb {
  width: 72px;
  height: 72px;
  border-radius: 8px;
  object-fit: cover;
  flex-shrink: 0;
}

.hist-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hist-meta, .hist-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.hist-prompt {
  font-size: 13px;
}

.preview-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--pc-surface-2);
  border: 1px solid var(--pc-border);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow-y: auto;
}

.ver-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 480px;
  overflow-y: auto;
}

.ver-card {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ver-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ver-content {
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  color: var(--pc-text-2);
}

.empty-box {
  padding: 48px;
  text-align: center;
}
</style>

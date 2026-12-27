import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { darkTheme, type GlobalThemeOverrides } from 'naive-ui';
import { get, put } from '@/api';
import { LatestSettingsSaver, type SettingsSaveState } from '@/settings-save';
import type {
  ThemeConfig, ProxySetting, QueueSettings, Provider, Model, Project,
  ImageFacets, TaskItem, TaskStats, HandoffDraft, ImageItem,
} from '@/types';

export type DataImportType = 'config' | 'images' | 'prompts' | 'canvases';

const DEFAULT_THEME: ThemeConfig = {
  mode: 'dark',
  primaryColor: '#6366f1',
  accentColor: '#10b981',
  surfaceOpacity: 0.88,
  bgImage: '',
  bgPreset: 'aurora',
  bgBlur: 8,
  bgOpacity: 0.32,
  radius: 12,
};

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return [99, 102, 241];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shiftHex(hex: string, delta: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v + delta)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export const BG_PRESETS = [
  { id: 'none', name: '纯净', css: 'none' },
  { id: 'aurora', name: '极光雾', css: 'radial-gradient(ellipse 80% 60% at 15% 15%, rgba(99,102,241,0.38), transparent 65%), radial-gradient(ellipse 70% 55% at 85% 80%, rgba(16,185,129,0.28), transparent 65%), radial-gradient(ellipse 60% 50% at 60% 10%, rgba(236,72,153,0.18), transparent 60%)' },
  { id: 'sunset', name: '日落暖橘', css: 'radial-gradient(ellipse 85% 65% at 20% 20%, rgba(249,115,22,0.32), transparent 65%), radial-gradient(ellipse 75% 60% at 85% 75%, rgba(236,72,153,0.26), transparent 65%)' },
  { id: 'ocean', name: '深海蓝青', css: 'radial-gradient(ellipse 85% 60% at 15% 80%, rgba(14,165,233,0.34), transparent 65%), radial-gradient(ellipse 75% 60% at 85% 20%, rgba(99,102,241,0.3), transparent 65%)' },
  { id: 'mesh', name: '点阵网格', css: 'radial-gradient(rgba(148,163,184,0.22) 1px, transparent 1px)' },
];

export const COLOR_SWATCHES = [
  { name: '靛蓝', color: '#6366f1' },
  { name: '海蓝', color: '#0ea5e9' },
  { name: '翡翠', color: '#10b981' },
  { name: '紫罗兰', color: '#8b5cf6' },
  { name: '玫瑰', color: '#f43f5e' },
  { name: '琥珀', color: '#f59e0b' },
  { name: '极光青', color: '#06b6d4' },
  { name: '暖橙', color: '#f97316' },
];

export const useStudioStore = defineStore('studio', () => {
  const ready = ref(false);
  const outDir = ref('');
  const theme = ref<ThemeConfig>({ ...DEFAULT_THEME });
  const proxy = ref<ProxySetting>({ url: '', enabled: false });
  const queue = ref<QueueSettings>({ maxConcurrency: 4, paused: false, autoRetry: 0 });
  const providers = ref<Provider[]>([]);
  const models = ref<Model[]>([]);
  const projects = ref<Project[]>([]);
  const facets = ref<ImageFacets>({ models: [], providers: [], ratios: [], tags: [], total: 0, favorites: 0, trash: 0, totalBytes: 0 });
  const tasks = ref<TaskItem[]>([]);
  const stats = ref<TaskStats>({ counts: {}, running: 0, perProvider: {}, settings: { maxConcurrency: 4, paused: false, autoRetry: 0 } });

  // 跨页面交接：图库/提示词/画布 → 创作页；图库 → 画布
  const pendingDraft = ref<HandoffDraft | null>(null);
  const pendingCanvasImages = ref<ImageItem[]>([]);

  // 监听系统暗色偏好
  const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    systemDark.value = e.matches;
  });

  const isDark = computed(() => (theme.value.mode === 'system' ? systemDark.value : theme.value.mode === 'dark'));
  const naiveTheme = computed(() => (isDark.value ? darkTheme : null));

  const themeOverrides = computed<GlobalThemeOverrides>(() => {
    const p = theme.value.primaryColor || '#6366f1';
    const r = `${theme.value.radius || 12}px`;
    const dark = isDark.value;
    const alpha = Math.max(0.45, Math.min(1, theme.value.surfaceOpacity ?? 0.88));
    const cardBg = dark ? `rgba(20, 23, 32, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;
    const modalBg = dark ? '#161a24' : '#ffffff';
    return {
      common: {
        primaryColor: p,
        primaryColorHover: shiftHex(p, dark ? 18 : -14),
        primaryColorPressed: shiftHex(p, dark ? -18 : -28),
        primaryColorSuppl: shiftHex(p, 24),
        borderRadius: r,
        borderRadiusSmall: `${Math.max(4, (theme.value.radius || 12) - 4)}px`,
        cardColor: cardBg,
        modalColor: modalBg,
        popoverColor: modalBg,
      },
      Card: {
        borderRadius: r,
      },
      Button: {
        borderRadiusMedium: `${Math.max(6, (theme.value.radius || 12) - 2)}px`,
      },
    };
  });

  /** 把 CSS 变量实时同步到 documentElement */
  function applyThemeVars() {
    const t = theme.value;
    const root = document.documentElement;
    root.classList.toggle('theme-light', !isDark.value);
    root.classList.toggle('theme-dark', isDark.value);
    const rgb = hexToRgb(t.primaryColor || '#6366f1');
    const alpha = Math.max(0.45, Math.min(1, t.surfaceOpacity ?? 0.88));
    root.style.setProperty('--pc-primary', t.primaryColor || '#6366f1');
    root.style.setProperty('--pc-primary-rgb', rgb.join(', '));
    root.style.setProperty('--pc-accent', t.accentColor || '#10b981');
    root.style.setProperty('--pc-radius', `${t.radius ?? 12}px`);
    root.style.setProperty('--pc-surface-alpha', String(alpha));
    root.style.setProperty(
      '--pc-surface',
      isDark.value ? `rgba(20, 23, 32, ${alpha})` : `rgba(255, 255, 255, ${alpha})`,
    );
    root.style.setProperty(
      '--pc-surface-2',
      isDark.value ? `rgba(28, 32, 46, ${Math.max(0.4, alpha - 0.04)})` : `rgba(244, 246, 251, ${Math.max(0.45, alpha - 0.02)})`,
    );
    // 本地缓存一份防止首屏闪烁
    try { localStorage.setItem('pixelcraft.theme.v2', JSON.stringify(t)); } catch { /* ignore */ }
  }

  // 立即读本地缓存
  try {
    const cached = JSON.parse(localStorage.getItem('pixelcraft.theme.v2') || 'null');
    if (cached && typeof cached === 'object') theme.value = { ...DEFAULT_THEME, ...cached };
  } catch { /* ignore */ }
  watch([theme, isDark], applyThemeVars, { deep: true, immediate: true });

  const themeSaveState = ref<SettingsSaveState>({ status: 'idle', error: '' });
  const themeSaver = new LatestSettingsSaver<ThemeConfig>(value => put('/api/settings/theme', { value }), state => { themeSaveState.value = state; });
  function updateTheme(patch: Partial<ThemeConfig>) {
    theme.value = { ...theme.value, ...patch };
    themeSaver.schedule({ ...theme.value });
  }
  function retryThemeSave() { themeSaver.schedule({ ...theme.value }); return themeSaver.flush(); }

  function resetTheme() {
    updateTheme({ ...DEFAULT_THEME });
  }

  const activeTaskCount = computed(() => (stats.value.counts.running || 0) + (stats.value.counts.queued || 0));

  async function bootstrap() {
    themeSaver.reset();
    const data = await get('/api/bootstrap');
    if (data.theme && Object.keys(data.theme).length) {
      theme.value = { ...DEFAULT_THEME, ...data.theme };
    }
    proxy.value = data.proxy || { url: '', enabled: false };
    queue.value = data.queue || queue.value;
    providers.value = data.providers || [];
    models.value = data.models || [];
    projects.value = data.projects || [];
    facets.value = data.facets || facets.value;
    stats.value = data.stats || stats.value;
    outDir.value = data.outDir || '';
    ready.value = true;
    await refreshTasks();
    connectEvents();
  }

  async function refreshProviders() {
    const r = await get('/api/providers');
    providers.value = r.items || [];
  }

  async function refreshModels() {
    const r = await get('/api/models');
    models.value = r.items || [];
  }

  async function refreshProjects() {
    const r = await get('/api/projects');
    projects.value = r.items || [];
  }

  async function refreshTasks() {
    const r = await get('/api/tasks?limit=200');
    tasks.value = r.items || [];
    if (r.stats) stats.value = r.stats;
  }

  async function refreshStats() {
    const r = await get('/api/health');
    if (r.queue) stats.value = r.queue;
  }

  // SSE 订阅：监听新任务、任务状态更新、新出图
  const imageListeners = new Set<(payload: { taskId: string; ids: number[]; meta: any }) => void>();
  function onImagesCreated(fn: (payload: { taskId: string; ids: number[]; meta: any }) => void) {
    imageListeners.add(fn);
    return () => imageListeners.delete(fn);
  }

  const dataImportListeners = new Set<(type: DataImportType) => void>();
  function onDataImported(fn: (type: DataImportType) => void) {
    dataImportListeners.add(fn);
    return () => dataImportListeners.delete(fn);
  }
  function notifyDataImported(type: DataImportType) {
    if (type === 'config') themeSaver.reset();
    for (const fn of dataImportListeners) fn(type);
  }

  let es: EventSource | null = null;
  function connectEvents() {
    if (es) return;
    es = new EventSource('/api/events');
    es.addEventListener('data-imported', (e: MessageEvent) => {
      try {
        const { type } = JSON.parse(e.data);
        if (!['config', 'images', 'prompts', 'canvases'].includes(type)) return;
        notifyDataImported(type);
        bootstrap().catch(() => {});
      } catch { /* ignore malformed events */ }
    });
    es.addEventListener('task', (e: MessageEvent) => {
      try {
        const t = JSON.parse(e.data) as TaskItem;
        const idx = tasks.value.findIndex((x) => x.id === t.id);
        if (idx >= 0) tasks.value[idx] = t;
        else tasks.value.unshift(t);
        recomputeCounts();
      } catch { /* ignore */ }
    });
    es.addEventListener('task-deleted', (e: MessageEvent) => {
      try {
        const { id } = JSON.parse(e.data);
        tasks.value = tasks.value.filter((x) => x.id !== id);
        recomputeCounts();
      } catch { /* ignore */ }
    });
    es.addEventListener('tasks-cleared', () => {
      refreshTasks().catch(() => {});
    });
    es.addEventListener('images', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data);
        for (const fn of imageListeners) fn(payload);
        get('/api/images/facets').then((d) => { if (d.facets) facets.value = d.facets; }).catch(() => {});
      } catch { /* ignore */ }
    });
  }

  function recomputeCounts() {
    const counts: Record<string, number> = {};
    const perProvider: Record<string, number> = {};
    for (const t of tasks.value) {
      counts[t.status] = (counts[t.status] || 0) + 1;
      if (t.status === 'running' && t.providerId) {
        perProvider[t.providerId] = (perProvider[t.providerId] || 0) + 1;
      }
    }
    stats.value = { ...stats.value, counts, running: counts.running || 0, perProvider };
  }

  function sendToCreate(draft: HandoffDraft) {
    pendingDraft.value = draft;
    for (const listener of createDraftListeners) listener();
  }
  const createDraftListeners = new Set<() => void>();
  function onCreateDraft(listener: () => void) { createDraftListeners.add(listener); return () => { createDraftListeners.delete(listener); }; }

  function consumeDraft(): HandoffDraft | null {
    const d = pendingDraft.value;
    pendingDraft.value = null;
    return d;
  }

  function sendToCanvas(imgs: ImageItem[]) {
    pendingCanvasImages.value = [...pendingCanvasImages.value, ...imgs];
  }

  function consumeCanvasImages(): ImageItem[] {
    const list = pendingCanvasImages.value;
    pendingCanvasImages.value = [];
    return list;
  }

  const providerMap = computed(() => new Map(providers.value.map((p) => [p.id, p])));
  const modelMap = computed(() => new Map(models.value.map((m) => [m.id, m])));

  return {
    ready, outDir, theme, proxy, queue, providers, models, projects, facets, tasks, stats,
    isDark, naiveTheme, themeOverrides, activeTaskCount, providerMap, modelMap,
    bootstrap, updateTheme, resetTheme, themeSaveState, retryThemeSave,
    refreshProviders, refreshModels, refreshProjects, refreshTasks, refreshStats,
    onImagesCreated, onDataImported, notifyDataImported, onCreateDraft, sendToCreate, consumeDraft, sendToCanvas, consumeCanvasImages,
  };
});

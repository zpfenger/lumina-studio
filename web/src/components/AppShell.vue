<template>
  <div class="studio-root">
    <!-- 背景图层 -->
    <div class="app-bg-layer">
      <div
        v-if="studio.theme.bgImage"
        class="app-bg-media"
        :style="{
          backgroundImage: `url(${studio.theme.bgImage})`,
          filter: `blur(${studio.theme.bgBlur}px)`,
          opacity: studio.theme.bgOpacity,
        }"
      />
      <div
        v-else-if="presetCss !== 'none'"
        class="app-bg-media"
        :style="{
          backgroundImage: presetCss,
          backgroundSize: studio.theme.bgPreset === 'mesh' ? '22px 22px' : 'cover',
          opacity: Math.min(1, studio.theme.bgOpacity + 0.35),
        }"
      />
      <div v-else class="app-bg-scrim" />
    </div>

    <!-- 左侧精简导航栏 -->
    <aside class="sidebar glass-panel" :class="{ collapsed: compactSidebar }">
      <div class="brand" @click="router.push('/create')">
        <div class="brand-mark">
          <Sparkles :size="18" />
        </div>
        <div v-if="!compactSidebar" class="brand-text">
          <div class="brand-name">Lumina</div>
          <div class="brand-sub">Image Studio</div>
        </div>
      </div>

      <nav class="nav-list">
        <router-link
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ active: route.path === item.to }"
          :title="compactSidebar ? item.label : undefined"
          :aria-label="item.label"
        >
          <component :is="item.icon" :size="18" class="nav-ico" />
          <span v-if="!compactSidebar" class="nav-label">{{ item.label }}</span>
          <span
            v-if="item.badge && item.badge() > 0"
            class="nav-badge"
            :class="{ pulse: item.to === '/tasks' && studio.stats.running > 0 }"
          >
            {{ item.badge() }}
          </span>
        </router-link>
      </nav>

      <!-- 底部仅保留「设置」与「收起导航」，外观/暗色/亮色/背景/代理全部整合进设置页 -->
      <div class="sidebar-foot">
        <router-link
          to="/settings"
          class="nav-item"
          :class="{ active: route.path === '/settings' }"
          :title="compactSidebar ? '设置' : undefined"
          aria-label="设置"
        >
          <Settings :size="18" class="nav-ico" />
          <span v-if="!compactSidebar" class="nav-label">设置</span>
        </router-link>
        <button v-if="!narrowScreen" class="foot-btn" :title="collapsed ? '展开侧栏' : '收起侧栏'" @click="collapsed = !collapsed">
          <PanelLeftOpen v-if="collapsed" :size="17" />
          <PanelLeftClose v-else :size="17" />
          <span v-if="!collapsed">收起侧栏</span>
        </button>
      </div>
    </aside>

    <!-- 主内容区 -->
    <main class="main-area">
      <div v-if="!studio.ready" class="boot-loading">
        <n-spin size="large" />
        <span class="muted">正在载入 Lumina Studio…</span>
      </div>
      <router-view v-else v-slot="{ Component }">
        <keep-alive :include="['CreateView', 'CanvasView', 'GalleryView', 'PromptsView']">
          <component :is="Component" />
        </keep-alive>
      </router-view>
    </main>

    <!-- 全局 AI 对话抽屉：悬浮入口 + 非模态右侧抽屉，跨页面保持 -->
    <AiChatDrawer />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useMessage } from 'naive-ui';
import {
  Sparkles, Wand2, Infinity as InfinityIcon, Images, BookMarked, Plug, ListChecks,
  Settings, PanelLeftClose, PanelLeftOpen,
} from 'lucide-vue-next';
import { useStudioStore, BG_PRESETS } from '@/stores/studio';
import AiChatDrawer from '@/components/AiChatDrawer.vue';

const studio = useStudioStore();
const route = useRoute();
const router = useRouter();
const msg = useMessage();

const collapsed = ref(localStorage.getItem('lumina.sidebar.collapsed') === '1');
const sidebarMedia = window.matchMedia('(max-width: 800px)');
const narrowScreen = ref(sidebarMedia.matches);
const compactSidebar = computed(() => collapsed.value || narrowScreen.value);
const updateSidebarMedia = (event: MediaQueryListEvent) => { narrowScreen.value = event.matches; };
sidebarMedia.addEventListener('change', updateSidebarMedia);
watch(collapsed, (v) => {
  try { localStorage.setItem('lumina.sidebar.collapsed', v ? '1' : '0'); } catch { /* ignore */ }
});
const presetCss = computed(() => BG_PRESETS.find((p) => p.id === studio.theme.bgPreset)?.css || 'none');

const navItems = [
  { to: '/create', label: '创作', icon: Wand2 },
  { to: '/canvas', label: '无限画布', icon: InfinityIcon },
  { to: '/gallery', label: '图片库', icon: Images, badge: () => studio.facets.total },
  { to: '/prompts', label: '提示词中心', icon: BookMarked },
  { to: '/providers', label: 'API 配置', icon: Plug },
  { to: '/tasks', label: '任务中心', icon: ListChecks, badge: () => studio.activeTaskCount },
];

let offImg: (() => void) | null = null;
onMounted(async () => {
  try {
    await studio.bootstrap();
  } catch (err: any) {
    msg.error(`初始化失败：${err.message}`);
  }
  offImg = studio.onImagesCreated(({ ids }) => {
    msg.success(`已生成 ${ids.length} 张图片并自动保存到本地 out/`);
  });
});

onUnmounted(() => {
  sidebarMedia.removeEventListener('change', updateSidebarMedia);
  offImg?.();
});
</script>

<style scoped>
.studio-root {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: flex;
  gap: 12px;
  padding: 12px;
  overflow: hidden;
  z-index: 1;
}

.sidebar {
  position: relative;
  z-index: 2;
  width: 196px;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 12px 10px;
  transition: width 0.22s ease;
}

.sidebar.collapsed {
  width: 64px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 16px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
}

.brand-mark {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--pc-primary), var(--pc-accent));
  color: #fff;
  box-shadow: 0 6px 18px -4px rgba(var(--pc-primary-rgb), 0.55);
}

.brand-name {
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.1;
}

.brand-sub {
  font-size: 11px;
  color: var(--pc-text-3);
  letter-spacing: 0.02em;
}

.nav-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: calc(var(--pc-radius) - 2px);
  color: var(--pc-text-2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.16s ease;
  white-space: nowrap;
  overflow: hidden;
}

.sidebar.collapsed .nav-item {
  justify-content: center;
  padding: 10px;
}

.nav-ico {
  flex-shrink: 0;
}

.nav-item:hover {
  background: rgba(var(--pc-primary-rgb), 0.08);
  color: var(--pc-text);
}

.nav-item.active {
  background: rgba(var(--pc-primary-rgb), 0.15);
  color: var(--pc-primary);
  font-weight: 600;
}

.nav-badge {
  margin-left: auto;
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(var(--pc-primary-rgb), 0.15);
  color: var(--pc-primary);
  font-weight: 600;
}

.sidebar.collapsed .nav-badge {
  position: absolute;
  top: 4px;
  right: 4px;
  padding: 0 4px;
  font-size: 11px;
}

.nav-badge.pulse {
  background: var(--pc-primary);
  color: #fff;
  animation: pulse 1.8s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}

.sidebar-foot {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--pc-border);
}

.foot-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: none;
  border-radius: calc(var(--pc-radius) - 2px);
  background: transparent;
  color: var(--pc-text-2);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.16s ease;
  white-space: nowrap;
}

.sidebar.collapsed .foot-btn {
  justify-content: center;
  padding: 8px;
}

.foot-btn:hover {
  background: rgba(var(--pc-primary-rgb), 0.08);
  color: var(--pc-text);
}

.main-area {
  position: relative;
  z-index: 2;
  flex: 1;
  min-width: 0;
  height: 100%;
  border-radius: var(--pc-radius);
  overflow: hidden;
}

.boot-loading {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
@media (max-width: 600px) {
  .studio-root { padding: 6px; gap: 6px; }
  .sidebar.collapsed { width: 46px; padding: 10px 4px; }
  .sidebar.collapsed .brand { padding: 4px 0 16px; justify-content: center; }
  .sidebar.collapsed .nav-item { padding: 10px 7px; }
}
</style>

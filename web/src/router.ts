import { createRouter, createWebHistory } from 'vue-router';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/create' },
    { path: '/create', name: 'create', component: () => import('@/views/CreateView.vue'), meta: { title: '创作' } },
    { path: '/canvas', name: 'canvas', component: () => import('@/views/CanvasView.vue'), meta: { title: '无限画布' } },
    { path: '/gallery', name: 'gallery', component: () => import('@/views/GalleryView.vue'), meta: { title: '图片库' } },
    { path: '/prompts', name: 'prompts', component: () => import('@/views/PromptsView.vue'), meta: { title: '提示词管理' } },
    { path: '/providers', name: 'providers', component: () => import('@/views/ProvidersView.vue'), meta: { title: 'API 配置' } },
    { path: '/tasks', name: 'tasks', component: () => import('@/views/TasksView.vue'), meta: { title: '任务中心' } },
    { path: '/settings', name: 'settings', component: () => import('@/views/SettingsView.vue'), meta: { title: '设置' } },
  ],
});

/** 前端重建后旧标签页仍缓存着旧 chunk hash 时，自动刷新一次直达目标路由，不再“点不动” */
function reloadOnStaleChunk(targetPath?: string) {
  const key = 'lumina.chunk.reload';
  const target = targetPath || window.location.pathname + window.location.search;
  const last = sessionStorage.getItem(key);
  const now = Date.now();
  if (last) {
    const [ts, path] = last.split('|');
    if (path === target && now - Number(ts) < 10_000) return;
  }
  sessionStorage.setItem(key, `${now}|${target}`);
  window.location.assign(target);
}

router.onError((err, to) => {
  const msg = String((err as any)?.message || err || '');
  if (/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)) {
    reloadOnStaleChunk(to?.fullPath);
  }
});

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (e) => {
    e.preventDefault();
    reloadOnStaleChunk();
  });
}

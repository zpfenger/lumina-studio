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

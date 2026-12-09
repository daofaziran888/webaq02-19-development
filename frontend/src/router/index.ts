import { createRouter, createWebHistory } from 'vue-router'

// 首屏只加载运营概览，工作台视图与全部业务领域逻辑按需异步加载。
const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'overview',
      component: () => import('@/views/Overview.vue'),
    },
    {
      path: '/:moduleKey',
      name: 'module',
      component: () => import('@/views/WorkbenchView.vue'),
      props: true,
    },
  ],
})

export default router

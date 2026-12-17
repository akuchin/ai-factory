import { api } from './api';
import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  return createRouter({
    history,
    routes: [
      { path: '/', component: () => import('./views/BoardView.vue'), meta: { title: 'Board' } },
      {
        path: '/tasks/:id',
        component: () => import('./views/TaskView.vue'),
        props: (r) => ({ id: Number(r.params.id) }),
        meta: { title: 'Task' },
      },
      { path: '/runners', component: () => import('./views/RunnersView.vue'), meta: { title: 'Runners' } },
      {
        path: '/repositories',
        component: () => import('./views/RepositoriesView.vue'),
        meta: { title: 'Repositories' },
      },
      { path: '/login', component: () => import('./views/LoginView.vue'), meta: { title: 'Log in', public: true } },
      { path: '/reports', component: () => import('./views/ReportsView.vue'), meta: { title: 'Reports' } },
      {
        path: '/tokens',
        component: () => import('./views/TokensView.vue'),
        meta: { title: 'API tokens' },
        beforeEnter: async () => ((await api.me()).mode === 'oidc' ? true : '/'),
      },
      { path: '/profile', component: () => import('./views/ProfileView.vue'), meta: { title: 'Profile' } },
      { path: '/settings', component: () => import('./views/SettingsView.vue'), meta: { title: 'Settings' } },
      { path: '/settings/tools', component: () => import('./views/ToolsView.vue'), meta: { title: 'Settings' } },
    ],
  });
}

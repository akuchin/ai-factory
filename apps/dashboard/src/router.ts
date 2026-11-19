import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';
import BoardView from './views/BoardView.vue';
import TaskView from './views/TaskView.vue';
import RunnersView from './views/RunnersView.vue';
import RepositoriesView from './views/RepositoriesView.vue';
import LoginView from './views/LoginView.vue';
import ReportsView from './views/ReportsView.vue';
import SettingsView from './views/SettingsView.vue';

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  return createRouter({
    history,
    routes: [
      { path: '/', component: BoardView, meta: { title: 'Board' } },
      { path: '/tasks/:id', component: TaskView, props: (r) => ({ id: Number(r.params.id) }), meta: { title: 'Task' } },
      { path: '/runners', component: RunnersView, meta: { title: 'Runners' } },
      { path: '/repositories', component: RepositoriesView, meta: { title: 'Repositories' } },
      { path: '/login', component: LoginView, meta: { title: 'Log in', public: true } },
      { path: '/reports', component: ReportsView, meta: { title: 'Reports' } },
      { path: '/settings', component: SettingsView, meta: { title: 'Settings' } },
    ],
  });
}

import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import BoardView from './views/BoardView.vue';
import TaskView from './views/TaskView.vue';
import RunnersView from './views/RunnersView.vue';
import RepositoriesView from './views/RepositoriesView.vue';
import ReportsView from './views/ReportsView.vue';
import './style.css';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: BoardView, meta: { title: 'Board' } },
    { path: '/tasks/:id', component: TaskView, props: (r) => ({ id: Number(r.params.id) }), meta: { title: 'Task' } },
    { path: '/runners', component: RunnersView, meta: { title: 'Runners' } },
    { path: '/repositories', component: RepositoriesView, meta: { title: 'Repositories' } },
    { path: '/reports', component: ReportsView, meta: { title: 'Reports' } },
  ],
});

router.afterEach((to) => {
  document.title = `${String(to.meta.title ?? '')} · AI Factory`;
});

createApp(App).use(router).mount('#app');

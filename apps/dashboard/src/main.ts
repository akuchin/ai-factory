import { createApp } from 'vue';
import App from './App.vue';
import { createAppRouter } from './router';
import './style.css';
import { initTheme } from './theme';

initTheme();

const router = createAppRouter();
const app = createApp(App).use(router);
router.afterEach((to) => {
  document.title = `${String(to.meta.title ?? '')} · AI Factory`;
});

// Mount after the first navigation: App.vue reads route.meta.public, which is empty before it.
router.isReady().then(() => app.mount('#app'));

import { createApp } from 'vue';
import ui from '@nuxt/ui/vue-plugin';
import App from './App.vue';
import { createAppRouter } from './router';
import './style.css';

const router = createAppRouter();
const app = createApp(App).use(router).use(ui);
router.afterEach((to) => {
  document.title = `${String(to.meta.title ?? '')} · AI Factory`;
});

router.isReady().then(() => app.mount('#app'));

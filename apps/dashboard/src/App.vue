<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { uiConfig } from './api';
import { ChartColumn, GitBranch, LayoutDashboard, Moon, Server, Sun } from '@lucide/vue';
import UserMenu from './components/UserMenu.vue';
import { currentMe as me, useMe } from './composables/useMe';
import { theme, toggleTheme } from './theme';

const route = useRoute();
const temporalUi = ref<string | null>(null);

// main.ts mounts the app after the first navigation, so meta is set here. The login page must not call the API.
watch(
  () => route.meta.public,
  async (isPublic) => {
    if (isPublic) return;
    useMe();
    temporalUi.value = (await uiConfig()).temporalUiUrl;
  },
  { immediate: true },
);
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">
      <img class="brand-mark" src="/favicon.svg" alt="">
      AI Factory
    </RouterLink>
    <nav v-if="!route.meta.public">
      <RouterLink to="/" exact-active-class="active"><LayoutDashboard :size="16" />Board</RouterLink>
      <RouterLink to="/runners" active-class="active"><Server :size="16" />Runners</RouterLink>
      <RouterLink to="/repositories" active-class="active"><GitBranch :size="16" />Repositories</RouterLink>
      <RouterLink to="/reports" active-class="active"><ChartColumn :size="16" />Reports</RouterLink>
    </nav>
    <div class="topbar-end">
      <UserMenu v-if="!route.meta.public" :me="me" :temporal-ui="temporalUi" />
      <button
        class="theme-btn"
        type="button"
        :title="theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'"
        :aria-label="theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'"
        @click="toggleTheme"
      >
        <Moon v-if="theme === 'dark'" :size="20" />
        <Sun v-else :size="20" />
      </button>
    </div>
  </header>
  <main class="page">
    <RouterView />
  </main>
</template>

<style scoped>
.topbar-end {
  margin-left: auto;
  display: flex;
  gap: 8px;
  align-items: center;
}
.topbar nav a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
}
.theme-btn:hover {
  background: var(--surface-2);
}
</style>

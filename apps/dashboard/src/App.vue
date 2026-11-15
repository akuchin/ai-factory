<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { uiConfig } from './api';

const temporalUi = ref<string | null>(null);
onMounted(async () => {
  temporalUi.value = (await uiConfig()).temporalUiUrl;
});
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">
      <span class="brand-mark" aria-hidden="true"></span>
      AI Factory
    </RouterLink>
    <nav>
      <RouterLink to="/" exact-active-class="active">Board</RouterLink>
      <RouterLink to="/runners" active-class="active">Runners</RouterLink>
      <RouterLink to="/repositories" active-class="active">Repositories</RouterLink>
      <RouterLink to="/reports" active-class="active">Reports</RouterLink>
      <a v-if="temporalUi" :href="temporalUi" target="_blank" rel="noopener" class="external">Temporal ↗</a>
    </nav>
  </header>
  <main class="page">
    <RouterView />
  </main>
</template>

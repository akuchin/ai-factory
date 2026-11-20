<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, uiConfig } from './api';
import { currentMe as me, useMe } from './composables/useMe';
import { isAdmin } from './auth';
import { errorText } from './format';

const route = useRoute();
const temporalUi = ref<string | null>(null);
const logoutError = ref<string | null>(null);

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

async function logout() {
  try {
    await api.logout();
    location.assign('/login?loggedOut=1');
  } catch (e) {
    logoutError.value = errorText(e);
  }
}
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">
      <img class="brand-mark" src="/favicon.svg" alt="" />
      AI Factory
    </RouterLink>
    <nav v-if="!route.meta.public">
      <RouterLink to="/" exact-active-class="active">Board</RouterLink>
      <RouterLink to="/runners" active-class="active">Runners</RouterLink>
      <RouterLink to="/repositories" active-class="active">Repositories</RouterLink>
      <RouterLink to="/reports" active-class="active">Reports</RouterLink>
      <RouterLink v-if="isAdmin(me)" to="/settings" active-class="active">Settings</RouterLink>
      <a v-if="temporalUi" :href="temporalUi" target="_blank" rel="noopener" class="external">Temporal ↗</a>
    </nav>
    <div v-if="!route.meta.public && me?.mode === 'oidc' && me.user" class="user">
      <span :title="me.user.email ?? undefined">{{ me.user.name }}</span>
      <button class="small-btn" :title="logoutError ?? undefined" @click="logout">Log out</button>
    </div>
  </header>
  <main class="page">
    <RouterView />
  </main>
</template>

<style scoped>
.user {
  margin-left: auto;
  display: flex;
  gap: 8px;
  align-items: center;
}
</style>

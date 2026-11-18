<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { loginTarget, safePath } from '../auth';
import { errorText } from '../format';

const route = useRoute();
const returnTo = safePath(route.query.returnTo);
const loggedOut = route.query.loggedOut === '1';
const providers = ref<{ id: string; name: string }[] | null>(null);
const error = ref<string | null>(null);

const href = (id: string) => `/api/auth/login/${encodeURIComponent(id)}?returnTo=${encodeURIComponent(returnTo)}`;

onMounted(async () => {
  try {
    providers.value = await api.providers();
  } catch (e) {
    error.value = errorText(e);
    return;
  }
  if (providers.value.length === 1 && !loggedOut) location.assign(loginTarget(providers.value, returnTo) as string);
});
</script>

<template>
  <section class="card">
    <h1>Log in to AI Factory</h1>
    <p v-if="loggedOut" class="sub">You logged out.</p>
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="providers">
      <p v-if="providers.length === 0">The factory has no login. <RouterLink to="/">Open the board.</RouterLink></p>
      <div v-else class="actions">
        <a v-for="p in providers" :key="p.id" :href="href(p.id)" class="button primary">{{ p.name }}</a>
      </div>
    </template>
  </section>
</template>

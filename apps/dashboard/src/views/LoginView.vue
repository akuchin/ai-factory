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
  <UCard class="mx-auto mt-12 max-w-md" :ui="{ body: 'flex flex-col gap-3' }">
    <h1 class="text-xl font-semibold">Log in to AI Factory</h1>
    <p v-if="loggedOut" class="text-muted">You logged out.</p>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <template v-else-if="providers">
      <p v-if="providers.length === 0">
        The factory has no login. <RouterLink to="/" class="text-primary hover:underline">Open the board.</RouterLink>
      </p>
      <div v-else class="flex flex-wrap gap-2">
        <UButton
          v-for="p in providers"
          :key="p.id"
          :href="href(p.id)"
          external
          :label="p.name"
          icon="i-lucide-log-in"
        />
      </div>
    </template>
  </UCard>
</template>

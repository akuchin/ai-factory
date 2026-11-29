<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { InstallationListDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import type { Access, AccessMode } from '../../repositories';

const props = defineProps<{ apps: string[] }>();
const access = defineModel<Access>('access', { required: true });
const repos = defineModel<string[]>('repos', { required: true });
const mode = defineModel<AccessMode>('mode', { required: true });

const { busy, error, run } = useAsyncAction();
const list = ref<InstallationListDto | null>(null);
const tokenRepo = ref(repos.value[0] ?? '');

const appItems = computed(() => props.apps.map((a) => ({ label: a, value: a })));

watch(tokenRepo, (v) => {
  if (mode.value === 'token') repos.value = v.trim() ? [v.trim()] : [];
});

watch(
  () => access.value.app,
  (app) => {
    list.value = null;
    if (mode.value !== 'app' || !app) return;
    void run(async () => {
      list.value = await api.installations(app);
    });
  },
  { immediate: true },
);

function choose(next: 'app' | 'token') {
  mode.value = next;
  repos.value = next === 'token' && tokenRepo.value.trim() ? [tokenRepo.value.trim()] : [];
  access.value = next === 'app' ? { app: props.apps[0] } : { tokenEnv: '' };
}

function toggle(repo: string, on: boolean) {
  repos.value = on ? [...repos.value, repo] : repos.value.filter((r) => r !== repo);
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex gap-2">
      <UButton
        :variant="mode === 'app' ? 'solid' : 'outline'"
        color="neutral"
        :disabled="apps.length === 0"
        label="GitHub App"
        @click="choose('app')"
      />
      <UButton
        :variant="mode === 'token' ? 'solid' : 'outline'"
        color="neutral"
        label="Token"
        @click="choose('token')"
      />
    </div>
    <p v-if="apps.length === 0" class="text-muted">No App in <code>github.apps</code>. Use a token.</p>
    <template v-if="mode === 'app'">
      <UFormField label="GitHub App">
        <USelect
          :model-value="access.app"
          :items="appItems"
          class="w-64"
          @update:model-value="(v: string) => (access = { app: v })"
        />
      </UFormField>
      <UAlert v-if="error" color="error" variant="subtle" :title="error" />
      <p v-if="busy" class="text-muted">Loading the installations…</p>
      <div v-for="i in list?.installations ?? []" :key="i.id" class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-baseline gap-3">
          <h3 class="font-semibold">{{ i.account }}</h3>
          <a :href="i.settingsUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
            >Add a repository to the App on GitHub</a
          >
        </div>
        <p v-if="i.repositories.length === 0" class="text-muted">No repository that is not in the file.</p>
        <UCheckbox
          v-for="r in i.repositories"
          :key="r.repo"
          :model-value="repos.includes(r.repo)"
          :label="r.repo + (r.private ? ' (private)' : '')"
          @update:model-value="(v: boolean | 'indeterminate') => toggle(r.repo, v === true)"
        />
      </div>
    </template>
    <template v-else>
      <UFormField label="Name of the environment variable with the token (tokenEnv)">
        <UInput
          :model-value="access.tokenEnv ?? ''"
          class="w-80"
          placeholder="MY_REPO_GITHUB_TOKEN"
          @update:model-value="(v: string) => (access = { tokenEnv: v.trim() })"
        />
      </UFormField>
      <UFormField label="Repository (owner/name)">
        <UInput v-model="tokenRepo" class="w-80" placeholder="owner/name" />
      </UFormField>
      <p class="text-xs text-muted">Write the name of the variable, not the token.</p>
    </template>
  </div>
</template>

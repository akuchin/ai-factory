<script setup lang="ts">
import { computed, ref } from 'vue';
import type { RepositoryDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import RemovedReposAlert from './RemovedReposAlert.vue';
import RepositoriesField from './RepositoriesField.vue';
import { splitRepos } from './token-repos';

const props = defineProps<{
  id: string;
  name: string;
  repos: string[];
  options: RepositoryDto[];
}>();
const emit = defineEmits<{ close: []; saved: [] }>();

const title = ref(props.name);
const { available, unavailable } = splitRepos(props.repos, props.options);
const selected = ref<string[]>(available);
const { busy, error, run } = useAsyncAction();
const invalid = computed(() => title.value.trim() === '' || selected.value.length === 0);

async function submit() {
  const ok = await run(async () => {
    await api.updateApiToken(props.id, { name: title.value.trim(), repos: selected.value });
  });
  if (ok) emit('saved');
}
</script>

<template>
  <UModal :open="true" :title="`Edit ${name}`" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <div class="flex flex-col gap-4">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <p>The token value and the expiry stay the same.</p>
        <UFormField label="Name" required>
          <UInput v-model="title" class="w-full" :maxlength="100" />
        </UFormField>
        <RemovedReposAlert :repos="unavailable" action="save" />
        <RepositoriesField v-model="selected" :options="options" />
      </div>
    </template>
    <template #footer>
      <UButton label="Cancel" color="neutral" variant="subtle" @click="emit('close')" />
      <UButton label="Save" :loading="busy" :disabled="busy || invalid" @click="submit" />
    </template>
  </UModal>
</template>

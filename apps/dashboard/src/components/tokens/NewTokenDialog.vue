<script setup lang="ts">
import { computed, ref } from 'vue';
import type { NewApiTokenDto, RepositoryDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';

const props = defineProps<{ dayChoices: number[]; repos: RepositoryDto[] }>();
const emit = defineEmits<{ close: []; made: [NewApiTokenDto] }>();

const name = ref('');
const days = ref(props.dayChoices[0] ?? 7);
const selected = ref<string[]>([]);
const { busy, error, run } = useAsyncAction();
const options = computed(() => props.dayChoices.map((d) => ({ label: `${d} days`, value: d })));
const ready = computed(() => name.value.trim() !== '' && selected.value.length > 0);

async function submit() {
  let made: NewApiTokenDto | null = null;
  const ok = await run(async () => {
    made = await api.createApiToken({ name: name.value.trim(), days: days.value, repos: selected.value });
  });
  if (ok && made) emit('made', made);
}
</script>

<template>
  <UModal :open="true" title="New API token" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <div class="flex flex-col gap-4">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <UFormField label="Name" required>
          <UInput v-model="name" class="w-full" maxlength="100" placeholder="MCP server" />
        </UFormField>
        <UFormField label="Expires">
          <USelect v-model="days" :items="options" class="w-full" />
        </UFormField>
        <UFormField label="Repositories" required help="The token reads only these repositories.">
          <USelectMenu
            v-model="selected"
            multiple
            value-key="repo"
            label-key="repo"
            :items="repos"
            class="w-full"
            placeholder="Select repositories"
          />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <UButton label="Cancel" color="neutral" variant="subtle" @click="emit('close')" />
      <UButton label="Make token" :disabled="!ready || busy" :loading="busy" @click="submit" />
    </template>
  </UModal>
</template>

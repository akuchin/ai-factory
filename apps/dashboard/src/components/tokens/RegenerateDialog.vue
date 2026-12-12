<script setup lang="ts">
import { computed, ref } from 'vue';
import type { NewApiTokenDto, RepositoryDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { lifetimeDays, lifetimeItems } from './lifetime';

const props = defineProps<{
  id: string;
  name: string;
  dayChoices: number[];
  neverExpires: boolean;
  repos: string[];
  options: RepositoryDto[];
}>();
const emit = defineEmits<{ close: []; made: [NewApiTokenDto] }>();

const items = computed(() => lifetimeItems(props.dayChoices, props.neverExpires));
const days = ref(items.value[0]?.value ?? '7');
const selected = ref<string[]>([...props.repos]);
const { busy, error, run } = useAsyncAction();

async function submit() {
  let made: NewApiTokenDto | null = null;
  const ok = await run(async () => {
    made = await api.regenerateApiToken(props.id, { days: lifetimeDays(days.value), repos: selected.value });
  });
  if (ok && made) emit('made', made);
}
</script>

<template>
  <UModal :open="true" :title="`Regenerate ${name}`" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <div class="flex flex-col gap-4">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <p>The old token stops at once. The tool needs the new token.</p>
        <UFormField label="Expires">
          <USelect v-model="days" :items="items" class="w-full" />
        </UFormField>
        <UFormField label="Repositories" required help="The token reads only these repositories.">
          <USelectMenu
            v-model="selected"
            multiple
            value-key="repo"
            label-key="repo"
            :items="options"
            class="w-full"
            placeholder="Select repositories"
          />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <UButton label="Cancel" color="neutral" variant="subtle" @click="emit('close')" />
      <UButton label="Regenerate" :loading="busy" :disabled="busy || selected.length === 0" @click="submit" />
    </template>
  </UModal>
</template>

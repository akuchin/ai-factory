<script setup lang="ts">
import { computed, ref } from 'vue';
import type { NewApiTokenDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';

const props = defineProps<{ id: string; name: string; dayChoices: number[] }>();
const emit = defineEmits<{ close: []; made: [NewApiTokenDto] }>();

const days = ref(props.dayChoices[0] ?? 7);
const { busy, error, run } = useAsyncAction();
const options = computed(() => props.dayChoices.map((d) => ({ label: `${d} days`, value: d })));

async function submit() {
  let made: NewApiTokenDto | null = null;
  const ok = await run(async () => {
    made = await api.regenerateApiToken(props.id, days.value);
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
          <USelect v-model="days" :items="options" class="w-full" />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <UButton label="Cancel" color="neutral" variant="subtle" @click="emit('close')" />
      <UButton label="Regenerate" :loading="busy" :disabled="busy" @click="submit" />
    </template>
  </UModal>
</template>

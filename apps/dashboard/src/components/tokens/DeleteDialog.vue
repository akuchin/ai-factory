<script setup lang="ts">
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';

const props = defineProps<{ id: string; name: string }>();
const emit = defineEmits<{ close: []; deleted: [] }>();
const { busy, error, run } = useAsyncAction();

async function submit() {
  if (await run(() => api.deleteApiToken(props.id))) emit('deleted');
}
</script>

<template>
  <UModal :open="true" :title="`Delete ${name}`" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-3" />
      <p>The token stops at once. This cannot be undone.</p>
    </template>
    <template #footer>
      <UButton label="Cancel" color="neutral" variant="subtle" @click="emit('close')" />
      <UButton label="Delete" color="error" :loading="busy" :disabled="busy" @click="submit" />
    </template>
  </UModal>
</template>

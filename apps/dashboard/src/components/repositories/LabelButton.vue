<script setup lang="ts">
import { computed } from 'vue';
import type { RepoCheck } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { labelShown, WRITE_OFF_REASON } from '../../repositories';

const props = defineProps<{ checks: RepoCheck[]; write: boolean; item: object }>();
const emit = defineEmits<{ created: [] }>();

const { busy, error, run } = useAsyncAction();
const shown = computed(() => labelShown(props.checks));

const create = async () => {
  if (await run(() => api.createLabel(props.item))) emit('created');
};
</script>

<template>
  <span v-if="shown" class="inline-flex flex-wrap items-center gap-2">
    <UButton
      size="xs"
      color="neutral"
      variant="outline"
      :disabled="!write || busy"
      :loading="busy"
      label="Create label"
      @click="create"
    />
    <span v-if="!write" class="text-xs text-muted">{{ WRITE_OFF_REASON }}</span>
    <span v-if="error" class="text-xs text-error">{{ error }}</span>
  </span>
</template>

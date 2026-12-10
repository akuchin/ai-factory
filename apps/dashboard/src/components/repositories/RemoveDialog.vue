<script setup lang="ts">
import { api } from '../../api';
import PreviewPanel from './PreviewPanel.vue';

const props = defineProps<{ repo: string; reload: () => Promise<void>; readOnly: boolean }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const load = () => api.repositoryPreview({ op: 'remove', items: [props.repo] });
</script>

<template>
  <UModal
    :open="true"
    :title="`Remove ${repo}`"
    :ui="{ content: 'sm:max-w-3xl' }"
    @update:open="(open: boolean) => !open && emit('close')"
  >
    <template #body>
      <PreviewPanel :load="load" :reload="reload" :read-only="readOnly" save-label="Remove" @saved="emit('saved')" />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { RepositoryDto } from '@ai-factory/shared';

defineProps<{ options: RepositoryDto[] }>();
const selected = defineModel<string[]>({ required: true });
</script>

<template>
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
</template>

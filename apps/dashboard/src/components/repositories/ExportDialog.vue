<script setup lang="ts">
import { ref } from 'vue';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { useChoice } from '../../composables/useChoice';

const props = defineProps<{ all: string[]; selected?: string[] }>();
const emit = defineEmits<{ close: [] }>();

const { busy, error, run } = useAsyncAction();
const chosen = ref<string[]>(props.selected ?? [...props.all]);
const mode = useChoice(['written', 'resolved'], 'written');
const modes = [
  { label: 'As written', value: 'written' },
  { label: 'Resolved', value: 'resolved' },
];
const copied = ref(false);

const toggle = (repo: string, on: boolean) => {
  chosen.value = on ? [...chosen.value, repo] : chosen.value.filter((r) => r !== repo);
};

const fetchText = async () => (await api.exportRepositories(mode.value, chosen.value)).text;

const copy = () =>
  run(async () => {
    await navigator.clipboard.writeText(await fetchText());
    copied.value = true;
  });

const download = () =>
  run(async () => {
    const url = URL.createObjectURL(new Blob([await fetchText()], { type: 'text/yaml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'repositories.yaml';
    link.click();
    URL.revokeObjectURL(url);
  });
</script>

<template>
  <UModal :open="true" title="Export repositories" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <div class="flex flex-col gap-3">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <UCheckbox
          v-for="r in all"
          :key="r"
          :model-value="chosen.includes(r)"
          :label="r"
          @update:model-value="(v: boolean | 'indeterminate') => toggle(r, v === true)"
        />
        <URadioGroup v-model="mode" :items="modes" orientation="horizontal" />
        <p v-if="copied" class="text-success">Copied.</p>
      </div>
    </template>
    <template #footer>
      <UButton :disabled="busy || chosen.length === 0" color="neutral" variant="outline" label="Copy" @click="copy" />
      <UButton :disabled="busy || chosen.length === 0" label="Download" @click="download" />
    </template>
  </UModal>
</template>

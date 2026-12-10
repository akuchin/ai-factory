<script setup lang="ts">
import { computed, ref } from 'vue';
import type { RepositoryImportRowDto, RepositoryPreviewDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import {
  appendItems,
  combinedPatch,
  type ImportAction,
  type ImportChoice,
  importActions,
  importPlan,
} from '../../repositories';
import { errorLines } from '../../settings';
import DiffView from '../DiffView.vue';
import PreviewPanel from './PreviewPanel.vue';

const props = defineProps<{ fileText: string; reload: () => Promise<void>; readOnly: boolean }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const { busy, error, run } = useAsyncAction();
const text = ref('');
const rows = ref<RepositoryImportRowDto[]>([]);
const choices = ref<Record<string, ImportChoice>>({});
const previewing = ref(false);
const readText = ref('');

const chosenCount = computed(() => Object.values(choices.value).filter((c) => c.action !== 'skip').length);

const readFile = async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) text.value = await file.text();
};

const read = () =>
  run(async () => {
    const answer = await api.importRepositories(text.value);
    rows.value = answer.rows;
    choices.value = importActions(answer.rows);
    readText.value = text.value;
  });

const setAction = (repo: string, action: ImportAction) => {
  const c = choices.value[repo];
  if (c) choices.value = { ...choices.value, [repo]: { ...c, action } };
};

async function load(): Promise<RepositoryPreviewDto> {
  const actions = Object.fromEntries(Object.entries(choices.value).map(([k, v]) => [k, v.action]));
  const plan = importPlan(readText.value, actions);
  const replaced = plan.replace.length > 0 ? await api.repositoryPreview({ op: 'replace', items: plan.replace }) : null;
  const added = plan.add.length > 0 ? await api.repositoryPreview({ op: 'add', items: plan.add }) : null;
  if (replaced && !added) return replaced;
  if (added && !replaced) return added;
  if (!replaced || !added || replaced.text === null || added.text === null) {
    throw new Error('The import cannot be previewed.');
  }
  const text = appendItems(replaced.text, plan.add);
  const checked = await api.validateSettings(text);
  return { ...checked, text, hash: replaced.hash, diff: combinedPatch(props.fileText, text), refused: null };
}
</script>

<template>
  <UModal
    :open="true"
    title="Import repositories"
    :ui="{ content: 'sm:max-w-3xl', footer: 'justify-between' }"
    @update:open="(open: boolean) => !open && emit('close')"
  >
    <template #body>
      <PreviewPanel
        v-if="previewing"
        :load="load"
        :reload="reload"
        :read-only="readOnly"
        save-label="Save"
        @saved="emit('saved')"
      />
      <div v-else class="flex flex-col gap-3">
        <UAlert v-if="error" color="error" variant="subtle" :title="error" />
        <UTextarea
          v-model="text"
          :rows="8"
          class="w-full font-mono"
          placeholder="repositories:&#10;  - repo: owner/name"
        />
        <input type="file" accept=".yaml,.yml" @change="readFile">
        <div>
          <UButton :disabled="busy || text.trim() === ''" :loading="busy" label="Read" @click="read" />
        </div>
        <table v-if="rows.length" class="w-full text-left">
          <thead>
            <tr class="text-muted">
              <th>Repository</th>
              <th>State</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="r in rows" :key="r.repo">
              <tr>
                <td class="pr-3 align-top">{{ r.repo }}</td>
                <td class="pr-3 align-top">{{ r.state }}</td>
                <td class="align-top">
                  <USelect
                    v-if="choices[r.repo]?.editable"
                    :model-value="choices[r.repo]?.action"
                    :items="choices[r.repo]?.allowed"
                    @update:model-value="(v: ImportAction) => setAction(r.repo, v)"
                  />
                  <span v-else class="text-muted">skip</span>
                </td>
              </tr>
              <tr v-if="r.state === 'changed' && r.diff">
                <td colspan="3"><DiffView :patch="r.diff" /></td>
              </tr>
              <tr v-if="r.state === 'error'">
                <td colspan="3" class="text-error">{{ errorLines(r.errors ?? []).join('; ') }}</td>
              </tr>
              <tr v-if="r.missingEnv?.length">
                <td colspan="3">Variables not set: <code v-for="k in r.missingEnv" :key="k">{{ k }} </code></td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" label="Cancel" @click="emit('close')" />
      <UButton v-if="!previewing" :disabled="chosenCount === 0" label="Preview" @click="previewing = true" />
      <UButton v-else color="neutral" variant="outline" label="Back" @click="previewing = false" />
    </template>
  </UModal>
</template>

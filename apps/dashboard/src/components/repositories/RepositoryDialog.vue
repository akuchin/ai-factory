<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '../../api';
import {
  type Access,
  type AccessMode,
  type FactoryFacts,
  initialAccess,
  type Item,
  itemsFor,
} from '../../repositories';
import AccessStep from './AccessStep.vue';
import ChecksStep from './ChecksStep.vue';
import FieldsStep from './FieldsStep.vue';
import PreviewPanel from './PreviewPanel.vue';

export type DialogMode = 'add' | 'edit' | 'duplicate';

const props = defineProps<{
  mode: DialogMode;
  facts: FactoryFacts;
  agents: string[];
  runnerLabels: string[];
  schema: Record<string, unknown> | null;
  readOnly: boolean;
  item?: Item;
  reload: () => Promise<void>;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();

const STEPS = ['Access', 'Checks', 'Fields', 'Preview'];

const source = props.item ?? {};
const { repo: sourceRepo, app: _app, tokenEnv: _tokenEnv, ...sourceFields } = source;
const editing = props.mode === 'edit';

const step = ref(editing ? 3 : 1);
const initial = initialAccess(source, props.facts.apps);
const accessMode = ref<AccessMode>(initial.mode);
const access = ref<Access>(initial.access);
const repos = ref<string[]>(editing && typeof sourceRepo === 'string' ? [sourceRepo] : []);
const fields = ref<Item>(sourceFields);
const yamlError = ref<string | null>(null);

const items = computed(() => itemsFor(repos.value, access.value, fields.value));
const credentialOk = computed(() => Boolean(access.value.app || access.value.tokenEnv));
const canNext = computed(() => {
  if (step.value === 1) return repos.value.length > 0 && credentialOk.value;
  if (step.value === 3) return yamlError.value === null;
  return true;
});

const first = editing ? 3 : 1;
const visible = computed(() => (editing ? [3, 4] : [1, 2, 3, 4]));
const back = () => {
  step.value = Math.max(first, step.value - 1);
};
const next = () => {
  step.value = Math.min(4, step.value + 1);
};

const load = () => api.repositoryPreview({ op: editing ? 'replace' : 'add', items: items.value });
const title = computed(
  () => ({ add: 'Add repository', edit: `Edit ${String(sourceRepo)}`, duplicate: 'Duplicate repository' })[props.mode],
);
</script>

<template>
  <UModal
    :open="true"
    :title="title"
    :ui="{ content: 'sm:max-w-3xl', footer: 'justify-between' }"
    @update:open="(open: boolean) => !open && emit('close')"
  >
    <template #body>
      <ol class="mb-4 flex flex-wrap gap-3 text-sm">
        <li v-for="n in visible" :key="n" :class="n === step ? 'font-semibold text-primary' : 'text-muted'">
          {{ n }}. {{ STEPS[n - 1] }}
        </li>
      </ol>
      <AccessStep
        v-if="step === 1"
        v-model:access="access"
        v-model:repos="repos"
        v-model:mode="accessMode"
        :apps="facts.apps"
      />
      <ChecksStep v-else-if="step === 2" :items="items" :write="facts.write" />
      <FieldsStep
        v-else-if="step === 3"
        v-model="fields"
        v-model:yaml-error="yamlError"
        :facts="facts"
        :agents="agents"
        :runner-labels="runnerLabels"
        :schema="schema"
      />
      <PreviewPanel
        v-else
        :load="load"
        :reload="reload"
        :read-only="readOnly"
        save-label="Save"
        @saved="emit('saved')"
      />
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" label="Cancel" @click="emit('close')" />
      <div class="flex gap-2">
        <UButton v-if="step > first" color="neutral" variant="outline" label="Back" @click="back" />
        <UButton v-if="step < 4" :disabled="!canNext" label="Next" @click="next" />
      </div>
    </template>
  </UModal>
</template>

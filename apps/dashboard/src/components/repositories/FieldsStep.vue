<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  buildItem,
  formFromItem,
  itemToYaml,
  type FactoryFacts,
  type Item,
  type ItemForm,
  yamlToItem,
} from '../../repositories';
import YamlEditor from '../YamlEditor.vue';
import { useChoice } from '../../composables/useChoice';

const props = defineProps<{
  facts: FactoryFacts;
  agents: string[];
  runnerLabels: string[];
  schema: Record<string, unknown> | null;
}>();
const fields = defineModel<Item>({ required: true });
const yamlError = defineModel<string | null>('yamlError', { required: true });

const NONE = '__default';
const tab = useChoice(['form', 'yaml'], 'form');
const yamlText = ref(itemToYaml(fields.value));
const form = computed(() => formFromItem(fields.value));

const defaultOf = (key: string) => {
  const v = props.facts.defaults[key];
  return typeof v === 'string' ? v : '';
};
const options = (values: string[], key: string) => [
  { label: defaultOf(key) ? `Default (${defaultOf(key)})` : 'Default', value: NONE },
  ...values.map((v) => ({ label: v, value: v })),
];

function update(patch: Partial<ItemForm>) {
  fields.value = buildItem({ ...form.value, ...patch }, props.facts.defaults, fields.value);
  yamlText.value = itemToYaml(fields.value);
  yamlError.value = null;
}
const fromSelect = (v: string) => (v === NONE ? '' : v);

watch(yamlText, (text) => {
  const parsed = yamlToItem(text);
  if (parsed.ok) {
    fields.value = parsed.item;
    yamlError.value = null;
  } else yamlError.value = parsed.error;
});

const noRunners = computed(
  () =>
    form.value.runsOn.length === 0 &&
    !(Array.isArray(props.facts.defaults.runsOn) && props.facts.defaults.runsOn.length),
);
const placeholderOf = (key: string) => defaultOf(key);
const tabs = [
  { label: 'Form', value: 'form' },
  { label: 'Advanced YAML', value: 'yaml' },
];
</script>

<template>
  <div class="flex flex-col gap-3">
    <UTabs v-model="tab" :items="tabs" :content="false" />
    <div v-if="tab === 'form'" class="grid gap-3 sm:grid-cols-2">
      <UFormField label="Label">
        <UInput
          :model-value="form.label"
          :placeholder="placeholderOf('label')"
          class="w-full"
          @update:model-value="(v: string) => update({ label: v })"
        />
      </UFormField>
      <UFormField label="Authors">
        <USelect
          :model-value="form.authors || NONE"
          :items="options(['trusted', 'any'], 'authors')"
          class="w-full"
          @update:model-value="(v: string) => update({ authors: fromSelect(v) })"
        />
      </UFormField>
      <UFormField label="Agent">
        <USelect
          :model-value="form.agent || NONE"
          :items="options(agents, 'agent')"
          class="w-full"
          @update:model-value="(v: string) => update({ agent: fromSelect(v) })"
        />
      </UFormField>
      <UFormField label="Environment">
        <USelect
          :model-value="form.environment || NONE"
          :items="options(facts.environments, 'environment')"
          class="w-full"
          @update:model-value="(v: string) => update({ environment: fromSelect(v) })"
        />
      </UFormField>
      <UFormField
        label="Runs on (runner labels)"
        class="sm:col-span-2"
        :hint="runnerLabels.length ? `Known: ${runnerLabels.join(', ')}` : undefined"
      >
        <UInputTags
          :model-value="form.runsOn"
          class="w-full"
          @update:model-value="(v: string[]) => update({ runsOn: v })"
        />
        <p v-if="noRunners" class="mt-1 text-sm text-warning">The runs wait with No runners.</p>
      </UFormField>
      <UFormField label="Viewers (access.viewers)">
        <UInputTags
          :model-value="form.viewers"
          class="w-full"
          @update:model-value="(v: string[]) => update({ viewers: v })"
        />
      </UFormField>
      <UFormField label="Approvers (access.approvers)">
        <UInputTags
          :model-value="form.approvers"
          class="w-full"
          @update:model-value="(v: string[]) => update({ approvers: v })"
        />
      </UFormField>
    </div>
    <template v-else>
      <YamlEditor v-model="yamlText" :schema="schema ?? undefined" />
      <UAlert v-if="yamlError" color="error" variant="subtle" :title="yamlError" />
    </template>
  </div>
</template>

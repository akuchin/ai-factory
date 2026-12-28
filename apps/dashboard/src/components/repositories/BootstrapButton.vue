<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import type { OnboardingReport, RepoCheck } from '@ai-factory/shared';
import { api, type BootstrapPr } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { bootstrapState } from '../../repositories';
import { useChoice } from '../../composables/useChoice';

const props = defineProps<{
  repo: string;
  checks: RepoCheck[];
  write: boolean;
  item?: object;
  onboarding?: OnboardingReport | null;
}>();

const { busy, error, run } = useAsyncAction();
const pr = ref<BootstrapPr | null>(null);
const state = computed(() => bootstrapState(props.checks, props.write, props.onboarding));
const mode = useChoice(['template', 'agent'], 'template');
const MODES = [
  { label: 'Template', value: 'template' },
  { label: 'With an agent', value: 'agent' },
];

watchEffect(() => {
  if (!state.value.shown) return;
  api
    .bootstrapPr(props.repo)
    .then((answer) => {
      pr.value = answer.pr;
    })
    .catch(() => {
      pr.value = null;
    });
});

const open = () =>
  run(async () => {
    if (mode.value === 'agent') await api.startOnboarding(props.repo);
    else pr.value = (await api.bootstrap(props.repo, props.item)).pr;
  });
</script>

<template>
  <span v-if="state.shown" class="inline-flex flex-wrap items-center gap-2">
    <a v-if="pr" :href="pr.url" target="_blank" rel="noopener" class="text-primary hover:underline"
      >Bootstrap PR #{{ pr.number }}</a
    >
    <URadioGroup
      v-if="!pr && !item"
      v-model="mode"
      size="xs"
      orientation="horizontal"
      :items="MODES"
      :disabled="!state.enabled || busy"
    />
    <UTooltip v-if="!pr" :text="state.reason ?? ''" :disabled="state.reason === null">
      <span>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :disabled="!state.enabled || busy"
          :loading="busy"
          label="Bootstrap .ai-factory/"
          @click="open"
        />
      </span>
    </UTooltip>
    <span v-if="state.reason && !pr" class="text-xs text-muted">{{ state.reason }}</span>
    <span v-if="item && !pr" class="text-xs text-muted"
      >After you save, the Repositories page can also make the folder "With an agent".</span
    >
    <span v-if="error" class="text-xs text-error">{{ error }}</span>
  </span>
</template>

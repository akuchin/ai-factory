<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import type { RunDto, Usage } from '@ai-factory/shared';
import { cost } from '../format';
import StateBadge from './StateBadge.vue';
import LogView from './LogView.vue';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ run: RunDto | null }>();
const emit = defineEmits<{ close: []; usage: [Usage] }>();

// The slideover still shows the run during the close animation, after the parent has set run to null.
const shown = shallowRef(props.run);
watch(
  () => props.run,
  (r) => {
    if (r) shown.value = r;
  },
);
</script>

<template>
  <USlideover
    :open="!!run"
    side="right"
    :ui="{
      content: 'sm:max-w-[820px]',
      wrapper: 'min-w-0 flex-1 pe-8',
      body: 'flex min-h-0 flex-col gap-2.5 overflow-hidden p-4 sm:p-4',
    }"
    @update:open="(open) => !open && emit('close')"
  >
    <template #close>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        aria-label="Close the log"
        class="absolute end-4 top-4"
      />
    </template>
    <template #title>
      <span v-if="shown" class="flex flex-wrap items-center gap-2"
        >{{ shown.step }} <StateBadge :state="shown.state" /></span
      >
    </template>
    <template #description>
      <template v-if="shown"
        ><template v-if="shown.prRound">PR round {{ shown.prRound }} · </template>round {{ shown.round }} · attempt
        {{ shown.attempt }} · {{ shown.runner ?? 'waiting' }} · {{ cost(shown.usage.costUsd)
        }}<template v-if="shown.model"> · {{ shown.model }}</template></template
      >
    </template>
    <template #body>
      <template v-if="shown">
        <p v-if="shown.summary" class="text-xs">{{ shown.summary }}</p>
        <UCollapsible v-if="shown.evidence" class="max-h-[40vh] shrink-0 overflow-auto">
          <UButton
            color="neutral"
            variant="link"
            trailing-icon="i-lucide-chevron-down"
            label="Evidence of this run"
            class="group p-0 font-semibold text-default"
            :ui="{ trailingIcon: 'group-data-[state=open]:rotate-180 transition-transform' }"
          />
          <template #content>
            <MarkdownBlock :text="shown.evidence" />
          </template>
        </UCollapsible>
        <LogView :key="shown.id" fill :run-id="shown.id" @usage="(u) => emit('usage', u)" />
      </template>
    </template>
  </USlideover>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import type { RunDto, Usage } from '@ai-factory/shared';
import { cost } from '../format';
import StateBadge from './StateBadge.vue';
import AgentIcon from './AgentIcon.vue';
import LogView from './LogView.vue';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ run: RunDto | null }>();
const emit = defineEmits<{ close: []; usage: [Usage] }>();

const shown = shallowRef(props.run);
const logOpen = ref(false);
watch(
  () => props.run,
  (r) => {
    if (r) shown.value = r;
    else logOpen.value = false;
  },
);

function closeLogFirst(e: KeyboardEvent) {
  if (!logOpen.value) return;
  e.preventDefault();
  logOpen.value = false;
}
</script>

<template>
  <USlideover
    :open="!!run"
    side="right"
    :content="{ onEscapeKeyDown: closeLogFirst }"
    :ui="{
      content: 'sm:max-w-[820px]',
      wrapper: 'min-w-0 flex-1 pe-8',
      body: 'flex min-h-0 flex-col gap-2.5 overflow-auto p-4 sm:p-4',
    }"
    @update:open="(open) => !open && emit('close')"
  >
    <template #close>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        aria-label="Close the run"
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
        {{ shown.attempt }} · {{ shown.runner ?? 'waiting' }} · {{ cost(shown.usage.costUsd) }} ·
        <AgentIcon :agent="shown.agent" />
        }}<template v-if="shown.model"> · {{ shown.model }}</template></template
      >
    </template>
    <template #body>
      <template v-if="shown">
        <LogView :key="shown.id" v-model:open="logOpen" :run-id="shown.id" @usage="(u) => emit('usage', u)" />
        <p v-if="shown.summary" class="text-xs">{{ shown.summary }}</p>
        <section v-if="shown.evidence">
          <h3 class="font-semibold">Evidence of this run</h3>
          <MarkdownBlock :text="shown.evidence" />
        </section>
      </template>
    </template>
  </USlideover>
</template>

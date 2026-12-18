<script setup lang="ts">
import { computed } from 'vue';
import { shortSha, TASK_STAGES, TASK_STATE_INFO, type TaskDetailDto } from '@ai-factory/shared';
import { cost, duration, tokens } from '../format';
import { stage, stagePartTone } from '../stage';
import StateBadge from './StateBadge.vue';

const props = defineProps<{
  task: TaskDetailDto;
  totalCost: number;
  workMs: number;
  wallMs: number;
  simulated: boolean;
  waitingFor: string | null;
}>();

const label = computed(() => TASK_STATE_INFO[props.task.state].label);
const noteTone = computed(() => {
  if (label.value === 'factory-needs-you') return 'text-warning';
  if (label.value === 'factory-failed') return 'text-error';
  return '';
});
const current = computed(() => stage(props.task));
</script>

<template>
  <UCard :ui="{ body: 'flex flex-col gap-3 p-4 sm:p-4' }">
    <div class="flex items-start justify-between gap-2">
      <div class="flex min-w-0 flex-col gap-1">
        <StateBadge :state="task.state" class="self-start" />
        <a
          v-if="task.prUrl"
          :href="task.prUrl"
          target="_blank"
          rel="noopener"
          class="text-[13px] text-primary hover:underline"
          >Pull request #{{ task.prNumber }} ↗</a
        >
      </div>
      <code class="text-xs text-muted">{{ label }}</code>
    </div>
    <b v-if="task.note" class="text-[13px]" :class="noteTone">{{ task.note }}</b>
    <p v-if="waitingFor" class="text-xs">{{ waitingFor }}</p>

    <UTooltip :text="TASK_STAGES[current]">
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-1">
          <span
            v-for="(s, i) in TASK_STAGES"
            :key="s"
            class="h-1.5 flex-1 rounded-full"
            :class="stagePartTone(task, i)"
          ></span>
        </div>
        <span class="text-xs text-muted"
          >{{ current + 1 }} of {{ TASK_STAGES.length }} · {{ TASK_STAGES[current] }}</span
        >
      </div>
    </UTooltip>

    <div class="grid grid-cols-2 gap-2 tabular-nums">
      <div class="rounded-md bg-elevated px-3 py-2">
        <div class="text-xs text-muted">Cost<template v-if="simulated"> (test)</template></div>
        <div class="text-base font-semibold text-highlighted">{{ cost(totalCost) }}</div>
      </div>
      <div class="rounded-md bg-elevated px-3 py-2">
        <div class="text-xs text-muted">Tokens in / out</div>
        <div class="text-base font-semibold text-highlighted">
          {{ tokens(task.inputTokens) }}
          <span class="text-[13px] font-normal text-muted">/ {{ tokens(task.outputTokens) }}</span>
        </div>
      </div>
      <UTooltip text="The sum of the runs">
        <div class="cursor-help rounded-md bg-elevated px-3 py-2">
          <div class="text-xs text-muted">Agent time</div>
          <div class="text-base font-semibold text-highlighted">{{ duration(workMs) }}</div>
        </div>
      </UTooltip>
      <UTooltip text="The time from the start of the task">
        <div class="cursor-help rounded-md bg-elevated px-3 py-2">
          <div class="text-xs text-muted">Wall time</div>
          <div class="text-base font-semibold text-highlighted">{{ duration(wallMs) }}</div>
        </div>
      </UTooltip>
    </div>

    <p class="text-xs leading-relaxed text-muted">
      {{ task.step ?? 'no step' }} · <template v-if="task.prRound">PR round {{ task.prRound }} · </template>fix round
      {{ task.round }} · checkpoint v{{ task.checkpointVersion }}
      <template v-if="task.targetBranch"><br>Target branch <code>{{ task.targetBranch }}</code></template>
      <template v-if="task.branch"
        ><br>Branch <code>{{ task.branch }}</code
        ><template v-if="task.headSha"> at <code>{{ shortSha(task.headSha) }}</code></template></template
      >
      <template v-if="task.branch && !task.prUrl && !task.withPrs.length"
        ><br>No PR yet. The branch stays in the factory until the PR step.</template
      >
      <template v-for="w in task.withRepos" :key="w.repo"
        ><br><code>{{ w.repo }}</code> at <code>{{ shortSha(w.headSha) }}</code>
        <a v-if="w.prUrl" :href="w.prUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
          >PR #{{ w.prNumber }} ↗</a
        ></template
      >
    </p>
    <UBadge
      v-if="!task.labelPresent"
      color="warning"
      variant="subtle"
      class="self-start whitespace-normal"
      label="The issue no longer has the label. The task continues."
    />
    <slot />
  </UCard>
</template>

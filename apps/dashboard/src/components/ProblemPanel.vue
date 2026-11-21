<script setup lang="ts">
import { computed, ref } from 'vue';
import { LEGACY_PIPELINE, type ResolveAction, type SpecProblemAction, type TaskDetailDto } from '@ai-factory/shared';
import { api } from '../api';
import { canApprove } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { time } from '../format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ task: TaskDetailDto }>();
const me = useMe();
const approver = computed(() => canApprove(me.value, props.task.repo));
const emit = defineEmits<{ changed: [] }>();

const instruction = ref('');
const { busy, error, run } = useAsyncAction();
const pending = ref<ResolveAction | null>(null);

const waiting = computed(() => props.task.state === 'needs_spec_change');
const open = computed(() => (waiting.value ? (props.task.problems.at(-1) ?? null) : null));
const past = computed(() => props.task.problems.filter((p) => p.resolvedAt));
const limit = computed(() => props.task.pipeline?.maxSpecChanges ?? LEGACY_PIPELINE.maxSpecChanges);
const atLimit = computed(() => props.task.specChanges >= limit.value);

const ACTION: Record<SpecProblemAction, string> = {
  change_spec: 'Changed the spec',
  continue: 'Continued with an instruction',
  cancel: 'Cancelled',
};

async function resolve(action: ResolveAction) {
  pending.value = action;
  const ok = await run(() =>
    api.resolveProblem(props.task.id, action, action === 'continue' ? instruction.value.trim() : undefined),
  );
  if (!ok) return;
  instruction.value = '';
  emit('changed');
}
</script>

<template>
  <UCard
    v-if="open || past.length"
    id="problem"
    class="mb-3.5"
    :class="{ 'ring-warning': !!open }"
    :ui="{ body: 'flex flex-col gap-2.5 sm:p-4' }"
  >
    <h2 class="text-[15px] font-semibold">
      {{ open ? 'The agent found a blocking problem in the spec' : 'Problems in the spec' }}
    </h2>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />

    <template v-if="open">
      <MarkdownBlock class="bg-warning/10 px-3 py-2.5" :text="open.content" />
      <p class="text-xs text-muted">
        The commits of the agent stay on the branch. Spec changes: {{ task.specChanges }} of {{ limit }}.
      </p>
      <div v-if="approver" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <UButton
            label="Change the spec"
            :disabled="busy || atLimit"
            :loading="busy && pending === 'change_spec'"
            @click="resolve('change_spec')"
          />
          <span class="text-xs text-muted">
            {{
              atLimit
                ? 'The limit of spec changes is reached.'
                : 'The agent writes a new spec version from its proposal. Then you review it.'
            }}
          </span>
        </div>
        <div class="flex flex-col gap-2">
          <UTextarea
            v-model="instruction"
            :rows="3"
            autoresize
            class="w-full"
            placeholder="An instruction that solves the problem, for example: Keep R2 and ignore the position field."
          />
          <div class="flex flex-wrap items-center gap-2.5">
            <UButton
              color="neutral"
              variant="outline"
              label="Continue with this instruction"
              :disabled="busy || !instruction.trim()"
              :loading="busy && pending === 'continue'"
              @click="resolve('continue')"
            />
            <span class="text-xs text-muted">The PR shows the instruction in "Differences from the spec".</span>
          </div>
        </div>
        <p class="text-xs text-muted">To stop the task, use <b>Cancel</b> at the top of the page.</p>
      </div>
    </template>

    <UCollapsible v-if="past.length">
      <UButton
        color="neutral"
        variant="ghost"
        block
        trailing-icon="i-lucide-chevron-down"
        class="justify-start px-0"
        :ui="{ trailingIcon: 'ms-auto transition-transform group-data-[state=open]:rotate-180' }"
        :label="`${past.length} earlier problem reports`"
      />
      <template #content>
        <div class="divide-y divide-default border-t border-default">
          <div v-for="p in past" :key="p.id" class="py-2">
            <div class="text-xs text-muted">{{ time(p.createdAt) }} · {{ p.action ? ACTION[p.action] : '' }}</div>
            <MarkdownBlock :text="p.content" />
            <div v-if="p.instruction" class="whitespace-pre-wrap italic">Instruction: {{ p.instruction }}</div>
          </div>
        </div>
      </template>
    </UCollapsible>
  </UCard>
</template>

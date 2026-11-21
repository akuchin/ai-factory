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
  const ok = await run(() =>
    api.resolveProblem(props.task.id, action, action === 'continue' ? instruction.value.trim() : undefined),
  );
  if (!ok) return;
  instruction.value = '';
  emit('changed');
}
</script>

<template>
  <section v-if="open || past.length" id="problem" class="card problem" :class="{ waiting: !!open }">
    <h2>{{ open ? 'The agent found a blocking problem in the spec' : 'Problems in the spec' }}</h2>
    <p v-if="error" class="error-box">{{ error }}</p>

    <template v-if="open">
      <MarkdownBlock class="report" :text="open.content" />
      <p class="sub small">
        The commits of the agent stay on the branch. Spec changes: {{ task.specChanges }} of {{ limit }}.
      </p>
      <div v-if="approver" class="problem-actions">
        <div class="action">
          <button class="primary" :disabled="busy || atLimit" @click="resolve('change_spec')">Change the spec</button>
          <span class="sub small">
            {{
              atLimit
                ? 'The limit of spec changes is reached.'
                : 'The agent writes a new spec version from its proposal. Then you review it.'
            }}
          </span>
        </div>
        <div class="action col">
          <textarea
            v-model="instruction"
            rows="3"
            placeholder="An instruction that solves the problem, for example: Keep R2 and ignore the position field."
          ></textarea>
          <div class="row">
            <button :disabled="busy || !instruction.trim()" @click="resolve('continue')">
              Continue with this instruction
            </button>
            <span class="sub small">The PR shows the instruction in "Differences from the spec".</span>
          </div>
        </div>
        <p class="sub small">To stop the task, use <b>Cancel</b> at the top of the page.</p>
      </div>
    </template>

    <details v-if="past.length" class="past">
      <summary>{{ past.length }} earlier problem reports</summary>
      <div v-for="p in past" :key="p.id" class="item">
        <div class="sub small">{{ time(p.createdAt) }} · {{ p.action ? ACTION[p.action] : '' }}</div>
        <MarkdownBlock :text="p.content" />
        <div v-if="p.instruction" class="instr">Instruction: {{ p.instruction }}</div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.problem {
  margin: 0 0 14px;
}
.problem.waiting {
  border-color: var(--warn);
}
.report {
  background: var(--warn-soft);
  border-radius: var(--radius);
  padding: 10px 12px;
}
.problem-actions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 8px;
}
.action {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.action.col {
  flex-direction: column;
  align-items: stretch;
}
textarea {
  font: inherit;
  padding: 6px 8px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  resize: vertical;
}
.past {
  margin-top: 10px;
}
.past summary {
  cursor: pointer;
}
.item {
  border-top: 1px solid var(--border);
  padding: 8px 0;
}
.instr {
  white-space: pre-wrap;
  font-style: italic;
}
</style>

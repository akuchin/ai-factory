<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import { isRecommendedAnswer, type SpecAnswer, type SpecVersionDto } from '@ai-factory/shared';
import { translated, type Translations } from '../translation';

const props = defineProps<{
  spec: SpecVersionDto;
  editable: boolean;
  busy: boolean;
  sending?: boolean;
  translations?: Translations | null;
}>();
const tr = (text: string) => translated(text, props.translations ?? null);
const emit = defineEmits<{ send: [answers: { questionId: string; choice: number | null; text?: string }[]] }>();

const form = reactive<Record<string, { choice: number; text: string }>>({});

watch(
  () => [props.spec.version, props.spec.questions] as const,
  () => {
    for (const key of Object.keys(form)) delete form[key];
    for (const q of props.spec.questions ?? []) {
      const a = props.spec.answers.find((x) => x.questionId === q.id);
      form[q.id] = { choice: a ? (a.choice ?? -1) : q.recommended, text: a?.text ?? '' };
    }
  },
  { immediate: true },
);

const answerOf = (id: string): SpecAnswer | undefined => props.spec.answers.find((a) => a.questionId === id);
const questions = computed(() => props.spec.questions ?? []);
const rows = computed(() =>
  questions.value.map((q) => ({
    q,
    f: form[q.id] ?? { choice: q.recommended, text: '' },
    a: answerOf(q.id),
    items: [...q.options.map((o, i) => ({ label: tr(o), value: i })), { label: 'My own answer', value: -1 }],
  })),
);

const missingOwn = computed(() => questions.value.some((q) => form[q.id]?.choice === -1 && !form[q.id]?.text.trim()));
const allRecommended = computed(() =>
  questions.value.every((q) => {
    const f = form[q.id];
    return !!f && isRecommendedAnswer(q, { choice: f.choice, text: f.text });
  }),
);

function send() {
  emit(
    'send',
    questions.value.map((q) => {
      const f = form[q.id] ?? { choice: q.recommended, text: '' };
      return { questionId: q.id, choice: f.choice === -1 ? null : f.choice, text: f.text.trim() || undefined };
    }),
  );
}

const answerText = (a: SpecAnswer, options: string[]) =>
  [a.choice !== null ? tr(options[a.choice] ?? '') : null, a.text].filter(Boolean).join('. ');
</script>

<template>
  <div
    v-if="questions.length"
    class="flex flex-col gap-2 border border-warning bg-warning/10 px-3 py-2 github:rounded-md"
  >
    <h3 class="text-[13px] font-semibold text-highlighted">Open questions of v{{ spec.version }}</h3>
    <p v-if="editable" class="text-xs text-muted">
      The spec follows the recommended options (★). Change an option only if it is wrong.
    </p>
    <div v-for="{ q, f, a, items } in rows" :key="q.id" class="flex flex-col gap-1">
      <div class="font-semibold">{{ tr(q.question) }}</div>
      <template v-if="editable">
        <URadioGroup v-model="f.choice" :items="items" :disabled="busy" :name="`q-${q.id}`" size="sm">
          <template #label="{ item }">
            {{ item.label }}
            <UTooltip v-if="item.value === q.recommended" text="Recommended">
              <span class="text-warning">★</span>
            </UTooltip>
          </template>
        </URadioGroup>
        <UTextarea
          v-if="f.choice === -1"
          v-model="f.text"
          :rows="2"
          placeholder="Your answer"
          :disabled="busy"
          class="w-full"
        />
      </template>
      <div v-else class="text-muted">
        <template v-if="a">
          ↳ <b>{{ answerText(a, q.options) }}</b>
          <span class="ml-1 text-xs">
            {{ a.by === 'default' ? '(no answer in time: the recommended option)' : '(a person)' }}
          </span>
        </template>
        <span v-else class="text-xs">No answer. Recommended: {{ tr(q.options[q.recommended] ?? '') }}</span>
      </div>
    </div>
    <div v-if="editable" class="flex flex-wrap items-center gap-2">
      <UButton
        :disabled="busy || missingOwn"
        :loading="sending"
        :label="allRecommended ? `Accept the answers and approve v${spec.version}` : 'Send the answers'"
        @click="send"
      />
      <span class="text-xs text-muted">
        {{
          allRecommended
            ? 'The spec already follows these answers. Open comments start a revision instead.'
            : 'The agent changes the spec for the other answers.'
        }}
      </span>
    </div>
  </div>
</template>

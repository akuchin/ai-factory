<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import { isRecommendedAnswer, type SpecAnswer, type SpecVersionDto } from '@ai-factory/shared';
import { translated, type Translations } from '../translation';

const props = defineProps<{
  spec: SpecVersionDto;
  editable: boolean;
  busy: boolean;
  translations?: Translations | null;
}>();
const tr = (text: string) => translated(text, props.translations ?? null);
const emit = defineEmits<{ send: [answers: { questionId: string; choice: number | null; text?: string }[]] }>();

/** choice -1 is "my own answer". */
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
  questions.value.map((q) => ({ q, f: form[q.id] ?? { choice: q.recommended, text: '' }, a: answerOf(q.id) })),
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
  <div v-if="questions.length" class="questions">
    <h3>Open questions of v{{ spec.version }}</h3>
    <p v-if="editable" class="sub small">
      The spec follows the recommended options (★). Change an option only if it is wrong.
    </p>
    <div v-for="{ q, f, a } in rows" :key="q.id" class="question">
      <div class="q-text">{{ tr(q.question) }}</div>
      <template v-if="editable">
        <label v-for="(o, i) in q.options" :key="i" class="option">
          <input v-model="f.choice" type="radio" :name="`q-${q.id}`" :value="i" :disabled="busy">
          <span>{{ tr(o) }}</span><span v-if="i === q.recommended" class="star" title="Recommended"> ★</span>
        </label>
        <label class="option">
          <input v-model="f.choice" type="radio" :name="`q-${q.id}`" :value="-1" :disabled="busy">
          <span>My own answer</span>
        </label>
        <textarea
          v-if="f.choice === -1"
          v-model="f.text"
          rows="2"
          placeholder="Your answer"
          :disabled="busy"
        ></textarea>
      </template>
      <div v-else class="answer">
        <template v-if="a">
          ↳ <b>{{ answerText(a, q.options) }}</b>
          <span class="sub small">
            {{ a.by === 'default' ? '(no answer in time: the recommended option)' : '(a person)' }}
          </span>
        </template>
        <span v-else class="sub small">No answer. Recommended: {{ tr(q.options[q.recommended] ?? '') }}</span>
      </div>
    </div>
    <div v-if="editable" class="row">
      <button class="primary" :disabled="busy || missingOwn" @click="send">
        {{ allRecommended ? `Accept the answers and approve v${spec.version}` : 'Send the answers' }}
      </button>
      <span class="sub small">
        {{
          allRecommended
            ? 'The spec already follows these answers. Open comments start a revision instead.'
            : 'The agent changes the spec for the other answers.'
        }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.questions {
  border: 1px solid var(--warn);
  background: var(--warn-soft);
  border-radius: var(--radius);
  padding: 8px 12px;
  margin: 0 0 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.questions h3 {
  font-size: 13px;
  margin: 0;
}
.question {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.q-text {
  font-weight: 600;
}
.option {
  display: flex;
  gap: 6px;
  align-items: baseline;
  cursor: pointer;
}
.star {
  color: var(--warn);
}
.answer {
  color: var(--muted);
}
</style>

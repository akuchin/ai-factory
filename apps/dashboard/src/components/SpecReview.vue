<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type Ref } from 'vue';
import { useRoute } from 'vue-router';
import { diffLines } from 'diff';
import {
  type AnswerQuestionsRequest,
  isGeneralComment,
  previewBlockCount,
  shortSha,
  splitBlocks,
  type SpecApprovalKind,
  type SpecCommentDto,
  type SpecCommentState,
  TRANSLATION_LANGS,
  type TaskDetailDto,
} from '@ai-factory/shared';
import { api } from '../api';
import { canApprove, canRemoveComment } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { time } from '../format';
import { readSpecLang, writeSpecLang, type SpecLang } from '../storage';
import { blockView, translated, type Translations } from '../translation';
import MarkdownBlock from './MarkdownBlock.vue';
import SpecComment from './SpecComment.vue';
import SpecQuestions from './SpecQuestions.vue';

const props = defineProps<{ task: TaskDetailDto }>();
const emit = defineEmits<{ changed: [] }>();

const route = useRoute();
const selected = ref<number | null>(null);
const expanded = ref(false);
const view = ref<'document' | 'changes'>('document');
const lang = ref<SpecLang>(readSpecLang());
const LANGS: SpecLang[] = ['en', ...TRANSLATION_LANGS];
const setLang = (l: SpecLang) => {
  lang.value = l;
  writeSpecLang(l);
  staged.value = null;
};
const composer = ref<string | null>(null);
const draft = ref('');
const generalDraft = ref('');
// In the RU mode a comment is saved in two steps: the translation, then the check by the person. `key` is the
// block ID of the form, empty for the general form.
const staged = ref<{ key: string; english: string | null; error: string | null } | null>(null);
const englishText = ref('');
const translatingComment = ref(false);
const { busy, error, run: runAction } = useAsyncAction();

const me = useMe();
const approver = computed(() => canApprove(me.value, props.task.repo));
const versions = computed(() => props.task.specVersions);
const latest = computed(() => versions.value.at(-1) ?? null);
// Follow the newest version, unless the person selected an older one.
watch(
  () => latest.value?.version,
  (v, old) => {
    if (selected.value === null || selected.value === old) selected.value = v ?? null;
  },
  { immediate: true },
);
const current = computed(() => versions.value.find((v) => v.version === selected.value) ?? null);
const previous = computed(() => versions.value.find((v) => v.version === (selected.value ?? 0) - 1) ?? null);
const isLatest = computed(() => !!current.value && current.value.version === latest.value?.version);
const reviewing = computed(() => props.task.state === 'spec_review' && isLatest.value);
const inReview = computed(() => props.task.state === 'spec_review');

const blocks = computed(() => (current.value ? splitBlocks(current.value.content) : []));
const previewCount = computed(() => previewBlockCount(blocks.value));
const collapsible = computed(() => !reviewing.value && previewCount.value < blocks.value.length);
const shownBlocks = computed(() =>
  collapsible.value && !expanded.value ? blocks.value.slice(0, previewCount.value) : blocks.value,
);
const previousHashes = computed(
  () => new Set(previous.value ? splitBlocks(previous.value.content).map((b) => b.hash) : []),
);

watch(selected, () => {
  expanded.value = false;
});

async function openFromHash(hash: string) {
  if (!/^#(block|comment|reply)-/.test(hash)) return;
  expanded.value = true;
  await nextTick();
  document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' });
}
onMounted(() => openFromHash(route.hash));
watch(() => route.hash, openFromHash);

const commentsByBlock = computed(() => {
  const map = new Map<string, SpecCommentDto[]>();
  for (const c of props.task.comments) {
    if (c.version !== current.value?.version) continue;
    const list = map.get(c.blockId);
    if (list) list.push(c);
    else map.set(c.blockId, [c]);
  }
  return map;
});
const commentsOf = (blockId: string) => commentsByBlock.value.get(blockId) ?? [];
const generalComments = computed(() =>
  props.task.comments.filter((c) => c.version === current.value?.version && isGeneralComment(c)),
);
const replies = computed(() => props.task.comments.filter((c) => c.replyVersion === current.value?.version));

// The map depends on the reply count: a new agent reply adds texts to translate.
const maps = ref(new Map<string, Translations>());
const translating = ref(false);
const translationError = ref<string | null>(null);
const mapKey = computed(() => (current.value ? `${current.value.version}:${replies.value.length}` : null));
const translations = computed(() =>
  lang.value === 'en' || mapKey.value === null ? null : (maps.value.get(mapKey.value) ?? null),
);
watch(
  [lang, mapKey, view],
  async () => {
    const key = mapKey.value;
    const version = current.value?.version;
    const l = lang.value;
    translationError.value = null;
    translating.value = false;
    if (l === 'en' || view.value !== 'document' || key === null || version === undefined) return;
    if (maps.value.has(key)) return;
    translating.value = true;
    try {
      const dto = await api.specTranslation(props.task.id, version, l);
      maps.value.set(key, dto.translations);
    } catch (e) {
      if (mapKey.value === key && lang.value === l) translationError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (mapKey.value === key) translating.value = false;
    }
  },
  { immediate: true },
);
const openCount = computed(() => props.task.comments.filter((c) => c.state === 'open').length);
const openOld = computed(() =>
  props.task.comments.filter((c) => c.state === 'open' && c.version !== latest.value?.version),
);

const changes = computed(() =>
  current.value && previous.value ? diffLines(previous.value.content, current.value.content) : [],
);

function partClass(part: { added?: boolean; removed?: boolean }) {
  if (part.added) return 'add';
  if (part.removed) return 'del';
  return 'same';
}

const approved = computed(() => props.task.approvedSpec);

async function run(fn: () => Promise<unknown>) {
  if (await runAction(fn)) emit('changed');
}

function openComposer(blockId: string) {
  composer.value = composer.value === blockId ? null : blockId;
  draft.value = '';
  staged.value = null;
}

const saveComment = (
  blockId: string,
  text: Ref<string>,
  body: string,
  extra: { bodyOriginal?: string; translated?: boolean },
) =>
  run(async () => {
    if (!current.value || !body.trim()) return;
    await api.addComment(props.task.id, { version: current.value.version, blockId, body: body.trim(), ...extra });
    text.value = '';
    staged.value = null;
    if (blockId) composer.value = null;
  });

const addComment = async (blockId: string, text: Ref<string>) => {
  const russian = text.value.trim();
  if (!current.value || !russian) return;
  if (lang.value === 'en') return saveComment(blockId, text, russian, {});
  translatingComment.value = true;
  const l = lang.value;
  try {
    const { text: english } = await api.translateComment(props.task.id, russian);
    if (lang.value === l) {
      englishText.value = english;
      staged.value = { key: blockId, english, error: null };
    }
  } catch (e) {
    if (lang.value === l)
      staged.value = { key: blockId, english: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    translatingComment.value = false;
  }
};
const saveEnglish = (blockId: string, text: Ref<string>) =>
  saveComment(blockId, text, englishText.value, { bodyOriginal: text.value.trim() });
const saveRussian = (blockId: string, text: Ref<string>) =>
  saveComment(blockId, text, text.value, { bodyOriginal: text.value.trim(), translated: false });
const stagedFor = (key: string) => (staged.value?.key === key ? staged.value : null);
// A template unwraps a ref, so it cannot pass the draft ref itself.
const commentOnSpec = () => addComment('', generalDraft);
const commentOnBlock = (blockId: string) => addComment(blockId, draft);
const saveEnglishOnSpec = () => saveEnglish('', generalDraft);
const saveEnglishOnBlock = (blockId: string) => saveEnglish(blockId, draft);
const saveRussianOnSpec = () => saveRussian('', generalDraft);
const saveRussianOnBlock = (blockId: string) => saveRussian(blockId, draft);
const removeComment = (c: SpecCommentDto) => run(() => api.removeComment(props.task.id, c.id));
const resolveComment = (c: SpecCommentDto) => run(() => api.resolveComment(props.task.id, c.id));
const approve = () => {
  const version = current.value?.version;
  if (version === undefined) return;
  return run(() => api.approveSpec(props.task.id, version));
};
const requestChanges = () => run(() => api.requestChanges(props.task.id));
const sendAnswers = (answers: AnswerQuestionsRequest['answers']) => {
  const version = current.value?.version;
  if (version === undefined) return;
  return run(() => api.answerQuestions(props.task.id, { version, answers }));
};

const APPROVED_BY: Record<SpecApprovalKind, string> = {
  person: 'by a person',
  auto: 'automatically',
  no_questions: 'automatically: the agent had no open questions',
  timeout: 'automatically: no answer before the timeout, so the factory took the recommended options',
};

/** The first line of a block that says something: a diagram shows its first line after the fence. */
const quoteOf = (text: string) =>
  !text ? 'General comment' : (text.split('\n').find((l) => l.trim() && !/^\s*```/.test(l)) ?? text);

const TONE: Record<SpecCommentState, string> = { open: 'warn', answered: 'info', resolved: 'ok' };
</script>

<template>
  <section id="spec" class="card spec">
    <div class="spec-head">
      <h2>{{ task.kind === 'epic' ? 'Plan' : 'Spec' }}</h2>
      <div class="versions">
        <button
          v-for="v in versions"
          :key="v.version"
          class="ver"
          :class="{ active: v.version === selected }"
          @click="selected = v.version"
        >
          v{{ v.version }}<span v-if="approved?.version === v.version" title="Approved"> ✓</span>
        </button>
      </div>
      <div class="views">
        <button v-for="l in LANGS" :key="l" :class="{ active: lang === l }" @click="setLang(l)">
          {{ l.toUpperCase() }}
        </button>
      </div>
      <span v-if="translating" class="sub small">Translating…</span>
      <span v-if="translationError" class="sub small error-line">{{ translationError }}</span>
      <div class="views" v-if="previous">
        <button :class="{ active: view === 'document' }" @click="view = 'document'">Document</button>
        <button :class="{ active: view === 'changes' }" @click="view = 'changes'">
          Changes from v{{ previous.version }}
        </button>
      </div>
      <div class="grow"></div>
      <template v-if="reviewing">
        <button v-if="approver" :disabled="busy || openCount === 0" @click="requestChanges">
          Request changes<span v-if="openCount"> ({{ openCount }})</span>
        </button>
        <button v-if="approver" class="primary" :disabled="busy" @click="approve">
          Approve v{{ current?.version }}
        </button>
      </template>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="reviewing" class="review-hint">
      The {{ task.kind === 'epic' ? 'plan' : 'spec' }} waits for your review. Use 💬 next to a block to comment, or
      write a comment on the whole spec. "Request changes" sends all open comments to the agent in one run.
    </p>
    <p v-if="approved" class="sub small">
      Approved v{{ approved.version
      }}<template v-if="approved.by === 'person' && approved.userName"> by {{ approved.userName }}</template
      ><template v-else-if="approved.by"> {{ APPROVED_BY[approved.by] }}</template>, committed to the task branch as
      <code>{{ approved.path }}</code>
      <template v-if="approved.sha !== 'simulated'"> at <code>{{ shortSha(approved.sha) }}</code></template>.
    </p>
    <p v-if="current?.mermaidErrors.length" class="badge bad wrap">
      The factory found {{ current.mermaidErrors.length }} Mermaid diagrams that are not correct in v{{
        current.version
      }}.
    </p>
    <p v-if="current?.baseSha" class="sub small">
      Written on the base commit <code>{{ shortSha(current.baseSha) }}</code> · {{ time(current.createdAt) }}
    </p>

    <p v-if="reviewing && current && current.questions === null" class="badge warn wrap">
      The agent wrote no correct list of open questions for v{{ current.version }}. Review the spec.
    </p>
    <SpecQuestions
      v-if="current"
      :spec="current"
      :translations="translations"
      :editable="reviewing"
      :busy="busy"
      @send="sendAnswers"
    />

    <div v-if="replies.length" class="replies">
      <h3>Replies of the agent in v{{ current?.version }}</h3>
      <div v-for="c in replies" :id="`reply-${c.id}`" :key="c.id" class="reply-card">
        <div class="quote">{{ quoteOf(c.blockText) }}</div>
        <div><b>{{ c.author }}</b> (v{{ c.version }}): {{ c.body }}</div>
        <div class="reply-line">↳ <b>agent</b>: {{ translated(c.reply ?? '', translations) }}</div>
        <div class="row">
          <span class="badge" :class="TONE[c.state]">{{ c.state }}</span>
          <button
            v-if="c.state === 'answered' && inReview"
            class="small-btn"
            :disabled="busy"
            @click="resolveComment(c)"
          >
            Resolve
          </button>
        </div>
      </div>
    </div>

    <div v-if="reviewing && openOld.length" class="badge warn wrap">
      {{ openOld.length }} open comments on earlier versions also go to the next run.
    </div>

    <div v-if="!current" class="empty">The spec comes after the first spec run.</div>

    <div v-else-if="view === 'changes' && previous" class="diff">
      <pre v-for="(part, i) in changes" :key="i" :class="partClass(part)">{{ part.value }}</pre>
    </div>

    <div v-else class="blocks">
      <div v-if="generalComments.length || reviewing" class="general">
        <h3 v-if="generalComments.length">General comments</h3>
        <SpecComment
          v-for="c in generalComments"
          :key="c.id"
          :comment="c"
          :can-remove="c.state === 'open' && reviewing && canRemoveComment(me, task.repo, c.mine)"
          :can-resolve="c.state === 'answered' && inReview"
          :busy="busy"
          :translations="translations"
          :lang="lang"
          @remove="removeComment(c)"
          @resolve="resolveComment(c)"
        />
        <div v-if="reviewing" class="composer general-composer">
          <textarea
            v-model="generalDraft"
            rows="3"
            :readonly="!!stagedFor('')"
            placeholder="Comment on the whole spec"
            @keydown.meta.enter="commentOnSpec()"
          ></textarea>
          <div v-if="stagedFor('')" class="staged">
            <template v-if="stagedFor('')?.english !== null">
              <div class="sub small">English text for the agent. Check it and correct it.</div>
              <textarea v-model="englishText" rows="3"></textarea>
            </template>
            <div v-else class="error-box">{{ stagedFor('')?.error }}</div>
            <div class="row">
              <button
                v-if="stagedFor('')?.english !== null"
                class="primary"
                :disabled="busy || !englishText.trim()"
                @click="saveEnglishOnSpec()"
              >
                Save
              </button>
              <button v-else class="primary" :disabled="busy" @click="saveRussianOnSpec()">Save in Russian</button>
              <button @click="staged = null">Back</button>
            </div>
          </div>
          <div v-if="!stagedFor('')" class="row">
            <button
              class="primary"
              :disabled="busy || translatingComment || !generalDraft.trim()"
              @click="commentOnSpec()"
            >
              Add comment
            </button>
            <span class="sub small">⌘ Enter</span>
          </div>
        </div>
      </div>
      <div
        v-for="(b, i) in shownBlocks"
        :id="`block-${b.id}`"
        :key="b.id"
        class="spec-block"
        :class="{
          commented: commentsOf(b.id).length,
          active: composer === b.id,
          fade: collapsible && !expanded && i === shownBlocks.length - 1,
        }"
      >
        <div class="block-main">
          <MarkdownBlock :text="blockView(b, translations).text" :mermaid="b.kind === 'mermaid'" />
          <div class="block-side">
            <span v-if="blockView(b, translations).untranslated" class="badge" title="No translation">EN</span>
            <span
              v-if="previous && !previousHashes.has(b.hash)"
              class="badge info"
              title="New or changed after the last version"
              >changed</span
            >
            <button v-if="reviewing" class="small-btn" title="Comment on this block" @click="openComposer(b.id)">
              💬
            </button>
          </div>
        </div>
        <SpecComment
          v-for="c in commentsOf(b.id)"
          :key="c.id"
          :comment="c"
          :can-remove="c.state === 'open' && reviewing && canRemoveComment(me, task.repo, c.mine)"
          :can-resolve="c.state === 'answered' && inReview"
          :busy="busy"
          :translations="translations"
          :lang="lang"
          @remove="removeComment(c)"
          @resolve="resolveComment(c)"
        />
        <div v-if="composer === b.id" class="composer">
          <textarea
            v-model="draft"
            rows="3"
            :readonly="!!stagedFor(b.id)"
            placeholder="What must change in this block?"
            @keydown.meta.enter="commentOnBlock(b.id)"
          ></textarea>
          <div v-if="stagedFor(b.id)" class="staged">
            <template v-if="stagedFor(b.id)?.english !== null">
              <div class="sub small">English text for the agent. Check it and correct it.</div>
              <textarea v-model="englishText" rows="3"></textarea>
            </template>
            <div v-else class="error-box">{{ stagedFor(b.id)?.error }}</div>
            <div class="row">
              <button
                v-if="stagedFor(b.id)?.english !== null"
                class="primary"
                :disabled="busy || !englishText.trim()"
                @click="saveEnglishOnBlock(b.id)"
              >
                Save
              </button>
              <button v-else class="primary" :disabled="busy" @click="saveRussianOnBlock(b.id)">Save in Russian</button>
              <button @click="staged = null">Back</button>
            </div>
          </div>
          <div v-if="!stagedFor(b.id)" class="row">
            <button
              class="primary"
              :disabled="busy || translatingComment || !draft.trim()"
              @click="commentOnBlock(b.id)"
            >
              Add comment
            </button>
            <button
              @click="
                composer = null;
                staged = null;
              "
            >
              Cancel
            </button>
            <span class="sub small">⌘ Enter</span>
          </div>
        </div>
      </div>
      <button v-if="collapsible" class="more-blocks" :aria-expanded="expanded" @click="expanded = !expanded">
        {{
          expanded
            ? 'Show less ▴'
            : `Show the full ${task.kind === 'epic' ? 'plan' : 'spec'} ▾ (${blocks.length - previewCount} more blocks)`
        }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.spec {
  margin: 0 0 14px;
}
.spec-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.spec-head h2 {
  margin: 0;
}
.grow {
  flex: 1;
}
.versions,
.views {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.ver,
.views button {
  padding: 2px 10px;
  font-size: 12.5px;
}
.ver.active,
.views button.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.error-line {
  color: var(--bad);
}
.review-hint {
  color: var(--warn);
  margin: 0 0 10px;
}
.wrap {
  white-space: normal;
  margin: 0 0 10px;
}
.general {
  margin-bottom: 10px;
}
.general h3 {
  font-size: 13px;
  margin: 0 0 4px;
}
.general-composer {
  margin-left: 0;
}
.spec-blocks {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.spec-block {
  border-left: 3px solid transparent;
  padding: 4px 8px;
  border-radius: var(--radius);
}
.spec-block:hover {
  background: var(--surface-2);
}
.spec-block.fade {
  -webkit-mask-image: linear-gradient(to bottom, #000 40%, transparent);
  mask-image: linear-gradient(to bottom, #000 40%, transparent);
}
.more-blocks {
  display: block;
  width: 100%;
  margin-top: 4px;
  padding: 8px 14px;
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
}
.more-blocks:hover:not(:disabled) {
  border-color: var(--muted);
}
.spec-block.commented {
  border-left-color: var(--warn);
}
.spec-block.active {
  border-left-color: var(--accent);
  background: var(--accent-soft);
}
.block-main {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.block-main > :first-child {
  flex: 1;
  min-width: 0;
}
.block-side {
  display: flex;
  gap: 6px;
  align-items: center;
  opacity: 0.85;
}
.reply-card {
  margin: 6px 0 4px;
  padding: 6px 10px;
  border-radius: var(--radius);
  background: var(--surface);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.reply-line {
  white-space: pre-wrap;
  color: var(--muted);
}
.quote {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.composer {
  margin: 6px 0 4px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.replies {
  margin-bottom: 12px;
}
.replies h3 {
  font-size: 13px;
  margin: 0 0 4px;
}
.diff pre {
  margin: 0;
  padding: 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12.5px;
}
.diff .add {
  background: var(--ok-soft);
  color: var(--ok);
}
.diff .del {
  background: var(--bad-soft);
  color: var(--bad);
  text-decoration: line-through;
}
.diff .same {
  color: var(--muted);
}
</style>

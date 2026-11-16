<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { diffLines } from 'diff';
import {
  isGeneralComment,
  previewBlockCount,
  splitBlocks,
  type SpecCommentDto,
  type TaskDetailDto,
} from '@ai-factory/shared';
import { api } from '../api';
import { time } from '../format';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ task: TaskDetailDto }>();
const emit = defineEmits<{ changed: [] }>();

const route = useRoute();
const selected = ref<number | null>(null);
const expanded = ref(false);
const view = ref<'document' | 'changes'>('document');
const composer = ref<string | null>(null);
const draft = ref('');
const generalDraft = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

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

const commentsOf = (blockId: string) =>
  props.task.comments.filter((c) => c.version === current.value?.version && c.blockId === blockId);
const generalComments = computed(() =>
  props.task.comments.filter((c) => c.version === current.value?.version && isGeneralComment(c)),
);
const replies = computed(() => props.task.comments.filter((c) => c.replyVersion === current.value?.version));
const openCount = computed(() => props.task.comments.filter((c) => c.state === 'open').length);
const openOld = computed(() =>
  props.task.comments.filter((c) => c.state === 'open' && c.version !== latest.value?.version),
);

const changes = computed(() =>
  current.value && previous.value ? diffLines(previous.value.content, current.value.content) : [],
);

const approved = computed(() => props.task.approvedSpec);

async function run(fn: () => Promise<unknown>) {
  busy.value = true;
  error.value = null;
  try {
    await fn();
    emit('changed');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

function openComposer(blockId: string) {
  composer.value = composer.value === blockId ? null : blockId;
  draft.value = '';
}

const addComment = (blockId: string) =>
  run(async () => {
    if (!current.value || !draft.value.trim()) return;
    await api.addComment(props.task.id, { version: current.value.version, blockId, body: draft.value.trim() });
    composer.value = null;
    draft.value = '';
  });
const addGeneralComment = () =>
  run(async () => {
    if (!current.value || !generalDraft.value.trim()) return;
    await api.addComment(props.task.id, {
      version: current.value.version,
      blockId: '',
      body: generalDraft.value.trim(),
    });
    generalDraft.value = '';
  });
const removeComment = (c: SpecCommentDto) => run(() => api.removeComment(props.task.id, c.id));
const resolveComment = (c: SpecCommentDto) => run(() => api.resolveComment(props.task.id, c.id));
const approve = () => run(() => api.approveSpec(props.task.id, current.value!.version));
const requestChanges = () => run(() => api.requestChanges(props.task.id));

/** The first line of a block that says something: a diagram shows its first line after the fence. */
const quoteOf = (text: string) =>
  !text ? 'General comment' : (text.split('\n').find((l) => l.trim() && !/^\s*```/.test(l)) ?? text);

const stateTone: Record<string, string> = { open: 'warn', answered: 'info', resolved: 'ok' };
</script>

<template>
  <section id="spec" class="card spec">
    <div class="spec-head">
      <h2>Spec</h2>
      <div class="versions">
        <button
          v-for="v in versions"
          :key="v.version"
          class="ver"
          :class="{ on: v.version === selected }"
          @click="selected = v.version"
        >
          v{{ v.version }}<span v-if="approved?.version === v.version" title="Approved"> ✓</span>
        </button>
      </div>
      <div class="views" v-if="previous">
        <button :class="{ on: view === 'document' }" @click="view = 'document'">Document</button>
        <button :class="{ on: view === 'changes' }" @click="view = 'changes'">
          Changes from v{{ previous.version }}
        </button>
      </div>
      <div class="grow"></div>
      <template v-if="reviewing">
        <button :disabled="busy || openCount === 0" @click="requestChanges">
          Request changes<span v-if="openCount"> ({{ openCount }})</span>
        </button>
        <button class="primary" :disabled="busy" @click="approve">Approve v{{ current?.version }}</button>
      </template>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="reviewing" class="hint">
      The spec waits for your review. Use 💬 next to a block to comment, or write a comment on the whole spec. "Request
      changes" sends all open comments to the agent in one run.
    </p>
    <p v-if="approved" class="sub small">
      Approved v{{ approved.version }}, committed to the task branch as <code>{{ approved.path }}</code>
      <template v-if="approved.sha !== 'simulated'"> at <code>{{ approved.sha.slice(0, 7) }}</code></template>.
    </p>
    <p v-if="current?.mermaidErrors.length" class="badge bad wrap">
      The factory found {{ current.mermaidErrors.length }} Mermaid diagrams that are not correct in v{{
        current.version
      }}.
    </p>
    <p v-if="current?.baseSha" class="sub small">
      Written on the base commit <code>{{ current.baseSha.slice(0, 7) }}</code> · {{ time(current.createdAt) }}
    </p>

    <div v-if="replies.length" class="replies">
      <h3>Replies of the agent in v{{ current?.version }}</h3>
      <div v-for="c in replies" :id="`reply-${c.id}`" :key="c.id" class="comment">
        <div class="quote">{{ quoteOf(c.blockText) }}</div>
        <div><b>{{ c.author }}</b> (v{{ c.version }}): {{ c.body }}</div>
        <div class="reply">↳ <b>agent</b>: {{ c.reply }}</div>
        <div class="row">
          <span class="badge" :class="stateTone[c.state]">{{ c.state }}</span>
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
      <pre
        v-for="(part, i) in changes"
        :key="i"
        :class="part.added ? 'add' : part.removed ? 'del' : 'same'"
      >{{ part.value }}</pre>
    </div>

    <div v-else class="blocks">
      <div v-if="generalComments.length || reviewing" class="general">
        <h3 v-if="generalComments.length">General comments</h3>
        <div v-for="c in generalComments" :id="`comment-${c.id}`" :key="c.id" class="comment">
          <div><b>{{ c.author }}</b> · <span class="sub">{{ time(c.createdAt) }}</span></div>
          <div class="body">{{ c.body }}</div>
          <div v-if="c.reply" class="reply">↳ <b>agent</b> (v{{ c.replyVersion }}): {{ c.reply }}</div>
          <div class="row">
            <span class="badge" :class="stateTone[c.state]">{{ c.state }}</span>
            <button v-if="c.state === 'open' && reviewing" class="small-btn" :disabled="busy" @click="removeComment(c)">
              Remove
            </button>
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
        <div v-if="reviewing" class="composer general-composer">
          <textarea
            v-model="generalDraft"
            rows="3"
            placeholder="Comment on the whole spec"
            @keydown.meta.enter="addGeneralComment"
          ></textarea>
          <div class="row">
            <button class="primary" :disabled="busy || !generalDraft.trim()" @click="addGeneralComment">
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
        class="block"
        :class="{
          commented: commentsOf(b.id).length,
          active: composer === b.id,
          fade: collapsible && !expanded && i === shownBlocks.length - 1,
        }"
      >
        <div class="block-main">
          <MarkdownBlock :text="b.text" :mermaid="b.kind === 'mermaid'" />
          <div class="block-side">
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
        <div v-for="c in commentsOf(b.id)" :id="`comment-${c.id}`" :key="c.id" class="comment">
          <div><b>{{ c.author }}</b> · <span class="sub">{{ time(c.createdAt) }}</span></div>
          <div class="body">{{ c.body }}</div>
          <div v-if="c.reply" class="reply">↳ <b>agent</b> (v{{ c.replyVersion }}): {{ c.reply }}</div>
          <div class="row">
            <span class="badge" :class="stateTone[c.state]">{{ c.state }}</span>
            <button v-if="c.state === 'open' && reviewing" class="small-btn" :disabled="busy" @click="removeComment(c)">
              Remove
            </button>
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
        <div v-if="composer === b.id" class="composer">
          <textarea
            v-model="draft"
            rows="3"
            placeholder="What must change in this block?"
            @keydown.meta.enter="addComment(b.id)"
          ></textarea>
          <div class="row">
            <button class="primary" :disabled="busy || !draft.trim()" @click="addComment(b.id)">Add comment</button>
            <button @click="composer = null">Cancel</button>
            <span class="sub small">⌘ Enter</span>
          </div>
        </div>
      </div>
      <button v-if="collapsible" class="small-btn more" @click="expanded = !expanded">
        {{ expanded ? 'Less' : 'More...' }}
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
.ver.on,
.views button.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.hint {
  background: var(--warn-soft);
  color: var(--warn);
  border-radius: 6px;
  padding: 8px 12px;
  margin: 0 0 10px;
}
.small {
  font-size: 12.5px;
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
.blocks {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.block {
  border-left: 3px solid transparent;
  padding: 4px 8px;
  border-radius: 4px;
}
.block:hover {
  background: var(--surface-2);
}
.block.fade {
  -webkit-mask-image: linear-gradient(to bottom, #000 40%, transparent);
  mask-image: linear-gradient(to bottom, #000 40%, transparent);
}
.more {
  align-self: flex-start;
  margin-top: 4px;
}
.block.commented {
  border-left-color: var(--warn);
}
.block.active {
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
.small-btn {
  padding: 1px 8px;
  font-size: 12.5px;
}
.comment {
  margin: 6px 0 4px 12px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--surface);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.comment .body {
  white-space: pre-wrap;
}
.reply {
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
.row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.composer {
  margin: 6px 0 4px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.composer textarea {
  font: inherit;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  resize: vertical;
}
.replies {
  margin-bottom: 12px;
}
.replies h3 {
  font-size: 13px;
  margin: 0 0 4px;
}
.replies .comment {
  margin-left: 0;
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

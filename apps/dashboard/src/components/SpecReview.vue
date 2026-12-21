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
  type TaskDetailDto,
} from '@ai-factory/shared';
import { api } from '../api';
import { canApprove, canRemoveComment } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { errorText, time } from '../format';
import { checkedPaths, repoRows, showsRepoChoice, toggleRepo } from '../repoChoice';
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
const chosenLang = ref<SpecLang>(readSpecLang(props.task.translationLangs));
const lang = computed<SpecLang>(() =>
  props.task.translationLangs.includes(chosenLang.value) ? chosenLang.value : 'en',
);
const setLang = (l: SpecLang) => {
  chosenLang.value = l;
  writeSpecLang(l);
  staged.value = null;
};
const composer = ref<string | null>(null);
const draft = ref('');
const generalDraft = ref('');
const staged = ref<{ key: string; english: string | null; error: string | null } | null>(null);
const englishText = ref('');
const translatingComment = ref(false);
const { busy, isPending, error, run } = useAsyncAction({
  revision: () => props.task,
  refresh: () => emit('changed'),
});

const me = useMe();
const approver = computed(() => canApprove(me.value, props.task.repo));
const versions = computed(() => props.task.specVersions);
const latest = computed(() => versions.value.at(-1) ?? null);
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

const maps = ref(new Map<string, Translations>());
const translating = ref(false);
const translationError = ref<string | null>(null);
const mapKey = computed(() =>
  current.value ? `${lang.value}:${current.value.version}:${replies.value.length}` : null,
);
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
      if (mapKey.value === key && lang.value === l) translationError.value = errorText(e);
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
  if (part.added) return 'bg-success/10 text-success';
  if (part.removed) return 'bg-error/10 text-error line-through';
  return 'text-muted';
}

const approved = computed(() => props.task.approvedSpec);

function blockClass(blockId: string, index: number) {
  const fade = collapsible.value && !expanded.value && index === shownBlocks.value.length - 1;
  let tone = 'border-transparent hover:bg-elevated';
  if (composer.value === blockId) tone = 'border-primary bg-primary/10';
  else if (commentsOf(blockId).length) tone = 'border-warning hover:bg-elevated';
  return [tone, { 'mask-[linear-gradient(to_bottom,black_40%,transparent)]': fade }];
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
  extra: { bodyOriginal?: string; lang?: string; translated?: boolean },
) =>
  run(async () => {
    if (!current.value || !body.trim()) return;
    await api.addComment(props.task.id, { version: current.value.version, blockId, body: body.trim(), ...extra });
    text.value = '';
    staged.value = null;
    if (blockId) composer.value = null;
  }, `comment:${blockId}`);

const addComment = async (blockId: string, text: Ref<string>) => {
  const original = text.value.trim();
  if (!current.value || !original) return;
  if (lang.value === 'en') return saveComment(blockId, text, original, {});
  translatingComment.value = true;
  const l = lang.value;
  try {
    const { text: english } = await api.translateComment(props.task.id, original, l);
    if (lang.value === l) {
      englishText.value = english;
      staged.value = { key: blockId, english, error: null };
    }
  } catch (e) {
    if (lang.value === l) staged.value = { key: blockId, english: null, error: errorText(e) };
  } finally {
    translatingComment.value = false;
  }
};
const saveEnglish = (blockId: string, text: Ref<string>) =>
  saveComment(blockId, text, englishText.value, { bodyOriginal: text.value.trim(), lang: lang.value });
const saveUntranslated = (blockId: string, text: Ref<string>) =>
  saveComment(blockId, text, text.value, { bodyOriginal: text.value.trim(), lang: lang.value, translated: false });
const stagedFor = (key: string) => (staged.value?.key === key ? staged.value : null);
const commentOnSpec = () => addComment('', generalDraft);
const commentOnBlock = (blockId: string) => addComment(blockId, draft);
const saveEnglishOnSpec = () => saveEnglish('', generalDraft);
const saveEnglishOnBlock = (blockId: string) => saveEnglish(blockId, draft);
const saveUntranslatedOnSpec = () => saveUntranslated('', generalDraft);
const saveUntranslatedOnBlock = (blockId: string) => saveUntranslated(blockId, draft);
const removeComment = (c: SpecCommentDto) => run(() => api.removeComment(props.task.id, c.id), `remove:${c.id}`);
const resolveComment = (c: SpecCommentDto) => run(() => api.resolveComment(props.task.id, c.id), `resolve:${c.id}`);
const editedRepos = ref<string[] | null>(null);
watch(
  () => latest.value?.version,
  () => {
    editedRepos.value = null;
  },
);
const repoChoice = computed(() => reviewing.value && showsRepoChoice(props.task));
const rows = computed(() => repoRows(props.task.withChoices, current.value, editedRepos.value));
const approve = () => {
  const version = current.value?.version;
  if (version === undefined) return;
  const repos = repoChoice.value ? checkedPaths(rows.value) : undefined;
  return run(() => api.approveSpec(props.task.id, version, repos), 'approve');
};
const requestChanges = () => run(() => api.requestChanges(props.task.id), 'requestChanges');
const sendAnswers = (answers: AnswerQuestionsRequest['answers']) => {
  const version = current.value?.version;
  if (version === undefined) return;
  return run(() => api.answerQuestions(props.task.id, { version, answers }), 'answers');
};

const APPROVED_BY: Record<SpecApprovalKind, string> = {
  person: 'by a person',
  auto: 'automatically',
  no_questions: 'automatically: the agent had no open questions',
  timeout: 'automatically: no answer before the timeout, so the factory took the recommended options',
};

const quoteOf = (text: string) =>
  !text ? 'General comment' : (text.split('\n').find((l) => l.trim() && !/^\s*```/.test(l)) ?? text);

const STATE_COLOR: Record<SpecCommentState, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  answered: 'info',
  resolved: 'success',
};

const versionTabs = computed(() =>
  versions.value.map((v) => ({
    label: `v${v.version}`,
    value: v.version,
    approved: approved.value?.version === v.version,
  })),
);
const langTabs = computed(() =>
  ['en', ...props.task.translationLangs].map((l) => ({ label: l.toUpperCase(), value: l })),
);
const viewTabs = computed(() => [
  { label: 'Document', value: 'document' },
  { label: `Changes from v${previous.value?.version}`, value: 'changes' },
]);
</script>

<template>
  <UCard id="spec" class="mb-3.5" :ui="{ body: 'flex flex-col gap-2.5' }">
    <div class="flex flex-wrap items-center gap-2.5">
      <h2 class="text-[15px] font-semibold text-highlighted">{{ task.kind === 'epic' ? 'Plan' : 'Spec' }}</h2>
      <UTabs
        :model-value="selected ?? undefined"
        :items="versionTabs"
        :content="false"
        size="xs"
        aria-label="Spec version"
        @update:model-value="selected = Number($event)"
      >
        <template #trailing="{ item }">
          <UIcon v-if="item.approved" name="i-lucide-check" class="size-3.5 text-success" aria-label="Approved" />
        </template>
      </UTabs>
      <UTabs
        v-if="task.translationLangs.length"
        :model-value="lang"
        :items="langTabs"
        :content="false"
        size="xs"
        aria-label="Language"
        @update:model-value="setLang($event as SpecLang)"
      />
      <span v-if="translating" class="text-xs text-muted">Translating…</span>
      <span v-if="translationError" class="text-xs text-error">{{ translationError }}</span>
      <UTabs v-if="previous" v-model="view" :items="viewTabs" :content="false" size="xs" aria-label="View" />
      <div class="flex-1"></div>
      <UPopover v-if="reviewing" mode="hover" :content="{ align: 'end' }">
        <UButton color="neutral" variant="ghost" size="sm" icon="i-lucide-info" aria-label="How to review" />
        <template #content>
          <div class="flex max-w-80 flex-col gap-2 p-3 text-sm">
            <p class="font-semibold text-highlighted">How to review</p>
            <p>
              Click <UIcon name="i-lucide-message-square" class="size-4 text-muted" /> next to a block to comment on it,
              or write a comment on the whole {{ task.kind === 'epic' ? 'plan' : 'spec' }}.
            </p>
            <p>"Request changes" sends all open comments to the agent in one run.</p>
          </div>
        </template>
      </UPopover>
      <template v-if="reviewing && approver">
        <UButton
          color="neutral"
          variant="outline"
          :disabled="busy || openCount === 0"
          :label="openCount ? `Request changes (${openCount})` : 'Request changes'"
          :loading="isPending('requestChanges')"
          @click="requestChanges"
        />
        <UButton
          :disabled="busy"
          :loading="isPending('approve')"
          :label="`Approve v${current?.version}`"
          @click="approve"
        />
      </template>
    </div>

    <fieldset v-if="repoChoice && approver" class="flex flex-col gap-1 text-sm" :disabled="busy">
      <legend class="text-xs text-muted">Repositories for the next runs</legend>
      <label v-for="row in rows" :key="row.path" class="flex items-center gap-2">
        <input
          type="checkbox"
          :checked="row.checked"
          :disabled="row.locked"
          @change="editedRepos = toggleRepo(rows, row.path)"
        >
        <code>{{ row.path }}</code>
        <span class="text-muted">{{ row.repo }}</span>
        <span v-if="row.locked" class="text-xs text-muted">always in the runs</span>
      </label>
    </fieldset>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <p v-if="approved" class="text-xs text-muted">
      Approved v{{ approved.version
      }}<template v-if="approved.by === 'person' && approved.userName"> by {{ approved.userName }}</template
      ><template v-else-if="approved.by"> {{ APPROVED_BY[approved.by] }}</template>, committed to the task branch as
      <code>{{ approved.path }}</code>
      <template v-if="approved.sha !== 'simulated'"> at <code>{{ shortSha(approved.sha) }}</code></template>.
    </p>
    <UAlert
      v-if="current?.mermaidErrors.length"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="`The factory found ${current.mermaidErrors.length} Mermaid diagrams that are not correct in v${current.version}.`"
    />
    <p v-if="current?.baseSha" class="text-xs text-muted">
      Written on the base commit <code>{{ shortSha(current.baseSha) }}</code> · {{ time(current.createdAt) }}
    </p>

    <UAlert
      v-if="reviewing && current && current.questions === null"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="`The agent wrote no correct list of open questions for v${current.version}. Review the ${task.kind === 'epic' ? 'plan' : 'spec'}.`"
    />
    <SpecQuestions
      v-if="current"
      :spec="current"
      :translations="translations"
      :editable="reviewing"
      :busy="busy"
      :sending="isPending('answers')"
      @send="sendAnswers"
    />

    <div v-if="replies.length" class="flex flex-col gap-1.5">
      <h3 class="text-[13px] font-semibold text-highlighted">Replies of the agent in v{{ current?.version }}</h3>
      <div
        v-for="c in replies"
        :id="`reply-${c.id}`"
        :key="c.id"
        class="flex flex-col gap-1 border border-default bg-default px-2.5 py-1.5 github:rounded-md"
      >
        <div class="truncate font-mono text-xs text-muted">{{ quoteOf(c.blockText) }}</div>
        <div><b>{{ c.author }}</b> (v{{ c.version }}): {{ c.body }}</div>
        <div class="whitespace-pre-wrap text-muted">↳ <b>agent</b>: {{ translated(c.reply ?? '', translations) }}</div>
        <div class="flex flex-wrap items-center gap-1.5">
          <UBadge :color="STATE_COLOR[c.state]" variant="subtle" :label="c.state" />
          <UButton
            v-if="c.state === 'answered' && inReview"
            size="xs"
            color="neutral"
            variant="outline"
            label="Resolve"
            :disabled="busy"
            :loading="isPending(`resolve:${c.id}`)"
            @click="resolveComment(c)"
          />
        </div>
      </div>
    </div>

    <UAlert
      v-if="reviewing && openOld.length"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="`${openOld.length} open comments on earlier versions also go to the next run.`"
    />

    <UEmpty
      v-if="!current"
      variant="naked"
      icon="i-lucide-file-text"
      title="The spec comes after the first spec run."
    />

    <div v-else-if="view === 'changes' && previous" class="font-mono text-[12.5px]">
      <pre
        v-for="(part, i) in changes"
        :key="i"
        class="px-2 whitespace-pre-wrap wrap-anywhere"
        :class="partClass(part)"
      >{{ part.value }}</pre>
    </div>

    <div v-else class="flex flex-col">
      <div v-if="generalComments.length || reviewing" class="mb-2.5">
        <h3 v-if="generalComments.length" class="mb-1 text-[13px] font-semibold text-highlighted">General comments</h3>
        <SpecComment
          v-for="c in generalComments"
          :key="c.id"
          :comment="c"
          :can-remove="c.state === 'open' && reviewing && canRemoveComment(me, task.repo, c.mine)"
          :can-resolve="c.state === 'answered' && inReview"
          :busy="busy"
          :removing="isPending(`remove:${c.id}`)"
          :resolving="isPending(`resolve:${c.id}`)"
          :translations="translations"
          :lang="lang"
          @remove="removeComment(c)"
          @resolve="resolveComment(c)"
        />
        <div v-if="reviewing" class="mt-1.5 mb-1 flex flex-col gap-1.5">
          <UTextarea
            v-model="generalDraft"
            :rows="3"
            :readonly="!!stagedFor('')"
            placeholder="Comment on the whole spec"
            class="w-full"
            @keydown.meta.enter="commentOnSpec()"
          />
          <div v-if="stagedFor('')" class="flex flex-col gap-1.5">
            <template v-if="stagedFor('')?.english !== null">
              <div class="text-xs text-muted">English text for the agent. Check it and correct it.</div>
              <UTextarea v-model="englishText" :rows="3" class="w-full" />
            </template>
            <UAlert v-else color="error" variant="subtle" :title="stagedFor('')?.error ?? ''" />
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                v-if="stagedFor('')?.english !== null"
                label="Save"
                :disabled="busy || !englishText.trim()"
                :loading="isPending('comment:')"
                @click="saveEnglishOnSpec()"
              />
              <UButton
                v-else
                label="Save untranslated"
                :disabled="busy"
                :loading="isPending('comment:')"
                @click="saveUntranslatedOnSpec()"
              />
              <UButton color="neutral" variant="outline" label="Back" @click="staged = null" />
            </div>
          </div>
          <div v-if="!stagedFor('')" class="flex flex-wrap items-center gap-2">
            <UButton
              label="Add comment"
              :disabled="busy || translatingComment || !generalDraft.trim()"
              :loading="(translatingComment && staged === null) || isPending('comment:')"
              @click="commentOnSpec()"
            />
            <span class="flex items-center gap-0.5"><UKbd value="⌘" /><UKbd value="Enter" /></span>
          </div>
        </div>
      </div>
      <div
        v-for="(b, i) in shownBlocks"
        :id="`block-${b.id}`"
        :key="b.id"
        class="border-l-3 px-2 py-1"
        :class="blockClass(b.id, i)"
      >
        <div class="flex items-start gap-2.5">
          <MarkdownBlock
            class="min-w-0 flex-1"
            :text="blockView(b, translations).text"
            :mermaid="b.kind === 'mermaid'"
          />
          <div class="flex items-center gap-1.5">
            <UTooltip v-if="blockView(b, translations).untranslated" text="No translation">
              <UBadge color="neutral" variant="subtle" label="EN" />
            </UTooltip>
            <UTooltip v-if="previous && !previousHashes.has(b.hash)" text="New or changed after the last version">
              <UBadge color="info" variant="subtle" label="changed" />
            </UTooltip>
            <UTooltip v-if="reviewing" text="Comment on this block">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-message-square"
                aria-label="Comment on this block"
                @click="openComposer(b.id)"
              />
            </UTooltip>
          </div>
        </div>
        <SpecComment
          v-for="c in commentsOf(b.id)"
          :key="c.id"
          :comment="c"
          :can-remove="c.state === 'open' && reviewing && canRemoveComment(me, task.repo, c.mine)"
          :can-resolve="c.state === 'answered' && inReview"
          :busy="busy"
          :removing="isPending(`remove:${c.id}`)"
          :resolving="isPending(`resolve:${c.id}`)"
          :translations="translations"
          :lang="lang"
          @remove="removeComment(c)"
          @resolve="resolveComment(c)"
        />
        <div v-if="composer === b.id" class="mt-1.5 mb-1 ml-3 flex flex-col gap-1.5">
          <UTextarea
            v-model="draft"
            :rows="3"
            :readonly="!!stagedFor(b.id)"
            placeholder="What must change in this block?"
            class="w-full"
            @keydown.meta.enter="commentOnBlock(b.id)"
          />
          <div v-if="stagedFor(b.id)" class="flex flex-col gap-1.5">
            <template v-if="stagedFor(b.id)?.english !== null">
              <div class="text-xs text-muted">English text for the agent. Check it and correct it.</div>
              <UTextarea v-model="englishText" :rows="3" class="w-full" />
            </template>
            <UAlert v-else color="error" variant="subtle" :title="stagedFor(b.id)?.error ?? ''" />
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                v-if="stagedFor(b.id)?.english !== null"
                label="Save"
                :disabled="busy || !englishText.trim()"
                :loading="isPending(`comment:${b.id}`)"
                @click="saveEnglishOnBlock(b.id)"
              />
              <UButton
                v-else
                label="Save untranslated"
                :disabled="busy"
                :loading="isPending(`comment:${b.id}`)"
                @click="saveUntranslatedOnBlock(b.id)"
              />
              <UButton color="neutral" variant="outline" label="Back" @click="staged = null" />
            </div>
          </div>
          <div v-if="!stagedFor(b.id)" class="flex flex-wrap items-center gap-2">
            <UButton
              label="Add comment"
              :disabled="busy || translatingComment || !draft.trim()"
              :loading="(translatingComment && staged === null) || isPending(`comment:${b.id}`)"
              @click="commentOnBlock(b.id)"
            />
            <UButton
              color="neutral"
              variant="outline"
              label="Cancel"
              @click="
                composer = null;
                staged = null;
              "
            />
            <span class="flex items-center gap-0.5"><UKbd value="⌘" /><UKbd value="Enter" /></span>
          </div>
        </div>
      </div>
      <UButton
        v-if="collapsible"
        block
        color="neutral"
        variant="soft"
        class="mt-1 font-semibold"
        :aria-expanded="expanded"
        :trailing-icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
        :label="
          expanded
            ? 'Show less'
            : `Show the full ${task.kind === 'epic' ? 'plan' : 'spec'} (${blocks.length - previewCount} more blocks)`
        "
        @click="expanded = !expanded"
      />
    </div>
  </UCard>
</template>

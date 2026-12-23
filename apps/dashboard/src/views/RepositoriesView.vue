<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CheckStatus, RepositoryDto, RunnerDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { isAdmin } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { ago } from '../format';
import BootstrapButton from '../components/repositories/BootstrapButton.vue';
import OnboardingReport from '../components/repositories/OnboardingReport.vue';
import EnvironmentCheck from '../components/repositories/EnvironmentCheck.vue';
import ExportDialog from '../components/repositories/ExportDialog.vue';
import ImportDialog from '../components/repositories/ImportDialog.vue';
import RemoveDialog from '../components/repositories/RemoveDialog.vue';
import RepositoryDialog, { type DialogMode } from '../components/repositories/RepositoryDialog.vue';
import { agentNames, loadAgents } from '../agents';
import { factoryFacts, type Item, runnerLabels } from '../repositories';

const me = useMe();
const repos = ref<RepositoryDto[]>([]);
const runners = ref<RunnerDto[]>([]);
const { busy: checking, error, run, load } = useAsyncAction();

const refresh = () =>
  load(async () => {
    [repos.value, runners.value] = await Promise.all([api.repositories(), api.runners(), loadAgents(true)]);
  });
useChanges(['repositories', 'runners'], refresh);
const fileText = ref('');
const readOnly = ref(false);
const schema = ref<Record<string, unknown> | null>(null);
const facts = computed(() => factoryFacts(fileText.value));
const agents = computed(() => agentNames());
const labels = computed(() => runnerLabels(runners.value));

const loadFile = async () => {
  const [file, schemas] = await Promise.all([api.settings(), api.settingsSchema().catch(() => null)]);
  fileText.value = file.text;
  readOnly.value = file.readOnly;
  schema.value = schemas?.repository ?? null;
};
const reloadFile = async () => {
  const file = await api.settings();
  fileText.value = file.text;
  readOnly.value = file.readOnly;
};

watch(
  () => isAdmin(me.value),
  (admin) => {
    if (admin) void load(loadFile);
  },
  { immediate: true },
);

type Dialog =
  | { kind: 'repository'; mode: DialogMode; item?: Item }
  | { kind: 'remove'; repo: string }
  | { kind: 'export'; repo?: string }
  | { kind: 'import' };
const dialog = ref<Dialog | null>(null);

const itemOf = (repo: string): Item | undefined => facts.value.items.find((i) => i.repo === repo);
const openItem = (mode: DialogMode, repo: string) => {
  const item = itemOf(repo);
  if (item) dialog.value = { kind: 'repository', mode, item };
};

async function saved() {
  dialog.value = null;
  await Promise.all([refresh(), load(reloadFile)]);
}

const matching = (r: RepositoryDto) => runners.value.filter((x) => r.runners.includes(x.name));

async function recheck() {
  if (await run(() => api.recheck())) await refresh();
}

const ICON: Record<CheckStatus, string> = {
  ok: 'i-lucide-check',
  fail: 'i-lucide-x',
  note: 'i-lucide-info',
  unknown: 'i-lucide-circle-help',
};
const COLOR: Record<CheckStatus, 'success' | 'error' | 'info' | 'neutral'> = {
  ok: 'success',
  fail: 'error',
  note: 'info',
  unknown: 'neutral',
};
</script>

<template>
  <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
    <h1 class="text-xl font-semibold">Repositories</h1>
    <div v-if="isAdmin(me)" class="flex flex-wrap gap-2">
      <UButton icon="i-lucide-plus" label="Add repository" @click="dialog = { kind: 'repository', mode: 'add' }" />
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-download"
        label="Export"
        @click="dialog = { kind: 'export' }"
      />
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-upload"
        label="Import"
        @click="dialog = { kind: 'import' }"
      />
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-refresh-cw"
        :loading="checking"
        :label="checking ? 'Checking…' : 'Check again'"
        @click="recheck"
      />
    </div>
  </div>
  <p class="mb-4 text-muted">
    The list comes from <code>factory.yaml</code>. Tokens and App keys stay in environment variables.
  </p>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <UCard v-for="r in repos" :key="r.repo" class="mb-3" :ui="{ body: 'flex flex-col gap-2.5 sm:p-4' }">
    <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 class="text-[15px] font-semibold">
        <a :href="`https://github.com/${r.repo}`" target="_blank" rel="noopener" class="text-primary hover:underline">{{
          r.repo
        }}</a>
      </h2>
      <span class="flex flex-wrap items-center gap-1.5 text-muted">
        label <code>{{ r.label }}</code> · <code>{{ r.auth }}</code>
        <UBadge
          :color="r.authPresent ? 'success' : 'error'"
          variant="subtle"
          :label="r.authPresent ? 'set' : 'not set'"
        />
      </span>
    </div>
    <div class="flex flex-wrap items-center gap-1.5 text-muted">
      runs on
      <template v-if="r.runsOn.length">
        <UBadge v-for="l in r.runsOn" :key="l" color="neutral" variant="soft" :label="l" />
      </template>
      <UBadge v-else color="error" variant="subtle" label="none" />
    </div>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted">
      <template v-if="matching(r).length">
        runners
        <span v-for="x in matching(r)" :key="x.name" class="inline-flex items-center gap-1.5">
          <code>{{ x.name }}</code> {{ x.busy }}/{{ x.slots }}
          <UBadge :color="x.state === 'online' ? 'success' : 'error'" variant="subtle" :label="x.state" />
          <UBadge v-if="x.power" color="neutral" variant="soft" :label="x.power.state" />
        </span>
      </template>
      <span v-else class="text-error">No runners</span>
    </div>
    <ul class="grid gap-2">
      <li v-for="c in r.checks" :key="c.id" class="flex items-start gap-2.5">
        <UBadge :color="COLOR[c.status]" variant="subtle" :icon="ICON[c.status]" square class="shrink-0" />
        <div>
          <div>{{ c.title }}</div>
          <div class="text-xs text-muted">{{ c.detail }}</div>
        </div>
      </li>
      <li v-if="r.checks.length === 0" class="text-muted">No check results yet.</li>
    </ul>
    <EnvironmentCheck :repo="r.repo" :report="r.environmentCheck" :admin="isAdmin(me)" />
    <OnboardingReport v-if="r.onboarding" :report="r.onboarding" />
    <div v-if="isAdmin(me)" class="flex flex-wrap items-center gap-2">
      <UButton size="xs" color="neutral" variant="outline" label="Edit" @click="openItem('edit', r.repo)" />
      <UButton size="xs" color="neutral" variant="outline" label="Duplicate" @click="openItem('duplicate', r.repo)" />
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        label="Export"
        @click="dialog = { kind: 'export', repo: r.repo }"
      />
      <UButton
        size="xs"
        color="error"
        variant="outline"
        label="Remove"
        @click="dialog = { kind: 'remove', repo: r.repo }"
      />
      <BootstrapButton :repo="r.repo" :checks="r.checks" :write="facts.write" :onboarding="r.onboarding" />
    </div>
    <div class="text-xs text-muted">
      Checked {{ ago(r.checkedAt) }} · polled {{ ago(r.lastPollAt) }}
      <span v-if="r.lastPollError" class="text-error"> · poll error: {{ r.lastPollError }}</span>
    </div>
  </UCard>
  <template v-if="isAdmin(me) && dialog">
    <RepositoryDialog
      v-if="dialog.kind === 'repository'"
      :mode="dialog.mode"
      :item="dialog.item"
      :facts="facts"
      :agents="agents"
      :runner-labels="labels"
      :schema="schema"
      :reload="reloadFile"
      :read-only="readOnly"
      @close="dialog = null"
      @saved="saved"
    />
    <RemoveDialog
      v-else-if="dialog.kind === 'remove'"
      :repo="dialog.repo"
      :reload="reloadFile"
      :read-only="readOnly"
      @close="dialog = null"
      @saved="saved"
    />
    <ExportDialog
      v-else-if="dialog.kind === 'export'"
      :all="repos.map((r) => r.repo)"
      :selected="dialog.repo ? [dialog.repo] : undefined"
      @close="dialog = null"
    />
    <ImportDialog
      v-else
      :file-text="fileText"
      :reload="reloadFile"
      :read-only="readOnly"
      @close="dialog = null"
      @saved="saved"
    />
  </template>
</template>

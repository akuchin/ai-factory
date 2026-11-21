<script setup lang="ts">
import { ref } from 'vue';
import type { CheckStatus, RepositoryDto, RunnerDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { isAdmin } from '../auth';
import { useMe } from '../composables/useMe';
import { useAsyncAction } from '../composables/useAsyncAction';
import { ago } from '../format';

const me = useMe();
const repos = ref<RepositoryDto[]>([]);
const runners = ref<RunnerDto[]>([]);
const { busy: checking, error, run, load } = useAsyncAction();

const refresh = () =>
  load(async () => {
    [repos.value, runners.value] = await Promise.all([api.repositories(), api.runners()]);
  });
useChanges(['repositories', 'runners'], refresh);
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
    <UButton
      v-if="isAdmin(me)"
      color="neutral"
      variant="outline"
      icon="i-lucide-refresh-cw"
      :loading="checking"
      :label="checking ? 'Checking…' : 'Check again'"
      @click="recheck"
    />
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
    <div class="text-xs text-muted">
      Checked {{ ago(r.checkedAt) }} · polled {{ ago(r.lastPollAt) }}
      <span v-if="r.lastPollError" class="text-error"> · poll error: {{ r.lastPollError }}</span>
    </div>
  </UCard>
</template>

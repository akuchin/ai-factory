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

const ICON: Record<CheckStatus, string> = { ok: '✓', fail: '✗', note: 'i', unknown: '?' };
const TONE: Record<CheckStatus, string> = { ok: 'ok', fail: 'bad', note: 'info', unknown: '' };
</script>

<template>
  <div class="page-head">
    <h1>Repositories</h1>
    <button v-if="isAdmin(me)" :disabled="checking" @click="recheck">
      {{ checking ? 'Checking…' : 'Check again' }}
    </button>
  </div>
  <p class="sub">The list comes from <code>factory.yaml</code>. Tokens and App keys stay in environment variables.</p>
  <p v-if="error" class="error-box">{{ error }}</p>
  <section v-for="r in repos" :key="r.repo" class="card repo">
    <div class="head">
      <h2><a :href="`https://github.com/${r.repo}`" target="_blank" rel="noopener">{{ r.repo }}</a></h2>
      <span class="sub">
        label <code>{{ r.label }}</code> · <code>{{ r.auth }}</code>
        <span class="badge" :class="r.authPresent ? 'ok' : 'bad'">{{ r.authPresent ? 'set' : 'not set' }}</span>
      </span>
    </div>
    <div class="sub">
      runs on
      <template v-if="r.runsOn.length"><code v-for="l in r.runsOn" :key="l" class="repo-label">{{ l }}</code></template>
      <template v-else>none</template>
    </div>
    <div class="sub">
      <template v-if="matching(r).length">
        runners
        <span v-for="x in matching(r)" :key="x.name" class="runner-ref">
          <code>{{ x.name }}</code> {{ x.busy }}/{{ x.slots }}
          <span class="badge" :class="x.state === 'online' ? 'ok' : 'bad'">{{ x.state }}</span>
          <span v-if="x.power" class="badge">{{ x.power.state }}</span>
        </span>
      </template>
      <span v-else class="bad">No runners</span>
    </div>
    <ul class="checks">
      <li v-for="c in r.checks" :key="c.id">
        <span class="icon badge" :class="TONE[c.status]">{{ ICON[c.status] }}</span>
        <div>
          <div>{{ c.title }}</div>
          <div class="sub small">{{ c.detail }}</div>
        </div>
      </li>
      <li v-if="r.checks.length === 0" class="sub">No check results yet.</li>
    </ul>
    <div class="sub small">
      Checked {{ ago(r.checkedAt) }} · polled {{ ago(r.lastPollAt) }}
      <span v-if="r.lastPollError" class="bad"> · poll error: {{ r.lastPollError }}</span>
    </div>
  </section>
</template>

<style scoped>
.repo-label,
.runner-ref {
  margin-right: 8px;
}
.repo {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
}
.checks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.checks li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.icon {
  width: 22px;
  height: 22px;
  justify-content: center;
  padding: 0;
  font-weight: 700;
}
</style>

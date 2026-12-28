<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { api, type EnvironmentBranch } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { environmentButton } from '../../repositories';
import { useChoice } from '../../composables/useChoice';

const props = defineProps<{ repo: string; report: EnvironmentCheckReport | null; admin: boolean }>();

const { busy, error, run } = useAsyncAction();
const branch = useChoice<EnvironmentBranch>(['default', 'bootstrap'], 'default');
const hasBootstrapPr = ref(false);
const button = computed(() => environmentButton(props.report, props.admin));

watchEffect(() => {
  if (!props.admin) return;
  api
    .bootstrapPr(props.repo)
    .then((answer) => {
      hasBootstrapPr.value = answer.pr !== null;
      if (!hasBootstrapPr.value) branch.value = 'default';
    })
    .catch(() => {
      hasBootstrapPr.value = false;
    });
});

const start = () => run(async () => void (await api.startEnvironmentCheck(props.repo, branch.value)));

const STATUS_COLOR = { ok: 'success', fail: 'error', skipped: 'neutral' } as const;
</script>

<template>
  <div class="grid gap-2">
    <span v-if="button.shown" class="inline-flex flex-wrap items-center gap-2">
      <USelect
        v-if="hasBootstrapPr"
        v-model="branch"
        size="xs"
        :items="[
          { label: 'Default branch', value: 'default' },
          { label: 'Bootstrap branch (no secrets)', value: 'bootstrap' },
        ]"
        value-key="value"
        :disabled="button.disabled"
      />
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :disabled="button.disabled || busy"
        :loading="button.disabled || busy"
        :label="button.label"
        @click="start"
      />
      <span v-if="error" class="text-xs text-error">{{ error }}</span>
    </span>
    <div v-if="report && report.state !== 'running'" class="grid gap-1.5 text-xs">
      <div class="text-muted">
        Environment check on {{ report.branch === 'bootstrap' ? 'the bootstrap branch' : 'the default branch'
        }}<span v-if="report.runner"> on runner <code>{{ report.runner }}</code></span
        ><span v-if="report.image">, image <code>{{ report.image }}</code></span>. Project secrets:
        {{ report.secrets ? 'yes' : 'no' }}.
      </div>
      <div v-if="report.error" class="text-error">{{ report.error }}</div>
      <ul class="grid gap-1.5">
        <li v-for="s in report.steps" :key="s.id" class="grid gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge :color="STATUS_COLOR[s.status]" variant="subtle" :label="s.status" />
            <strong>{{ s.id }}</strong>
            <span class="text-muted">
              <template v-if="s.exitCode !== null">exit code {{ s.exitCode }}, </template>{{ s.seconds }} s
            </span>
            <span class="text-muted">{{ s.detail }}</span>
          </div>
          <pre v-if="s.tail.length" class="overflow-x-auto rounded bg-elevated p-2">{{ s.tail.join('\n') }}</pre>
          <ul v-if="s.findings.length" class="list-disc pl-5">
            <li v-for="(f, i) in s.findings" :key="i">
              {{ f.title }}<span v-if="f.file"> ({{ f.file }}<template v-if="f.line">:{{ f.line }}</template>)</span>
            </li>
          </ul>
        </li>
      </ul>
      <div v-if="report.notFound.length">
        <div class="text-muted">Lines with "not found":</div>
        <pre class="overflow-x-auto rounded bg-elevated p-2">{{ report.notFound.join('\n') }}</pre>
      </div>
    </div>
  </div>
</template>

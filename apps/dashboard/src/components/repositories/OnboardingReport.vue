<script setup lang="ts">
import type { OnboardingReport } from '@ai-factory/shared';
import { onboardingProgress } from '../../repositories';

defineProps<{ report: OnboardingReport }>();

const COLOR = { running: 'info', passed: 'success', unresolved: 'warning', error: 'error' } as const;
</script>

<template>
  <div class="grid gap-1.5 text-xs">
    <div class="flex flex-wrap items-center gap-2">
      <UBadge :color="COLOR[report.state]" variant="subtle" :label="report.state" />
      <span class="text-muted">{{ report.state === 'running' ? onboardingProgress(report) : 'Onboarding run' }}</span>
      <a v-if="report.pr" :href="report.pr.url" target="_blank" rel="noopener" class="text-primary hover:underline"
        >{{ report.pr.draft ? 'Draft PR' : 'PR' }} #{{ report.pr.number }}</a
      >
    </div>
    <div v-if="report.error" class="text-error">{{ report.error }}</div>
    <template v-if="report.state !== 'running'">
      <ul v-if="report.rounds.length" class="list-disc pl-5">
        <li v-for="r in report.rounds" :key="r.round">
          Round {{ r.round }}: {{ r.result }}
          <span v-if="r.errors.length" class="whitespace-pre-wrap text-muted">{{ r.errors.join('\n') }}</span>
        </li>
      </ul>
      <template
        v-for="list in [
          { title: 'Open problems', notes: report.problems },
          { title: 'Decisions for a person', notes: report.decisions },
        ]"
        :key="list.title"
      >
        <div v-if="list.notes.length">
          <strong>{{ list.title }}</strong>
          <ul class="list-disc pl-5">
            <li v-for="(n, i) in list.notes" :key="i">
              {{ n.title }}: <span class="whitespace-pre-wrap text-muted">{{ n.detail }}</span>
            </li>
          </ul>
        </div>
      </template>
    </template>
  </div>
</template>

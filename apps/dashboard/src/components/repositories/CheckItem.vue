<script setup lang="ts">
import type { CheckStatus, RepoCheck } from '@ai-factory/shared';

defineProps<{ check: RepoCheck }>();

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
  <li class="flex items-start gap-2.5">
    <UBadge :color="COLOR[check.status]" variant="subtle" :icon="ICON[check.status]" square class="shrink-0" />
    <div>
      <div>{{ check.title }}</div>
      <div class="text-xs text-muted">{{ check.detail }}</div>
    </div>
  </li>
</template>

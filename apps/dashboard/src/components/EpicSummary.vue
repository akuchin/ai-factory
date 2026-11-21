<script setup lang="ts">
import { computed } from 'vue';
import type { TaskDto } from '@ai-factory/shared';
import { epicChip, epicSummary } from '../epic';

const props = defineProps<{ all: TaskDto[] }>();
const chip = computed(() => epicChip(epicSummary(props.all)));
</script>

<template>
  <UBadge color="secondary" variant="subtle" class="whitespace-nowrap"
    >{{ chip.text }}<template v-if="chip.needYou"> · <b class="text-warning">{{ chip.needYou }}</b></template></UBadge
  >
</template>

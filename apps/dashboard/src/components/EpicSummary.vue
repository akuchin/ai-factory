<script setup lang="ts">
import { computed } from 'vue';
import type { TaskDto } from '@ai-factory/shared';
import { epicChip, epicSummary } from '../epic';

const props = defineProps<{ all: TaskDto[] }>();
const chip = computed(() => epicChip(epicSummary(props.all)));
</script>

<template>
  <span class="badge epic-chip"
    >{{ chip.text }}<template v-if="chip.needYou"> · <b class="warn-text">{{ chip.needYou }}</b></template></span
  >
</template>

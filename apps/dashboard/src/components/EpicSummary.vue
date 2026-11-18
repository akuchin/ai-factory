<script setup lang="ts">
import { computed } from 'vue';
import type { TaskDto } from '@ai-factory/shared';
import { epicSummary } from '../epic';

const props = defineProps<{ all: TaskDto[] }>();
const s = computed(() => epicSummary(props.all));
</script>

<template>
  <div class="sub small">
    {{ s.merged }}/{{ s.total }} merged<template v-if="s.needYou > 0">
      · <b class="warn-text">{{ s.needYou }} need you</b></template
    >
  </div>
</template>

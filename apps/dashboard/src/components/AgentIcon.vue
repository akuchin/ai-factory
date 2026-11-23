<script setup lang="ts">
import { computed } from 'vue';
import { agentIcon } from '../agent';

const props = defineProps<{ agent: string }>();
const icon = computed(() => agentIcon(props.agent));
</script>

<template>
  <UTooltip v-if="icon" :text="agent">
    <UIcon :name="icon" role="img" :aria-label="agent" class="size-3.5 align-middle" />
  </UTooltip>
  <template v-else>{{ agent }}</template>
</template>

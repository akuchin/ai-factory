<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { agentIcon } from '../agent';
import { agentTypeOf, loadAgents } from '../agents';

const props = defineProps<{ agent: string }>();
const icon = computed(() => agentIcon(agentTypeOf(props.agent)));
onMounted(() => void loadAgents());
</script>

<template>
  <UTooltip v-if="icon" :text="agent">
    <UIcon :name="icon" role="img" :aria-label="agent" class="size-3.5 align-middle" />
  </UTooltip>
  <template v-else>{{ agent }}</template>
</template>

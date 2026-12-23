import { ref } from 'vue';
import { api } from './api';

const types = ref<Record<string, string>>({});
let loaded = false;

export async function loadAgents(force = false): Promise<void> {
  if (loaded && !force) return;
  loaded = true;
  try {
    const list = await api.agents();
    types.value = Object.fromEntries(list.map((a) => [a.name, a.type]));
  } catch {
    loaded = false;
  }
}

export const agentTypeOf = (name: string): string => types.value[name] ?? name;

export const agentNames = (): string[] => Object.keys(types.value);

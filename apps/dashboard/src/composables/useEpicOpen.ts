import type { TaskDto } from '@ai-factory/shared';
import { reactive } from 'vue';
import { epicOpenKey, initialOpen } from '../epic';
import { readStored, writeStored } from '../storage';

export function useEpicOpen() {
  const clicked = reactive(new Map<number, boolean>());
  const loaded = new Map<number, boolean>();

  function isOpen(epic: TaskDto, all: TaskDto[]): boolean {
    const c = clicked.get(epic.id);
    if (c !== undefined) return c;
    const known = loaded.get(epic.id);
    if (known !== undefined) return known;
    const first = initialOpen(epic, all, { getItem: readStored });
    loaded.set(epic.id, first);
    return first;
  }

  function toggleEpic(epic: TaskDto, all: TaskDto[]) {
    const next = !isOpen(epic, all);
    clicked.set(epic.id, next);
    writeStored(epicOpenKey(epic.id), next ? 'open' : 'closed');
  }

  return { isOpen, toggleEpic };
}

import type { RunEvent } from '@ai-factory/shared';

export const MAX_LOG_EVENTS = 5000;

/** Returns the count of events that were dropped from the start of the list. An event with an old `seq` is ignored. */
export function appendEvent(list: RunEvent[], ev: RunEvent, max = MAX_LOG_EVENTS): number {
  const last = list[list.length - 1];
  if (last && ev.seq <= last.seq) return 0;
  list.push(ev);
  const drop = Math.max(0, list.length - max);
  if (drop) list.splice(0, drop);
  return drop;
}

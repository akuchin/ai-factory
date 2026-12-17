import type { StoredToolLock, ToolPair } from '../db/tool-locks';
import type { ToolLock, Runner, WorkspaceSpec } from '../runner/types';
import { lockFileText } from '../runner/tool-lock-file';

export interface ToolLockStore {
  toolLocks: {
    currentToolLocks(pairs: ToolPair[]): Promise<StoredToolLock[]>;
    insertToolLocks(locks: ToolLock[], lockedBy: string): Promise<void>;
  };
}

const keyOf = (p: ToolPair) => JSON.stringify([p.tool, p.request]);

export async function lockedToolsSpec(
  store: ToolLockStore,
  runner: Pick<Runner, 'lockTools'>,
  spec: WorkspaceSpec,
  lockedBy: string,
  settingsUrl: string,
  signal?: AbortSignal,
): Promise<WorkspaceSpec> {
  if (!spec.tools) return spec;
  const requested = spec.tools.tools;
  const pairs = Object.entries(requested).map(([tool, request]) => ({ tool, request }));
  let current = await store.toolLocks.currentToolLocks(pairs);
  const have = new Set(current.map(keyOf));
  const missing = pairs.filter((p) => !have.has(keyOf(p)));
  if (missing.length > 0) {
    const locks = await runner.lockTools(
      spec.tools.image,
      Object.fromEntries(missing.map((p) => [p.tool, p.request])),
      { signal },
    );
    await store.toolLocks.insertToolLocks(locks, lockedBy);
    current = await store.toolLocks.currentToolLocks(pairs);
  }
  const stillMissing = pairs.filter((p) => !current.some((l) => keyOf(l) === keyOf(p)));
  if (stillMissing.length > 0) {
    throw new Error(`Cannot lock the tools: ${stillMissing.map((p) => p.tool).join(', ')}. See ${settingsUrl}.`);
  }
  return { ...spec, tools: { ...spec.tools, lock: lockFileText(current), lockPage: settingsUrl } };
}

import { describe, expect, it } from 'vitest';
import type { StoredToolLock, ToolPair } from '../src/db/tool-locks';
import { parseLockFile } from '../src/runner/tool-lock-file';
import type { ToolLock, WorkspaceSpec } from '../src/runner/types';
import { lockedToolsSpec } from '../src/temporal/tool-locks';
import { workspaceSpec } from '../src/temporal/workspace-spec';

const mk = (tool: string, request: string, version: string): ToolLock => ({
  tool,
  request,
  version,
  backend: tool,
  platforms: { 'linux-x64': { url: 'u', checksum: `sha256:${version}` } },
  options: null,
});

function fake(initial: ToolLock[] = [], beforeInsert?: (rows: StoredToolLock[]) => void) {
  const rows: StoredToolLock[] = [];
  const add = (l: ToolLock, by: string) =>
    rows.push({ ...l, id: rows.length + 1, lockedBy: by, lockedAt: new Date(), replacedAt: null });
  for (const l of initial) add(l, 'seed');
  const requests: Record<string, string>[] = [];
  const store = {
    toolLocks: {
      currentToolLocks: async (pairs: ToolPair[]) =>
        rows.filter((r) => !r.replacedAt && pairs.some((p) => p.tool === r.tool && p.request === r.request)),
      insertToolLocks: async (locks: ToolLock[], by: string) => {
        beforeInsert?.(rows);
        for (const l of locks) {
          if (!rows.some((r) => !r.replacedAt && r.tool === l.tool && r.request === l.request)) add(l, by);
        }
      },
    },
  };
  const runner = {
    lockTools: async (_image: string, tools: Record<string, string>) => {
      requests.push(tools);
      return Object.entries(tools).map(([t, r]) => mk(t, r, `${r}.new`));
    },
  };
  return { rows, store, runner, requests, add };
}

const spec = (tools: Record<string, string>): WorkspaceSpec => ({
  taskId: 1,
  runId: 'r',
  image: 'i',
  env: {},
  tools: { image: 'base', volume: 'v', tools, lock: '', lockPage: '' },
});
const lockedBy = 'factory (task 1)';
const page = 'https://f.test/settings/tools';

describe('lockedToolsSpec', () => {
  it('locks only the missing pair at the first use', async () => {
    const f = fake([mk('node', '24', '24.1.0')]);
    const out = await lockedToolsSpec(f.store, f.runner, spec({ node: '24', java: 'zulu-21' }), lockedBy, page);
    expect(f.requests).toEqual([{ java: 'zulu-21' }]);
    expect(f.rows.find((r) => r.tool === 'java')?.lockedBy).toBe('factory (task 1)');
    expect(out.tools?.lockPage).toBe(page);
    const parsed = parseLockFile(out.tools!.lock, { node: '24', java: 'zulu-21' });
    expect(parsed.map((l) => l.version)).toEqual(['24.1.0', 'zulu-21.new']);
  });

  it('does not call the runner when the locks exist', async () => {
    const f = fake([mk('node', '24', '24.1.0')]);
    const out = await lockedToolsSpec(f.store, f.runner, spec({ node: '24' }), lockedBy, page);
    expect(f.requests).toEqual([]);
    expect(out.tools?.lock).toContain('24.1.0');
  });

  it('uses the lock of a parallel run that wrote first', async () => {
    const f = fake([], (rows) => {
      rows.push({
        ...mk('java', 'zulu-21', 'winner'),
        id: 9,
        lockedBy: 'other',
        lockedAt: new Date(),
        replacedAt: null,
      });
    });
    const out = await lockedToolsSpec(f.store, f.runner, spec({ java: 'zulu-21' }), lockedBy, page);
    expect(out.tools?.lock).toContain('winner');
    expect(out.tools?.lock).not.toContain('zulu-21.new');
  });

  it('uses a replacement lock in the next run', async () => {
    const f = fake([mk('node', '24', '24.1.0')]);
    await lockedToolsSpec(f.store, f.runner, spec({ node: '24' }), lockedBy, page);
    f.rows[0]!.replacedAt = new Date();
    f.add(mk('node', '24', '24.2.0'), 'admin');
    const out = await lockedToolsSpec(f.store, f.runner, spec({ node: '24' }), lockedBy, page);
    expect(out.tools?.lock).toContain('24.2.0');
    expect(out.tools?.lock).not.toContain('24.1.0');
  });

  it('gives the new lock after a re-lock and does not call the runner', async () => {
    const f = fake([mk('node', '24', '24.1.0')]);
    const first = await lockedToolsSpec(f.store, f.runner, spec({ node: '24' }), lockedBy, page);
    expect(first.tools?.lock).toContain('24.1.0');
    f.rows[0]!.replacedAt = new Date();
    f.add(mk('node', '24', '24.3.0'), 'Ada');
    const second = await lockedToolsSpec(f.store, f.runner, spec({ node: '24' }), lockedBy, page);
    expect(second.tools?.lock).toContain('24.3.0');
    expect(f.requests).toEqual([]);
  });

  it('gives two locks and two texts for two versions of one tool', async () => {
    const config = {
      toolcache: { image: 'base', volume: 'v' },
      environments: {
        a: { image: 'i', volumes: [], files: [], env: {}, docker: false, tools: { java: 'zulu-21' } },
        b: { image: 'i', volumes: [], files: [], env: {}, docker: false, tools: { java: 'zulu-17' } },
      },
    };
    const agent = { defaultImage: 'i', tools: {} };
    const f = fake();
    const a = await lockedToolsSpec(
      f.store,
      f.runner,
      workspaceSpec(config, { environment: 'a' }, agent, 1, 'r'),
      lockedBy,
      page,
    );
    const b = await lockedToolsSpec(
      f.store,
      f.runner,
      workspaceSpec(config, { environment: 'b' }, agent, 1, 'r'),
      lockedBy,
      page,
    );
    expect(f.rows.map((r) => r.request)).toEqual(['zulu-21', 'zulu-17']);
    expect(a.tools?.lock.match(/\[\[tools\.java\]\]/g)).toHaveLength(1);
    expect(b.tools?.lock.match(/\[\[tools\.java\]\]/g)).toHaveLength(1);
    expect(a.tools?.lock).toContain('zulu-21.new');
    expect(b.tools?.lock).toContain('zulu-17.new');
  });

  it('returns a spec with no tools unchanged', async () => {
    const f = fake();
    const plain: WorkspaceSpec = { taskId: 1, runId: 'r', image: 'i', env: {} };
    expect(await lockedToolsSpec(f.store, f.runner, plain, lockedBy, page)).toBe(plain);
    expect(f.requests).toEqual([]);
  });
});

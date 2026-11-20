import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { historyFromJSON } from '@temporalio/common/lib/proto-utils';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

const historyDir = fileURLToPath(new URL('./histories/', import.meta.url));
const workflowsPath = fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url));
const files = readdirSync(historyDir)
  .filter((f) => f.endsWith('.json'))
  .sort();

beforeAll(() => {
  Runtime.install({ logger: new DefaultLogger('WARN') });
});

describe('replay of the recorded histories', () => {
  it('has at least one history file', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)(
    'replays %s',
    async (file) => {
      const history = historyFromJSON(JSON.parse(readFileSync(`${historyDir}${file}`, 'utf8')));
      for await (const r of Worker.runReplayHistories({ workflowsPath }, [{ workflowId: file, history }])) {
        if (r.error) expect.fail(`${file} does not replay: ${r.error.name}: ${r.error.message}`);
      }
    },
    60_000,
  );

  it('has a history that goes through the patch epic-final-sync', () => {
    const hasMarker = (file: string) => {
      const history = historyFromJSON(JSON.parse(readFileSync(`${historyDir}${file}`, 'utf8')));
      return (history.events ?? []).some((e) =>
        Object.values(e.markerRecordedEventAttributes?.details ?? {}).some((p) =>
          (p.payloads ?? []).some((x) => x.data && Buffer.from(x.data).toString('utf8').includes('epic-final-sync')),
        ),
      );
    };
    expect(files.some(hasMarker)).toBe(true);
  });
});

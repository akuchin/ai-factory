import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { historyFromJSON } from '@temporalio/common/lib/proto-utils';
import { Worker } from '@temporalio/worker';
import { installTestRuntime } from './helpers/temporal-runtime';
import { workflowBundle } from './helpers/workflow-bundle';
import { beforeAll, describe, expect, it } from 'vitest';

const historyDir = fileURLToPath(new URL('./histories/', import.meta.url));
const files = readdirSync(historyDir)
  .filter((f) => f.endsWith('.json'))
  .sort();

beforeAll(() => {
  installTestRuntime();
});

describe('replay of the recorded histories', () => {
  it('has at least one history file', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)(
    'replays %s',
    async (file) => {
      const history = historyFromJSON(JSON.parse(readFileSync(`${historyDir}${file}`, 'utf8')));
      for await (const r of Worker.runReplayHistories({ workflowBundle: await workflowBundle() }, [
        { workflowId: file, history },
      ])) {
        if (r.error) expect.fail(`${file} does not replay: ${r.error.name}: ${r.error.message}`);
      }
    },
    60_000,
  );
});

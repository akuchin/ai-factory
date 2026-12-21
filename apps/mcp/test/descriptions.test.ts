import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, startFake, type Fake } from './fake';

let fake: Fake;

beforeAll(async () => {
  fake = await startFake();
});

afterAll(() => fake.close());

const descriptionsOf = (schema: unknown): string[] => {
  const found: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'description' && typeof x === 'string') found.push(x);
        else walk(x);
      }
    }
  };
  walk(schema);
  return found;
};

describe('tool descriptions', () => {
  it('are short and read only', async () => {
    const { tools } = await (await connect(fake.url)).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'factory_repo_checks',
      'factory_run_log',
      'factory_status',
      'factory_task',
      'factory_task_failure',
      'factory_tasks',
    ]);
    let size = 0;
    for (const t of tools) {
      size += (t.description ?? '').length + descriptionsOf(t.inputSchema).join('').length;
      expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
      expect(t.inputSchema).toBeDefined();
      expect(t.outputSchema).toBeDefined();
    }
    expect(size).toBeLessThanOrEqual(6000);
  });
});

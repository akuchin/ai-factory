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

describe('the tools', () => {
  const toolList = async () => (await (await connect(fake.url)).listTools()).tools;

  it('are only the known tools, and each of them only reads', async () => {
    const tools = await toolList();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'factory_repo_checks',
      'factory_run_log',
      'factory_status',
      'factory_task',
      'factory_task_failure',
      'factory_tasks',
    ]);
    for (const t of tools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, openWorldHint: false });
  });

  it('have short descriptions, because each session of an agent pays for them', async () => {
    const size = (await toolList())
      .map((t) => (t.description ?? '').length + descriptionsOf(t.inputSchema).join('').length)
      .reduce((a, b) => a + b, 0);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(6000);
  });
});

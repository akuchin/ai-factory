import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { WorkflowFailedError } from '@temporalio/client';
import { installTestRuntime } from './helpers/temporal-runtime';
import { environmentCheckWorkflow } from '../src/temporal/workflows';

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  installTestRuntime();
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await env?.teardown();
});

describe('environmentCheckWorkflow', () => {
  it('puts the cause of a failed check job in the report and in the failure', async () => {
    const taskQueue = `envcheck-${Math.random().toString(36).slice(2)}`;
    const failed: { repo: string; error: string }[] = [];
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: fileURLToPath(new URL('../src/temporal/workflows.ts', import.meta.url)),
      activities: {
        runEnvironmentCheck: async () => {
          throw new Error('boom');
        },
        failEnvironmentCheck: async (input: { repo: string; error: string }) => {
          failed.push(input);
        },
      },
    });
    const run = worker.runUntil(
      env.client.workflow.execute(environmentCheckWorkflow, {
        taskQueue,
        workflowId: `wf-${taskQueue}`,
        args: [{ repo: 'o/r', branch: 'default' }],
      }),
    );
    const err = await run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect((err as WorkflowFailedError).cause?.message).toContain('boom');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.repo).toBe('o/r');
    expect(failed[0]?.error).toContain('boom');
  }, 60_000);
});

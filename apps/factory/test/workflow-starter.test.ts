import { type Client, WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy } from '@temporalio/client';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowStarter } from '../src/commands/workflow-starter';
import { createWorkflowStarter } from '../src/temporal/workflow-starter';
import { environmentCheckWorkflow, onboardingWorkflow, taskWorkflow } from '../src/temporal/workflows';

const limits = { model: 'm', maxCostUsd: 1, maxSeconds: 60 } as never;

const cases = [
  ['a task', taskWorkflow, { taskId: 1 }, (s: WorkflowStarter) => s.startTask('id', { taskId: 1 })],
  [
    'an onboarding run',
    onboardingWorkflow,
    { repo: 'o/a', maxRounds: 2, limits },
    (s: WorkflowStarter) => s.startOnboarding('id', { repo: 'o/a', maxRounds: 2, limits }),
  ],
  [
    'an environment check',
    environmentCheckWorkflow,
    { repo: 'o/a', branch: 'default' },
    (s: WorkflowStarter) => s.startEnvironmentCheck('id', { repo: 'o/a', branch: 'default' }),
  ],
] as const;

function setup() {
  const start = vi.fn(async (_workflow: unknown, _options: object) => ({}));
  let queue = 'first';
  const starter = createWorkflowStarter({ workflow: { start } } as unknown as Client, () => queue);
  return { start, starter, setQueue: (next: string) => (queue = next) };
}

describe('the workflow starter', () => {
  it.each(cases)('starts the workflow of %s on the current task queue', async (_name, workflow, input, run) => {
    const { start, starter, setQueue } = setup();
    setQueue('q');
    expect(await run(starter)).toEqual({ started: true });
    expect(start).toHaveBeenCalledWith(
      workflow,
      expect.objectContaining({ taskQueue: 'q', workflowId: 'id', args: [input] }),
    );
    const [, options] = start.mock.calls[0] ?? [];
    expect((options as { workflowIdReusePolicy?: string }).workflowIdReusePolicy).toBe(
      workflow === taskWorkflow ? WorkflowIdReusePolicy.ALLOW_DUPLICATE : undefined,
    );
  });

  it.each(cases)('tells that the workflow of %s runs already, and throws another error', async (_name, _w, _i, run) => {
    const { start, starter } = setup();
    start.mockRejectedValueOnce(new WorkflowExecutionAlreadyStartedError('already started', 'id', 'w'));
    expect(await run(starter)).toEqual({ started: false, error: 'already started' });
    const failure = new Error('temporal down');
    start.mockRejectedValueOnce(failure);
    await expect(run(starter)).rejects.toBe(failure);
  });
});

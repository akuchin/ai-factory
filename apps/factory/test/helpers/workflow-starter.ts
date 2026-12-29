import { vi } from 'vitest';
import type { WorkflowStart } from '../../src/commands/workflow-starter';

export function fakeWorkflowStarter() {
  const start = vi.fn(async (_workflowId: string, _input: object): Promise<WorkflowStart> => ({ started: true }));
  return { start, startTask: start, startOnboarding: start, startEnvironmentCheck: start };
}

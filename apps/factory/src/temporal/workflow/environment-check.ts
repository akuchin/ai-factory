import { ApplicationFailure, proxyActivities } from '@temporalio/workflow';
import type { Activities } from '../activities';
import { HEARTBEAT_TIMEOUT } from '../heartbeat';

export interface EnvironmentCheckWorkflowInput {
  repo: string;
  branch: 'default' | 'bootstrap';
}

const { runEnvironmentCheck } = proxyActivities<Activities>({
  startToCloseTimeout: '3 hours',
  heartbeatTimeout: HEARTBEAT_TIMEOUT,
  retry: { maximumAttempts: 1 },
});

const { failEnvironmentCheck } = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 10 },
});

export async function environmentCheckWorkflow(input: EnvironmentCheckWorkflowInput): Promise<void> {
  try {
    await runEnvironmentCheck(input);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await failEnvironmentCheck({ repo: input.repo, error });
    throw ApplicationFailure.nonRetryable(error);
  }
}

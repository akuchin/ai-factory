import { ApplicationFailure, proxyActivities } from '@temporalio/workflow';
import type { Activities } from '../activities';
import { errorText } from '../error-text';
import { HEARTBEAT_TIMEOUT } from '../heartbeat';
import type { OnboardingLimits } from '../onboarding';

export interface OnboardingWorkflowInput {
  repo: string;
  maxRounds: number;
  limits: OnboardingLimits;
}

const { runOnboardingAgent, runOnboardingSmoke } = proxyActivities<Activities>({
  startToCloseTimeout: '8 days',
  heartbeatTimeout: HEARTBEAT_TIMEOUT,
  retry: { maximumAttempts: 1 },
});

const { commitOnboardingFiles, openOnboardingPullRequest, failOnboarding } = proxyActivities<Activities>({
  startToCloseTimeout: '5 minutes',
  retry: { initialInterval: '1s', maximumInterval: '30s', maximumAttempts: 10 },
});

export async function onboardingWorkflow({ repo, maxRounds, limits }: OnboardingWorkflowInput): Promise<void> {
  try {
    let passed = false;
    let abort = false;
    let reason: string | null = null;
    for (let round = 1; round <= maxRounds && !passed; round++) {
      const agent = await runOnboardingAgent({ repo, round, limits });
      if (agent.kind === 'stop') {
        reason = agent.reason;
        break;
      }
      if (agent.kind === 'invalid') {
        reason = 'The result of the agent is not valid.';
        continue;
      }
      const commit = await commitOnboardingFiles({ repo });
      if (!commit.ok) {
        reason = commit.reason;
        abort = true;
        break;
      }
      const smoke = await runOnboardingSmoke({ repo, round, sha: commit.sha });
      passed = smoke.kind === 'passed';
      if (smoke.kind === 'stop') {
        reason = smoke.reason;
        break;
      }
      reason = passed ? null : 'The prepare script or the check failed.';
    }
    await openOnboardingPullRequest({ repo, passed, reason, abort });
  } catch (err) {
    const error = errorText(err);
    await failOnboarding({ repo, error });
    throw ApplicationFailure.nonRetryable(error);
  }
}

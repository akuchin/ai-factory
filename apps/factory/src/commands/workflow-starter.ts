import type { EnvironmentCheckReport } from '@ai-factory/shared';
import type { Config } from '../config';

export type WorkflowStart = { started: true } | { started: false; error: string };

export interface OnboardingStart {
  repo: string;
  maxRounds: number;
  limits: { model: Config['onboarding']['model']; maxCostUsd: number; maxSeconds: number };
}

export interface EnvironmentCheckStart {
  repo: string;
  branch: EnvironmentCheckReport['branch'];
}

export interface WorkflowStarter {
  startTask(workflowId: string, input: { taskId: number }): Promise<WorkflowStart>;
  startOnboarding(workflowId: string, input: OnboardingStart): Promise<WorkflowStart>;
  startEnvironmentCheck(workflowId: string, input: EnvironmentCheckStart): Promise<WorkflowStart>;
}

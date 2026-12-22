import type { Finding } from './events';

export type EnvironmentCheckStepId = 'runner' | 'workspace' | 'repository' | 'prepare' | 'check';

export interface EnvironmentCheckStep {
  id: EnvironmentCheckStepId;
  status: 'ok' | 'fail' | 'skipped';
  exitCode: number | null;
  seconds: number;
  detail: string;
  tail: string[];
  findings: Finding[];
}

export interface EnvironmentCheckReport {
  repo: string;
  branch: 'default' | 'bootstrap';
  sha: string | null;
  state: 'running' | 'passed' | 'failed' | 'error';
  startedAt: string;
  finishedAt: string | null;
  runner: string | null;
  image: string | null;
  secrets: boolean;
  steps: EnvironmentCheckStep[];
  notFound: string[];
  error: string | null;
}

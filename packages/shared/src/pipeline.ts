import type { TaskState } from './states';

export type StepRole = 'spec' | 'code' | 'review' | 'qa';

export interface PipelineStep {
  /** The unique step name. */
  name: string;
  role: StepRole;
  /** The agent ID, for example "simulated" or "claude-code". */
  agent: string;
  /** The task state while the step runs. */
  state: TaskState;
  maxSeconds: number;
  maxCostUsd: number;
}

/**
 * The pipeline that the workflow follows.
 * The factory gives it to the workflow as input, so the workflow stays deterministic.
 */
export interface Pipeline {
  spec: PipelineStep;
  code: PipelineStep;
  /** These steps run at the same time after each code step. */
  checks: PipelineStep[];
  maxFixRounds: number;
}

export function defaultPipeline(agent: string): Pipeline {
  return {
    spec: { name: 'spec', role: 'spec', agent, state: 'spec_running', maxSeconds: 1800, maxCostUsd: 2 },
    code: { name: 'code', role: 'code', agent, state: 'coding', maxSeconds: 3600, maxCostUsd: 5 },
    checks: [
      { name: 'review', role: 'review', agent, state: 'reviewing', maxSeconds: 1800, maxCostUsd: 2 },
      { name: 'qa', role: 'qa', agent, state: 'reviewing', maxSeconds: 1800, maxCostUsd: 2 },
    ],
    maxFixRounds: 3,
  };
}

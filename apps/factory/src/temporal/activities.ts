import { runAgentStep } from './agent-step';
import type { Deps, StepInput } from './deps';
import { startPrRound } from './pr-review';
import { answerPrRound, openPullRequest } from './pull-request';
import { acceptRecommended, commitSpec, loadPipeline, recordDecision, recordState } from './task';

export { closeInterruptedLogs } from './agent-step';
export { describeInput, inputParts } from './agent-input';
export { parseCheckFindings } from './check';
export type { Deps, SpecMode, StepInput, StepResult } from './deps';
export { decideAbort } from './run-control';

export function createActivities(deps: Deps) {
  return {
    recordState: (input: Parameters<typeof recordState>[1]) => recordState(deps, input),
    loadPipeline: (input: { taskId: number }) => loadPipeline(deps, input),
    commitSpec: (input: Parameters<typeof commitSpec>[1]) => commitSpec(deps, input),
    acceptRecommended: (input: Parameters<typeof acceptRecommended>[1]) => acceptRecommended(deps, input),
    recordDecision: (input: Parameters<typeof recordDecision>[1]) => recordDecision(deps, input),
    openPullRequest: (input: Parameters<typeof openPullRequest>[1]) => openPullRequest(deps, input),
    startPrRound: (input: Parameters<typeof startPrRound>[1]) => startPrRound(deps, input),
    answerPrRound: (input: Parameters<typeof answerPrRound>[1]) => answerPrRound(deps, input),
    runAgentStep: (input: StepInput) => runAgentStep(deps, input),
  };
}

export type Activities = ReturnType<typeof createActivities>;

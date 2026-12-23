import { runAgentStep } from './agent-step';
import type { Deps } from './deps';
import type { StepInput } from './step-types';
import { syncTaskBranch } from './sync';
import { runBaselineCheck } from './baseline-check';
import { type EnvironmentCheckBranch, failEnvironmentCheck, runEnvironmentCheck } from './environment-check';
import { Context } from '@temporalio/activity';
import {
  commitOnboardingFiles,
  failOnboarding,
  openOnboardingPullRequest,
  runOnboardingAgent,
  runOnboardingSmoke,
} from './onboarding';
import { withHeartbeat } from './with-heartbeat';
import { translateSpec } from './translate';
import { hasNoPrChecks, savePrRoundSync, setPrChecksMark, startCiRound, startPrRound } from './pr-review';
import { answerPrRound, finishConflictRound, openPullRequest } from './pull-request';
import {
  acceptRecommended,
  addTaskWithRepos,
  commitSpec,
  loadPipeline,
  recordDecision,
  recordState,
  refreshScripts,
} from './task';
import {
  cleanupEpic,
  createFixStory,
  createSyncStory,
  mergeStory,
  mergeStoryBranch,
  openEpicPr,
  skipStory,
  startEpic,
  syncEpic,
} from './epic';

export { closeInterruptedLogs } from './open-run';
export { describeInput, inputParts } from './agent-input';
export { parseCheckFindings } from './check';
export type { Deps } from './deps';
export type { SpecMode, StepInput, StepResult } from './step-types';
export { decideAbort } from './run-control';

type LegacyGithubDeps = Omit<Deps, 'tracker' | 'codeHost'> &
  Partial<Pick<Deps, 'tracker' | 'codeHost'>> & {
    github?: Deps['tracker'] & Deps['codeHost'];
  };

function withTrackerAndCodeHost(input: LegacyGithubDeps): Deps {
  const { github, ...descriptors } = Object.getOwnPropertyDescriptors(input);
  // why: a spread reads the "config" getter once. The worker then keeps the config of its start,
  // and a repository that a reload of factory.yaml adds stays unknown to the activities.
  return Object.defineProperties({} as Deps, {
    ...descriptors,
    tracker: { value: input.tracker ?? input.github, enumerable: true },
    codeHost: { value: input.codeHost ?? input.github, enumerable: true },
  });
}

export function createActivities(input: Deps | LegacyGithubDeps) {
  const deps = withTrackerAndCodeHost(input);
  return {
    recordState: (input: Parameters<typeof recordState>[1]) => recordState(deps, input),
    loadPipeline: (input: { taskId: number }) => loadPipeline(deps, input),
    refreshScripts: (input: { taskId: number; when?: 'retry' | 'round' }) => refreshScripts(deps, input),
    addTaskWithRepos: (input: Parameters<typeof addTaskWithRepos>[1]) => addTaskWithRepos(deps, input),
    commitSpec: (input: Parameters<typeof commitSpec>[1]) => withHeartbeat(() => commitSpec(deps, input)),
    acceptRecommended: (input: Parameters<typeof acceptRecommended>[1]) => acceptRecommended(deps, input),
    recordDecision: (input: Parameters<typeof recordDecision>[1]) => recordDecision(deps, input),
    openPullRequest: (input: Parameters<typeof openPullRequest>[1]) =>
      withHeartbeat(() => openPullRequest(deps, input)),
    finishConflictRound: (input: Parameters<typeof finishConflictRound>[1]) => finishConflictRound(deps, input),
    startPrRound: (input: Parameters<typeof startPrRound>[1]) => startPrRound(deps, input),
    hasNoPrChecks: (input: Parameters<typeof hasNoPrChecks>[1]) => hasNoPrChecks(deps, input),
    startCiRound: (input: Parameters<typeof startCiRound>[1]) => startCiRound(deps, input),
    setPrChecksMark: (input: Parameters<typeof setPrChecksMark>[1]) => setPrChecksMark(deps, input),
    savePrRoundSync: (input: Parameters<typeof savePrRoundSync>[1]) => savePrRoundSync(deps, input),
    answerPrRound: (input: Parameters<typeof answerPrRound>[1]) => answerPrRound(deps, input),
    translateSpec: (input: Parameters<typeof translateSpec>[1]) => translateSpec(deps, input),
    runAgentStep: (input: StepInput) => runAgentStep(deps, input),
    syncTaskBranch: (input: Parameters<typeof syncTaskBranch>[1]) => withHeartbeat(() => syncTaskBranch(deps, input)),
    startEpic: (input: Parameters<typeof startEpic>[1]) => withHeartbeat(() => startEpic(deps, input)),
    runBaselineCheck: (input: Parameters<typeof runBaselineCheck>[1]) =>
      withHeartbeat(() => runBaselineCheck(deps, input)),
    syncEpic: (input: Parameters<typeof syncEpic>[1]) => withHeartbeat(() => syncEpic(deps, input)),
    mergeStory: (input: Parameters<typeof mergeStory>[1]) => mergeStory(deps, input),
    mergeStoryBranch: (input: Parameters<typeof mergeStoryBranch>[1]) =>
      withHeartbeat(() => mergeStoryBranch(deps, input)),
    cleanupEpic: (input: Parameters<typeof cleanupEpic>[1]) => cleanupEpic(deps, input),
    makeEpic: (input: { taskId: number }) => deps.store.makeEpic(input.taskId),
    openEpicPr: (input: Parameters<typeof openEpicPr>[1]) => withHeartbeat(() => openEpicPr(deps, input)),
    createFixStory: (input: Parameters<typeof createFixStory>[1]) => createFixStory(deps, input),
    createSyncStory: (input: Parameters<typeof createSyncStory>[1]) => createSyncStory(deps, input),
    skipStory: (input: Parameters<typeof skipStory>[1]) => skipStory(deps, input),
    runEnvironmentCheck: async (input: { repo: string; branch: EnvironmentCheckBranch }): Promise<void> => {
      const context = Context.current();
      await withHeartbeat(async () => {
        await runEnvironmentCheck(deps, input, {
          signal: context.cancellationSignal,
          heartbeat: () => context.heartbeat(),
        });
      });
    },
    runOnboardingAgent: (input: Parameters<typeof runOnboardingAgent>[1]) => {
      const context = Context.current();
      return withHeartbeat(() => runOnboardingAgent(deps, input, context));
    },
    commitOnboardingFiles: (input: Parameters<typeof commitOnboardingFiles>[1]) => commitOnboardingFiles(deps, input),
    runOnboardingSmoke: (input: Parameters<typeof runOnboardingSmoke>[1]) => {
      const context = Context.current();
      return withHeartbeat(() =>
        runOnboardingSmoke(deps, input, {
          signal: context.cancellationSignal,
          heartbeat: () => context.heartbeat(),
        }),
      );
    },
    openOnboardingPullRequest: (input: Parameters<typeof openOnboardingPullRequest>[1]) =>
      openOnboardingPullRequest(deps, input),
    failOnboarding: (input: { repo: string; error: string }) => failOnboarding(deps, input),
    failEnvironmentCheck: (input: { repo: string; error: string }) => failEnvironmentCheck(deps, input),
  };
}

export type Activities = ReturnType<typeof createActivities>;

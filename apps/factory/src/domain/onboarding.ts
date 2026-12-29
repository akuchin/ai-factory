import { type OnboardingReport, ZERO_USAGE } from '@ai-factory/shared';

export function startedOnboarding(repo: string, maxRounds: number): OnboardingReport {
  return {
    repo,
    state: 'running',
    phase: 'agent',
    round: 1,
    maxRounds,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    rounds: [],
    problems: [],
    decisions: [],
    commands: [],
    usage: { ...ZERO_USAGE },
    pr: null,
    error: null,
  };
}

import type { Store } from '../db/store';

export const ONBOARDING = 'An onboarding run of this repository is running.';
export const CHECK_RUNS = 'An environment check of this repository is running.';

export const onboardingRuns = async (
  onboarding: Pick<Store['onboarding'], 'getOnboarding'>,
  repo: string,
): Promise<boolean> => (await onboarding.getOnboarding(repo))?.report.state === 'running';

export const environmentCheckRuns = async (
  environmentChecks: Pick<Store['environmentChecks'], 'getEnvironmentCheck'>,
  repo: string,
): Promise<boolean> => (await environmentChecks.getEnvironmentCheck(repo))?.state === 'running';

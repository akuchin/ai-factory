import type { EnvironmentCheckReport } from '@ai-factory/shared';

export function startedReport(
  repo: string,
  branch: EnvironmentCheckReport['branch'],
  startedAt: string,
): EnvironmentCheckReport {
  return {
    repo,
    branch,
    sha: null,
    state: 'running',
    startedAt,
    finishedAt: null,
    runner: null,
    image: null,
    secrets: false,
    steps: [],
    notFound: [],
    error: null,
  };
}

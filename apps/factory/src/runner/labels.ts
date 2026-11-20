/** The name of a runner is always one of its labels. An empty list matches no runner: a repository must opt in. */
export function runnerMatches(runner: { name: string; labels: string[] }, repoLabels: string[]): boolean {
  if (repoLabels.length === 0) return false;
  const own = new Set([runner.name, ...runner.labels]);
  return repoLabels.every((l) => own.has(l));
}

export function noRunnersText(repoLabels: string[]): string {
  return `No runners (labels: ${repoLabels.length ? repoLabels.join(', ') : 'none'})`;
}

export function runnerMatches(runner: { name: string; labels: string[] }, repoLabels: string[]): boolean {
  if (repoLabels.length === 0) return false;
  const own = new Set([runner.name, ...runner.labels]);
  return repoLabels.every((l) => own.has(l));
}

export function lowDiskText(runners: string[]): string {
  return `Low disk space on ${runners.join(', ')}`;
}

export function noRunnersText(repoLabels: string[]): string {
  return `No runners (labels: ${repoLabels.length ? repoLabels.join(', ') : 'none'})`;
}

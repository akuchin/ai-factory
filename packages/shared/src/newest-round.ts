export function newestRound<T extends { prRound: number; round: number }>(runs: T[]): T[] {
  const prRound = Math.max(0, ...runs.map((r) => r.prRound));
  const inPr = runs.filter((r) => r.prRound === prRound);
  const round = Math.max(0, ...inPr.map((r) => r.round));
  return inPr.filter((r) => r.round === round);
}

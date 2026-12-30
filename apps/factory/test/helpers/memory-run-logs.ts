import { type LogChunk, RunLogConflictError, type RunLogRepository } from '../../src/db/run-logs';

export function memoryRunLogs(isFinal: (runId: string) => boolean = () => false) {
  const rows: LogChunk[] = [];
  const of = (runId: string) => rows.filter((c) => c.runId === runId);
  const lastSeq = (runId: string) => of(runId).at(-1)?.lastSeq ?? null;
  const repo = {
    append: async (chunk) => {
      if (chunk.firstSeq === (lastSeq(chunk.runId) ?? 0) + 1) return void rows.push(chunk);
      const own = of(chunk.runId).some(
        (c) => c.firstSeq === chunk.firstSeq && c.lastSeq === chunk.lastSeq && c.writer === chunk.writer,
      );
      if (!own) throw new RunLogConflictError(chunk.runId);
    },
    position: async (runId) => {
      const chunks = of(runId);
      if (!chunks.length) return null;
      return {
        lastSeq: lastSeq(runId) as number,
        lastStreamLine: Math.max(...chunks.map((c) => c.lastStreamLine)),
        finished: chunks.some((c) => c.finished),
      };
    },
    read: async (runId, fromSeq) => of(runId).filter((c) => c.lastSeq >= fromSeq),
    status: async (runId) => ({ chunks: of(runId).length > 0, final: isFinal(runId) }),
    removeUpTo: async (runId, seq) => {
      if (lastSeq(runId) !== seq) return false;
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i]?.runId === runId) rows.splice(i, 1);
      return true;
    },
  } satisfies Partial<RunLogRepository>;
  const text = (runId: string) =>
    of(runId)
      .map((c) => c.events)
      .join('');
  return { rows, text, repo: repo as unknown as RunLogRepository };
}

import type { SpecQuestion } from '@ai-factory/shared';
import { z } from 'zod';

const QuestionsFile = z
  .array(
    z
      .object({
        id: z.string().trim().min(1).max(40),
        question: z.string().trim().min(1).max(2000),
        options: z.array(z.string().trim().min(1).max(500)).min(2).max(5),
        recommended: z.number().int().min(0),
      })
      .strict()
      .refine((q) => q.recommended < q.options.length, 'recommended is not an index of options'),
  )
  .max(10)
  .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, 'two questions have the same id');

/**
 * A missing file is an error, not "no questions": in the "questions" mode a lost file must not approve the spec.
 * An empty list is the only way to say "no questions".
 */
export function parseQuestions(
  text: string | null,
): { ok: true; questions: SpecQuestion[] } | { ok: false; error: string } {
  if (text === null) return { ok: false, error: 'The agent did not write out/questions.json.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'out/questions.json is not correct JSON.' };
  }
  const parsed = QuestionsFile.safeParse(raw);
  if (!parsed.success)
    return { ok: false, error: `out/questions.json is not correct: ${z.prettifyError(parsed.error)}` };
  return { ok: true, questions: parsed.data };
}

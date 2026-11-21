import {
  type AnswerQuestionsRequest,
  isRecommendedAnswer,
  type SpecAnswer,
  splitBlocks,
  type SpecVersionDto,
} from '@ai-factory/shared';

export type NewComment = {
  version: number;
  blockId: string;
  blockText: string;
  body: string;
  bodyOriginal: string | null;
  translated: boolean;
};
type CommentCheck = { ok: true; comment: NewComment } | { ok: false; kind: 'bad_input'; error: string };

/** An empty or missing `blockId` is a comment on the whole spec: the block fields stay empty. */
export async function checkNewComment(
  b: { version: number; body: string; blockId?: string; bodyOriginal?: string; translated?: boolean },
  getSpec: (version: number) => Promise<Pick<SpecVersionDto, 'content'> | null>,
): Promise<CommentCheck> {
  const text = b.body.trim();
  const bodyOriginal = b.bodyOriginal?.trim() || null;
  const translated = b.translated ?? true;
  if (!translated && !bodyOriginal) {
    return { ok: false, kind: 'bad_input', error: 'A comment that is not translated needs the original text.' };
  }
  const version = b.version;
  const blockId = b.blockId ?? '';
  if (!text) return { ok: false, kind: 'bad_input', error: 'Write the comment text.' };
  const spec = await getSpec(version);
  if (!spec) return { ok: false, kind: 'bad_input', error: `Spec v${version} does not exist.` };
  let blockText = '';
  if (blockId) {
    const block = splitBlocks(spec.content).find((x) => x.id === blockId);
    if (!block) return { ok: false, kind: 'bad_input', error: 'The block does not exist in this version.' };
    blockText = block.text;
  }
  return { ok: true, comment: { version, blockId, blockText, body: text, bodyOriginal, translated } };
}

type AnswersCheck =
  | { ok: true; answers: SpecAnswer[]; comments: NewComment[]; allRecommended: boolean }
  | { ok: false; kind: 'bad_input' | 'conflict'; error: string };

/**
 * Each question needs one answer. If all answers are the recommended options, the spec text is already correct,
 * so the caller approves it. Other answers become general comments for a revision run.
 */
export function checkAnswers(
  b: AnswerQuestionsRequest,
  spec: Pick<SpecVersionDto, 'version' | 'questions'>,
): AnswersCheck {
  const questions = spec.questions ?? [];
  if (!questions.length) return { ok: false, kind: 'conflict', error: `Spec v${spec.version} has no open questions.` };
  const byId = new Map(b.answers.map((a) => [a.questionId, a]));
  if (byId.size !== b.answers.length)
    return { ok: false, kind: 'bad_input', error: 'Two answers have the same question.' };
  const unknown = b.answers.find((a) => !questions.some((q) => q.id === a.questionId));
  if (unknown) return { ok: false, kind: 'bad_input', error: `The question "${unknown.questionId}" does not exist.` };

  const answers: SpecAnswer[] = [];
  const comments: NewComment[] = [];
  for (const q of questions) {
    const a = byId.get(q.id);
    if (!a) return { ok: false, kind: 'bad_input', error: `Answer the question "${q.question}".` };
    const text = a.text?.trim() || null;
    if (a.choice !== null && (a.choice < 0 || a.choice >= q.options.length)) {
      return { ok: false, kind: 'bad_input', error: `The question "${q.question}" has no option ${a.choice}.` };
    }
    if (a.choice === null && !text)
      return { ok: false, kind: 'bad_input', error: `Write your answer to "${q.question}".` };
    const answer: SpecAnswer = { questionId: q.id, choice: a.choice, text, by: 'person' };
    answers.push(answer);
    if (isRecommendedAnswer(q, answer)) continue;
    const parts = [a.choice !== null ? q.options[a.choice] : null, text].filter(Boolean);
    comments.push({
      version: spec.version,
      blockId: '',
      blockText: '',
      bodyOriginal: null,
      translated: true,
      body: `Answer to the question "${q.question}": ${parts.join('. ')}`,
    });
  }
  return { ok: true, answers, comments, allRecommended: comments.length === 0 };
}

import { describe, expect, it } from 'vitest';
import { isGeneralComment, splitBlocks } from '@ai-factory/shared';
import { checkAnswers, checkNewComment } from '../src/domain/spec-comments';
import { PromptService } from '../src/prompts/service';
import type { PromptContext } from '../src/prompts/vars';

const prompts = await PromptService.create();
const buildPrompt = (c: PromptContext): string => prompts.render(c).text;

const content = '## Goal\n\nDo the work.\n';
const getSpec = async (v: number) => (v === 1 ? { content } : null);

describe('checkNewComment', () => {
  it('saves a comment without blockId as a general comment (R1)', async () => {
    const r = await checkNewComment({ version: 1, body: ' Scope is too wide. ' }, getSpec);
    expect(r).toEqual({
      ok: true,
      comment: {
        version: 1,
        blockId: '',
        blockText: '',
        body: 'Scope is too wide.',
        bodyOriginal: null,
        lang: null,
        translated: true,
      },
    });
    const r2 = await checkNewComment({ version: 1, blockId: '', body: 'x' }, getSpec);
    expect(r2.ok && isGeneralComment(r2.comment)).toBe(true);
  });

  it('keeps the English block text and the original text (R5)', async () => {
    const r = await checkNewComment({ version: 1, blockId: 'nope', body: 'x', bodyOriginal: 'я' }, getSpec);
    expect(r.ok).toBe(false);
    const id = splitBlocks(content)[0]?.id ?? '';
    const ok = await checkNewComment({ version: 1, blockId: id, body: 'Hi', bodyOriginal: ' Привет ' }, getSpec);
    expect(ok).toMatchObject({
      ok: true,
      comment: { blockText: splitBlocks(content)[0]?.text, body: 'Hi', bodyOriginal: 'Привет', translated: true },
    });
    expect(
      await checkNewComment({ version: 1, body: 'x', translated: false, bodyOriginal: ' ' }, getSpec),
    ).toMatchObject({ ok: false, kind: 'bad_input' });
  });

  it('refuses an empty text (R2)', async () => {
    const r = await checkNewComment({ version: 1, body: '   ' }, getSpec);
    expect(r).toMatchObject({ ok: false, kind: 'bad_input' });
  });

  it('refuses an unknown block and keeps the block text of a known block (R3)', async () => {
    expect(await checkNewComment({ version: 1, blockId: 'nope', body: 'x' }, getSpec)).toMatchObject({
      ok: false,
      kind: 'bad_input',
    });
    const block = splitBlocks(content)[0]!;
    const r = await checkNewComment({ version: 1, blockId: block.id, body: 'x' }, getSpec);
    expect(r).toMatchObject({ ok: true, comment: { blockId: block.id, blockText: block.text } });
  });

  it('refuses a missing version and does not cut the text (R4)', async () => {
    expect(await checkNewComment({ version: 9, body: 'x' }, getSpec)).toMatchObject({ ok: false, kind: 'bad_input' });
    const r = await checkNewComment({ version: 1, body: 'a'.repeat(10010) }, getSpec);
    expect(r.ok && r.comment.body.length).toBe(10010);
  });
});

describe('spec prompt', () => {
  it('tells the agent that a comment without block text is about the whole spec (R9)', () => {
    const c: PromptContext = {
      role: 'spec',
      branch: 'factory/1',
      defaultBranch: 'main',
      round: 0,
      inputs: ['issue.md', 'spec.md', 'comments.json'],
      specBase: null,
    };
    expect(buildPrompt(c)).toContain('A comment with an empty block text is about the whole spec.');
    expect(buildPrompt(c)).toContain('A comment with an empty "blockText" is about the whole spec');
  });
});

describe('checkAnswers', () => {
  const spec = {
    version: 3,
    questions: [
      { id: 'q1', question: 'Which format?', options: ['JSON', 'YAML'], recommended: 0 },
      { id: 'q2', question: 'Keep the flag?', options: ['Yes', 'No'], recommended: 1 },
    ],
  };

  it('approves when all answers are the recommended options', () => {
    const r = checkAnswers(
      {
        version: 3,
        answers: [
          { questionId: 'q1', choice: 0 },
          { questionId: 'q2', choice: 1, text: '  ' },
        ],
      },
      spec,
    );
    expect(r).toMatchObject({ ok: true, allRecommended: true, comments: [] });
    if (r.ok) expect(r.answers.map((a) => a.by)).toEqual(['person', 'person']);
  });

  it('makes a general comment for another option and for an own answer', () => {
    const r = checkAnswers(
      {
        version: 3,
        answers: [
          { questionId: 'q1', choice: 1 },
          { questionId: 'q2', choice: null, text: 'Only for old clients' },
        ],
      },
      spec,
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.allRecommended).toBe(false);
    expect(r.comments).toEqual([
      {
        version: 3,
        blockId: '',
        blockText: '',
        bodyOriginal: null,
        lang: null,
        translated: true,
        body: 'Answer to the question "Which format?": YAML',
      },
      {
        version: 3,
        blockId: '',
        blockText: '',
        bodyOriginal: null,
        lang: null,
        translated: true,
        body: 'Answer to the question "Keep the flag?": Only for old clients',
      },
    ]);
  });

  it('refuses a missing, unknown, repeated, or empty answer', () => {
    const one = [{ questionId: 'q1', choice: 0 }];
    expect(checkAnswers({ version: 3, answers: one }, spec)).toMatchObject({ ok: false, kind: 'bad_input' });
    expect(checkAnswers({ version: 3, answers: [...one, { questionId: 'q9', choice: 0 }] }, spec)).toMatchObject({
      ok: false,
      error: expect.stringContaining('q9'),
    });
    expect(checkAnswers({ version: 3, answers: [...one, ...one] }, spec)).toMatchObject({ ok: false });
    expect(checkAnswers({ version: 3, answers: [...one, { questionId: 'q2', choice: null }] }, spec)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Write your answer'),
    });
    expect(checkAnswers({ version: 3, answers: [...one, { questionId: 'q2', choice: 5 }] }, spec)).toMatchObject({
      ok: false,
      error: expect.stringContaining('no option 5'),
    });
  });

  it('refuses answers for a version with no questions', () => {
    expect(checkAnswers({ version: 3, answers: [] }, { version: 3, questions: null })).toMatchObject({
      ok: false,
      kind: 'conflict',
    });
  });
});

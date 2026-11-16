import { describe, expect, it } from 'vitest';
import { isGeneralComment, splitBlocks } from '@ai-factory/shared';
import { checkNewComment } from '../src/http/comments';
import { PromptService } from '../src/prompts/service';
import type { PromptContext } from '../src/prompts/vars';

const prompts = await PromptService.create();
const buildPrompt = (c: PromptContext): string => prompts.render(c).text;

const content = '## Goal\n\nDo the work.\n';
const getSpec = async (v: number) => (v === 1 ? { content } : null);

describe('checkNewComment', () => {
  it('saves a comment without blockId as a general comment (R1)', async () => {
    const r = await checkNewComment({ version: 1, body: ' Scope is too wide. ' }, getSpec);
    expect(r).toEqual({ ok: true, comment: { version: 1, blockId: '', blockText: '', body: 'Scope is too wide.' } });
    const r2 = await checkNewComment({ version: 1, blockId: '', body: 'x' }, getSpec);
    expect(r2.ok && isGeneralComment(r2.comment)).toBe(true);
  });

  it('refuses an empty text (R2)', async () => {
    const r = await checkNewComment({ version: 1, body: '   ' }, getSpec);
    expect(r).toMatchObject({ ok: false, status: 400 });
  });

  it('refuses an unknown block and keeps the block text of a known block (R3)', async () => {
    expect(await checkNewComment({ version: 1, blockId: 'nope', body: 'x' }, getSpec)).toMatchObject({ ok: false, status: 400 });
    const block = splitBlocks(content)[0]!;
    const r = await checkNewComment({ version: 1, blockId: block.id, body: 'x' }, getSpec);
    expect(r).toMatchObject({ ok: true, comment: { blockId: block.id, blockText: block.text } });
  });

  it('refuses a missing version and cuts the text at 10000 characters (R4)', async () => {
    expect(await checkNewComment({ version: 9, body: 'x' }, getSpec)).toMatchObject({ ok: false, status: 400 });
    const r = await checkNewComment({ version: 1, body: 'a'.repeat(10010) }, getSpec);
    expect(r.ok && r.comment.body.length).toBe(10000);
  });
});

describe('spec prompt', () => {
  it('tells the agent that a comment without block text is about the whole spec (R9)', () => {
    const c: PromptContext = {
      role: 'spec', branch: 'factory/1', defaultBranch: 'main', round: 0, hasSpec: true, hasNotes: false,
      hasFindings: false, comments: 2, hasProblem: false, specBase: null, hasInstruction: false, hasCheck: false,
    };
    expect(buildPrompt(c)).toContain('A comment with an empty block text is about the whole spec.');
    expect(buildPrompt(c)).toContain('A comment with an empty "blockText" is about the whole spec');
  });
});

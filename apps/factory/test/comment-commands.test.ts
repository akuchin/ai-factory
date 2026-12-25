import { describe, expect, it } from 'vitest';
import { createCommentCommands } from '../src/commands/comment-commands';
import { taskRow } from './helpers/typed-fakes';

const author = { providerId: 'p', sub: 'a' };

function setup(commentAuthor: typeof author | null | undefined = author) {
  const removed: number[] = [];
  const store = {
    spec: { getSpecVersion: async () => ({ content: '## Goal\n\nText.\n' }) },
    comments: {
      addComment: async (c: object) => ({ id: 1, ...c }),
      commentAuthor: async () => commentAuthor,
      removeOpenComment: async (_t: number, id: number) => {
        removed.push(id);
        return true;
      },
      resolveComment: async () => true,
    },
  };
  const holder = { current: () => ({ translation: { languages: [] }, repositories: [] }) as never };
  return { commands: createCommentCommands({ store: store as never, holder, translators: null }), removed };
}

const mine = { loginOn: true, isAuthor: (a: typeof author) => a.sub === 'a', canApprove: false };

describe('comment commands', () => {
  it('refuses a comment out of spec_review with conflict (R6, R7)', () => {
    const { commands } = setup();
    expect(commands.reviewError(taskRow({ state: 'coding' }))).toMatchObject({ ok: false, kind: 'conflict' });
    expect(commands.reviewError(taskRow({ state: 'spec_review' }))).toBeNull();
  });

  it('returns bad_input for a wrong comment', async () => {
    const { commands } = setup();
    const r = await commands.add(taskRow({ state: 'spec_review' }), { version: 1, body: ' ' }, { author: 'x' });
    expect(r).toMatchObject({ ok: false, kind: 'bad_input' });
  });

  it('gives forbidden to a person who is not the author and has no approve right', async () => {
    const { commands, removed } = setup({ providerId: 'p', sub: 'other' });
    const r = await commands.remove(taskRow(), 5, mine);
    expect(r).toMatchObject({ ok: false, kind: 'forbidden' });
    expect(removed).toEqual([]);
  });

  it('lets the author and an approver delete, and lets everybody delete with the login off', async () => {
    const own = setup();
    expect(await own.commands.remove(taskRow(), 5, mine)).toEqual({ ok: true });
    const other = setup({ providerId: 'p', sub: 'other' });
    expect(await other.commands.remove(taskRow(), 6, { ...mine, canApprove: true })).toEqual({ ok: true });
    expect(await other.commands.remove(taskRow(), 7, { ...mine, loginOn: false })).toEqual({ ok: true });
    expect(other.removed).toEqual([6, 7]);
  });
});

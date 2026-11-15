import { splitBlocks, type SpecVersionDto } from '@ai-factory/shared';

export type NewComment = { version: number; blockId: string; blockText: string; body: string };
export type CommentCheck = { ok: true; comment: NewComment } | { ok: false; status: 400; error: string };

/**
 * Check the body of a new spec comment. An empty or missing `blockId` is a comment on the whole spec:
 * the block fields stay empty.
 */
export async function checkNewComment(
  b: Record<string, unknown>,
  getSpec: (version: number) => Promise<Pick<SpecVersionDto, 'content'> | null>,
): Promise<CommentCheck> {
  const text = typeof b.body === 'string' ? b.body.trim() : '';
  const version = Number(b.version);
  const blockId = typeof b.blockId === 'string' ? b.blockId : '';
  if (!text) return { ok: false, status: 400, error: 'Write the comment text.' };
  const spec = await getSpec(version);
  if (!spec) return { ok: false, status: 400, error: `Spec v${version} does not exist.` };
  let blockText = '';
  if (blockId) {
    const block = splitBlocks(spec.content).find((x) => x.id === blockId);
    if (!block) return { ok: false, status: 400, error: 'The block does not exist in this version.' };
    blockText = block.text;
  }
  return { ok: true, comment: { version, blockId, blockText, body: text.slice(0, 10000) } };
}

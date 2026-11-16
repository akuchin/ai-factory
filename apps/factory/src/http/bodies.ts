import { z } from 'zod';

/** The longest text that a request can have, in characters. */
export const MAX_TEXT = 10_000;

const Version = z.number().int().positive();

export const NewCommentBody = z.object({
  version: Version,
  body: z.string().max(MAX_TEXT),
  blockId: z.string().optional(),
});

export const ApproveSpecBody = z.object({ version: Version });

export const ResolveProblemBody = z.object({
  action: z.enum(['change_spec', 'continue']),
  instruction: z.string().max(MAX_TEXT).optional(),
});

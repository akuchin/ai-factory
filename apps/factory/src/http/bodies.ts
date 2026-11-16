import { z } from 'zod';

const Version = z.number().int().positive();

export const NewCommentBody = z.object({
  version: Version,
  body: z.string(),
  blockId: z.string().optional(),
});

export const ApproveSpecBody = z.object({ version: Version });

export const ResolveProblemBody = z.object({
  action: z.enum(['change_spec', 'continue']),
  instruction: z.string().optional(),
});

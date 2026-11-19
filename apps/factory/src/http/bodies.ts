import { z } from 'zod';

/** In characters. */
export const MAX_TEXT = 10_000;

const Version = z.number().int().positive();

export const NewCommentBody = z.object({
  version: Version,
  body: z.string().max(MAX_TEXT),
  blockId: z.string().optional(),
  bodyOriginal: z.string().max(MAX_TEXT).optional(),
  translated: z.boolean().optional(),
});

export const TranslateCommentBody = z.object({ text: z.string().max(MAX_TEXT) });

export const ApproveSpecBody = z.object({ version: Version });

export const AnswerQuestionsBody = z.object({
  version: Version,
  answers: z
    .array(
      z.object({
        questionId: z.string().min(1).max(40),
        choice: z.number().int().min(0).nullable(),
        text: z.string().max(MAX_TEXT).optional(),
      }),
    )
    .max(10),
});

export const EpicActionBody = z.object({
  action: z.enum(['skip', 'restart', 'retry_sync', 'resolve_sync', 'replan']),
  key: z.string().max(40).optional(),
  instruction: z.string().max(MAX_TEXT).optional(),
});

export const ResolveProblemBody = z.object({
  action: z.enum(['change_spec', 'continue']),
  instruction: z.string().max(MAX_TEXT).optional(),
});

export const SettingsTextBody = z.object({ text: z.string().max(1_000_000) });

export const SettingsSaveBody = z.object({
  text: z.string().max(1_000_000),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});

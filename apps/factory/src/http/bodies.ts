import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { EPIC_ACTIONS } from '@ai-factory/shared';

export const MAX_TEXT = 10_000;

export function badBody(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const issues = error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
  return reply.code(400).send({ error: `Wrong request body: ${issues}.` });
}

const Version = z.number().int().positive();

export const NewCommentBody = z.object({
  version: Version,
  body: z.string().max(MAX_TEXT),
  blockId: z.string().optional(),
  bodyOriginal: z.string().max(MAX_TEXT).optional(),
  lang: z.string().optional(),
  translated: z.boolean().optional(),
});

export const TranslateCommentBody = z.object({ text: z.string().max(MAX_TEXT), lang: z.string() });

export const ApproveSpecBody = z.object({ version: Version, repos: z.array(z.string().min(1)).max(50).optional() });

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
  action: z.enum(EPIC_ACTIONS),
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

const RepositoryItem = z.object({ repo: z.string().min(1) }).passthrough();
const uniqueRepos = (names: string[]) => new Set(names.map((n) => n.toLowerCase())).size === names.length;

export const RepositoryPreviewBody = z.discriminatedUnion('op', [
  z.object({
    op: z.enum(['add', 'replace']),
    items: z
      .array(RepositoryItem)
      .min(1)
      .refine((items) => uniqueRepos(items.map((i) => i.repo)), 'repo names must not repeat'),
  }),
  z.object({
    op: z.literal('remove'),
    items: z.array(z.string().min(1)).min(1).refine(uniqueRepos, 'repo names must not repeat'),
  }),
]);

export const RepositoryItemBody = z.object({ item: RepositoryItem });

export const RepositoryExportBody = z.object({
  repos: z.array(z.string().min(1)).optional(),
  mode: z.enum(['written', 'resolved']),
});

export const RepositoryImportBody = z.object({ text: z.string().max(1_000_000) });

const ApiTokenRepos = z.array(z.string().min(1)).min(1).max(200);

const ApiTokenName = z.string().trim().min(1).max(100);

export const CreateApiTokenBody = z.object({
  name: ApiTokenName,
  days: z.number().int().nullable(),
  repos: ApiTokenRepos,
});

export const UpdateApiTokenBody = z.object({ name: ApiTokenName, repos: ApiTokenRepos });

export const RegenerateApiTokenBody = z.object({ days: z.number().int().nullable(), repos: ApiTokenRepos });

export const ProfileBody = z.object({
  email: z.string().trim().max(254).email().nullable(),
  repos: z.array(z.string().min(1)).max(200),
});

export const SubscriptionParams = z.object({ repo: z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/) });

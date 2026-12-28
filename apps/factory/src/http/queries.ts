import { z } from 'zod';
import { FINISHED_PAGE_MAX } from '@ai-factory/shared';

const Text = z.string().max(200);
const Id = z.string().max(40);

export const FinishedTasksQuery = z.object({
  group: z.enum(['all', 'done', 'cancelled']).default('all'),
  repo: Text.optional(),
  q: Text.optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(0).max(FINISHED_PAGE_MAX),
});

export const IdParams = z.object({ id: Id });
export const ScreenshotParams = z.object({ file: z.string() });
export const CommentParams = z.object({ commentId: Id.optional() });
export const RunsParams = z.object({ runId: Id.optional() });
export const RunsQuery = z.object({ after: Id.optional() });
export const ReportsQuery = z.object({ repo: Text.optional(), from: Text.optional(), to: Text.optional() });
export const SpecParams = z.object({ version: Id.optional() });
export const SpecQuery = z.object({ lang: Text.optional() });
export const AdminTokensQuery = z.object({ user: Text.optional(), repo: Text.optional() });
export const ProviderParams = z.object({ id: Text });
export const ReturnToQuery = z.object({ returnTo: z.string().max(2000).optional() });
export const CallbackQuery = z.object({ error: z.string().max(2000).optional() });
export const BootstrapParams = z.object({ owner: Text, name: Text });
export const SettingsNameParams = z.object({ name: Text });
export const AppQuery = z.object({ app: Text.optional() });

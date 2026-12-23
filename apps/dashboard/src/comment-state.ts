import type { SpecCommentState } from '@ai-factory/shared';

export const COMMENT_STATE_COLOR: Record<SpecCommentState, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  answered: 'info',
  resolved: 'success',
};

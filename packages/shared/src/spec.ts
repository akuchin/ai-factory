export interface MermaidError {
  blockId: string;
  /** The number of the diagram in the spec, from 1. */
  index: number;
  message: string;
}

export const RESOLVE_ACTIONS = ['change_spec', 'continue'] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];
export type SpecProblemAction = ResolveAction | 'cancel';

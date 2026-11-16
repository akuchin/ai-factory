export interface MermaidError {
  blockId: string;
  /** The number of the diagram in the spec, from 1. */
  index: number;
  message: string;
}

export type SpecProblemAction = 'change_spec' | 'continue' | 'cancel';

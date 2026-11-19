export interface MermaidError {
  blockId: string;
  /** The number of the diagram in the spec, from 1. */
  index: number;
  message: string;
}

export const RESOLVE_ACTIONS = ['change_spec', 'continue'] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];
export type SpecProblemAction = ResolveAction | 'cancel';

/** The spec text follows the recommended option. Another answer needs a new spec version. */
export interface SpecQuestion {
  /** Unique in the spec version, for example "q1". */
  id: string;
  question: string;
  /** 2 to 5 options. */
  options: string[];
  /** The index in options. */
  recommended: number;
}

export interface SpecAnswer {
  questionId: string;
  /** The index in options. null: the person wrote their own answer. */
  choice: number | null;
  text: string | null;
  /** "default": no answer before the timeout, so the factory took the recommended option. */
  by: 'person' | 'default';
}

export const isRecommendedAnswer = (q: SpecQuestion, a: Pick<SpecAnswer, 'choice' | 'text'>): boolean =>
  a.choice === q.recommended && !a.text?.trim();

/**
 * "no_questions" and "timeout" are automatic approvals of the "questions" mode.
 * "auto" is the "auto" mode. null: an approval from before this field.
 */
/** The login identity of a person: the provider ID and the `sub` are the key, the name is for display. */
export interface ApprovalUser {
  providerId: string;
  sub: string;
  name: string;
}

export type SpecApprovalKind = 'person' | 'auto' | 'no_questions' | 'timeout';

export const TRANSLATION_LANGS = ['ru'] as const;
export type TranslationLang = (typeof TRANSLATION_LANGS)[number];

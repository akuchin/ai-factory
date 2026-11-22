export interface MermaidError {
  blockId: string;
  index: number;
  message: string;
}

const RESOLVE_ACTIONS = ['change_spec', 'continue'] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];
export type SpecProblemAction = ResolveAction | 'cancel';

export interface SpecQuestion {
  id: string;
  question: string;
  options: string[];
  recommended: number;
}

export interface SpecAnswer {
  questionId: string;
  choice: number | null;
  text: string | null;
  by: 'person' | 'default';
}

export const isRecommendedAnswer = (q: SpecQuestion, a: Pick<SpecAnswer, 'choice' | 'text'>): boolean =>
  a.choice === q.recommended && !a.text?.trim();

export interface ApprovalUser {
  providerId: string;
  sub: string;
  name: string;
}

export type SpecApprovalKind = 'person' | 'auto' | 'no_questions' | 'timeout';

export const TRANSLATION_LANGS = ['ru'] as const;
export type TranslationLang = (typeof TRANSLATION_LANGS)[number];

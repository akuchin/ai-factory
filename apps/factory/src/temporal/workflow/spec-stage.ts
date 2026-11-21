import { patched } from '@temporalio/workflow';
import type { ApprovalUser, ResolvedPipeline, ResolvedStep, SpecApprovalKind } from '@ai-factory/shared';
import type { SpecMode } from '../activities';
import type { SpecRun } from '../step-roles';
import { act, SPEC_TRANSLATION_PATCH, translateSpec } from './options';
import { type Runtime, runSpec, setState, waitFor } from './runtime';

export interface SpecStageOptions {
  pipeline: ResolvedPipeline;
  mode: SpecMode;
  step?: ResolvedStep;
  instruction?: string | null;
  /** The split check of a task already wrote the first plan version. */
  first?: SpecRun | null;
}

export function formatMinutes(m: number): string {
  return m % 60 === 0 ? `${m / 60} h` : `${m} min`;
}

/** The plan of an epic uses the same review: the plan step writes a spec version. */
export async function specStage(
  w: Runtime,
  options: SpecStageOptions,
): Promise<{ version: number; by: SpecApprovalKind; user: ApprovalUser | null }> {
  const { rt, taskId } = w;
  const { pipeline } = options;
  const step = options.step ?? pipeline.spec;
  const instruction = options.instruction ?? null;
  let mode = options.mode;
  let given = options.first ?? null;
  let autoFix = false;
  const what = step.role === 'plan' ? 'Plan' : 'Spec';
  for (;;) {
    const r = given ?? (await runSpec(w, step, mode, instruction));
    given = null;
    const version = r.specVersion;
    // A Mermaid error starts one more run automatically, one time for each version that a person did not see.
    if (r.mermaidErrors > 0 && !autoFix) {
      autoFix = true;
      mode = 'revise';
      continue;
    }
    autoFix = false;
    if (pipeline.specApproval === 'auto') return { version, by: 'auto', user: null };
    const questionsMode = pipeline.specApproval === 'questions';
    // A version with a Mermaid error after the automatic run waits for a person.
    const clean = r.mermaidErrors === 0;
    if (questionsMode && clean && r.openQuestions === 0) return { version, by: 'no_questions', user: null };

    rt.approved = null;
    rt.approvedUser = null;
    rt.changesRequested = false;
    rt.reviewVersion = version;
    const { openQuestions } = r;
    const timeoutMinutes = pipeline.questionTimeoutMinutes;
    const timed = questionsMode && clean && openQuestions !== null && openQuestions > 0 && timeoutMinutes > 0;
    await setState(w, 'spec_review', step.role === 'plan' ? 'plan' : 'spec', {
      note: timed
        ? `Spec v${version} has ${openQuestions} open questions. ` +
          `With no answer in ${formatMinutes(timeoutMinutes)} and no open comments, ` +
          'the factory takes the recommended options.'
        : `${what} v${version} waits for a review.`,
    });
    if (patched(SPEC_TRANSLATION_PATCH)) {
      try {
        await translateSpec({ taskId, version });
      } catch {
        // The activity writes the error in the log. The dashboard shows English.
      }
    }
    const reviewed = () => rt.approved !== null || rt.changesRequested;
    if (timed && !(await waitFor(w, reviewed, timeoutMinutes * 60_000))) {
      const { accepted } = await act.acceptRecommended({ taskId, version });
      if (accepted) return { version, by: 'timeout', user: null };
      await waitFor(w, reviewed);
    } else if (!timed) {
      await waitFor(w, reviewed);
    }
    if (rt.approved !== null) return { version: rt.approved, by: 'person', user: rt.approvedUser };
    mode = 'revise';
  }
}

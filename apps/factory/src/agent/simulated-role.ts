import type { Emit, Finding, SpecQuestion, Usage } from '@ai-factory/shared';
import type { AgentInput, AgentResult } from './types';
import { type SimScript, simOutcome } from './sim-script';

export type Action =
  | { kind: 'think'; text: string }
  | { kind: 'tool'; name: string; input: string; output: string; ok?: boolean }
  | { kind: 'exec'; cmd: string[]; stdout: string[]; exitCode?: number };

export interface SimulatedRun {
  input: AgentInput;
  script: SimScript;
  notes: string;
  usage: Usage;
  emit: Emit;
}

export interface SimulatedOutputs {
  files: Record<string, string>;
  result?: Pick<AgentResult, 'plan' | 'triage' | 'replies'>;
}

export interface SimulatedRole {
  keepsNotes: boolean;
  actions(input: AgentInput, script: SimScript): Action[];
  stop?(run: SimulatedRun): AgentResult | null;
  findings(input: AgentInput, script: SimScript): Finding[];
  summary(input: AgentInput, findings: Finding[]): string;
  outputs(input: AgentInput, script: SimScript): SimulatedOutputs;
}

export function attemptIndex(input: AgentInput): number {
  return Math.max(input.attempt - 1, input.previousOutcomes.filter((o) => o === 'failed').length);
}

export const noFindings = (): Finding[] => [];

export const blockingCount = (findings: Finding[]) => findings.filter((f) => f.severity === 'blocking').length;

export const stepReport = (input: AgentInput): SimulatedOutputs => ({
  files: { [`out/${input.step.name}.md`]: `# ${input.step.name}\n\nSimulated result.\n` },
});

export const commentReplies = (input: AgentInput): AgentResult['replies'] =>
  (input.comments ?? []).map((c) => ({
    id: c.id,
    reply: `Changed the spec: "${c.body.slice(0, 60)}". See the section "Changes".`,
  }));

export function questionsFile(input: AgentInput, script: SimScript, role: 'spec' | 'plan'): string {
  const questions: SpecQuestion[] =
    simOutcome(script, role, attemptIndex(input)) !== 'questions'
      ? []
      : [
          {
            id: 'q1',
            question: 'What does the CLI print for an empty input?',
            options: ['"No records"', 'Nothing, exit code 0', 'An error, exit code 1'],
            recommended: 0,
          },
          {
            id: 'q2',
            question: 'Is an input with only spaces also empty?',
            options: ['Yes', 'No, it is an error'],
            recommended: 0,
          },
        ];
  return JSON.stringify(questions, null, 2);
}

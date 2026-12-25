import { failedResult } from './types';
import type { AgentInput } from './types';
import { type SimScript, simOutcome } from './sim-script';
import { attemptIndex, commentReplies, noFindings, questionsFile, type SimulatedRole } from './simulated-role';

export const simulatedSpecRole: SimulatedRole = {
  keepsNotes: true,
  actions: () => [
    { kind: 'think', text: 'I read the issue and examine the repository structure.' },
    { kind: 'tool', name: 'Glob', input: '**/*.kt', output: '37 files' },
    { kind: 'tool', name: 'Read', input: 'src/main/kotlin/Parser.kt', output: '212 lines' },
    {
      kind: 'think',
      text: 'The change touches the parser and the CLI. I write the spec with a sequence diagram.',
    },
    { kind: 'tool', name: 'Write', input: 'out/spec.md', output: 'Wrote 84 lines' },
    { kind: 'think', text: 'I write the notes for the next runs.' },
  ],
  stop: ({ input, script, usage }) =>
    simOutcome(script, 'spec', attemptIndex(input)) === 'fail'
      ? failedResult('Simulated failure (sim:specfail): the agent lost the connection to the model.', {
          summary: 'The spec run failed.',
          usage,
        })
      : null,
  findings: noFindings,
  summary: (input) => {
    if (input.problem) return 'Changed the spec for the problem report: added R5.';
    if (input.prReview) return 'Changed the spec for the PR review: the parser reads the file as a stream.';
    if (input.comments?.length) return `Changed the spec for ${input.comments.length} comments.`;
    return 'Wrote the first spec version with 2 diagrams.';
  },
  outputs: (input, script) => ({
    files: {
      'out/spec.md': specText(input, script),
      'out/questions.json': questionsFile(input, script, 'spec'),
    },
    result: { replies: commentReplies(input) },
  }),
};

function specText(input: AgentInput, script: SimScript): string {
  const brokenDiagram = simOutcome(script, 'spec', attemptIndex(input)) === 'mermaid';
  const diagram = brokenDiagram
    ? 'sequenceDiagram\n  CLI->>Parser parse(text)'
    : 'sequenceDiagram\n  CLI->>Parser: parse(text)\n  Parser-->>CLI: list of records';
  const changes: string[] = [];
  for (const c of input.comments ?? []) changes.push(`- Comment ${c.id}: ${c.body.replace(/\s+/g, ' ').slice(0, 80)}`);
  if (input.problem) changes.push('- The problem report of the code step: added R5, changed R2.');
  if (input.prReview) changes.push('- The PR review: the parser reads the file as a stream.');
  const r5 = input.problem || (input.spec ?? '').includes('**R5**');
  return `# Spec: ${input.issue.title}

## Goal

Parse an empty input and an input with only spaces with no error.

## Current behavior

\`parse("")\` returns \`null\`. The CLI then fails with a NullPointerException.

## Required behavior

The parser returns an empty list for an empty input.

## Requirements

1. **R1** \`parse("")\` returns an empty list.
2. **R2** ${r5 ? 'The error object keeps the message text.' : 'The parser keeps the old error format.'}
3. **R3** \`parse("   ")\` returns an empty list, and the error object has the position of the first bad character.
4. **R4** The CLI prints "No records" for an empty input.
${r5 ? `5. **R5** The error object has the field \`position\`.\n` : ''}
## Design

\`\`\`mermaid
${diagram}
\`\`\`

\`\`\`mermaid
flowchart LR
  input --> trim{"blank?"}
  trim -- yes --> empty["empty list"]
  trim -- no --> parse["parse lines"]
\`\`\`

| File | Change |
|---|---|
| src/main/kotlin/Parser.kt | Check for a blank input first |
| src/main/kotlin/Cli.kt | Print "No records" |

## Tests

- ParserTest: one test for each requirement.

## Out of scope

- Other input formats.
${changes.length ? `\n## Changes\n\n${changes.join('\n')}\n` : ''}`;
}

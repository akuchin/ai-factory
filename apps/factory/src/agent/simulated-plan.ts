import { type EpicPlan, planGraph } from '@ai-factory/shared';
import type { AgentInput } from './types';
import { formatSimScript, type SimScript, simOutcome } from './sim-script';
import { attemptIndex, commentReplies, noFindings, questionsFile, type SimulatedRole } from './simulated-role';

export const simulatedPlanRole: SimulatedRole = {
  keepsNotes: true,
  actions: () => [
    { kind: 'think', text: 'I read the epic and examine the modules that it touches.' },
    { kind: 'tool', name: 'Glob', input: 'src/**', output: '52 files' },
    { kind: 'think', text: 'The schema must come first. The API and the CLI do not touch the same files.' },
    { kind: 'tool', name: 'Write', input: 'out/plan.json', output: '3 stories' },
  ],
  findings: noFindings,
  summary: (input) =>
    input.comments?.length
      ? `Changed the plan for ${input.comments.length} comments.`
      : 'Split the epic into 3 stories: the schema first, then the API and the CLI at the same time.',
  outputs: (input, script) => {
    const plan = planOf(input, script);
    return {
      files: { 'out/plan.md': planText(input, plan), 'out/questions.json': questionsFile(input, script, 'plan') },
      result: { replies: commentReplies(input), plan },
    };
  },
};

function planOf(input: AgentInput, script: SimScript): EpicPlan {
  const { plan: _plan, ...storyScript } = script;
  const simBlock = formatSimScript(storyScript);
  const story = (key: string, title: string, dependsOn: string[], areas: string[]) => ({
    key,
    title,
    body: `${title}. Simulated story of the epic "${input.issue.title}".${simBlock ? `\n\n${simBlock}` : ''}`,
    acceptance: [`${title} works`, 'The tests pass'],
    dependsOn,
    areas,
  });
  const stories = [
    story('schema', 'Add the table for the records', [], ['src/db']),
    story('api', 'Add the API for the records', ['schema'], ['src/http']),
    story('cli', 'Add the CLI command for the records', ['schema'], ['src/cli']),
  ];
  const kind = simOutcome(script, 'plan', attemptIndex(input));
  if (input.splitCheck && kind === 'task') return { stories: stories.slice(0, 1) };
  if (kind === 'bigplan') {
    stories.push(story('docs', 'Document the records', ['api', 'cli'], ['docs']));
    stories.push(story('metrics', 'Count the records', ['api'], ['src/http/metrics']));
  }
  if (input.comments?.some((c) => /split/i.test(c.body))) {
    stories.push(story('cleanup', 'Remove the old record files', ['api'], ['src/legacy']));
  }
  return { stories };
}

function planText(input: AgentInput, plan: EpicPlan): string {
  return `## Summary

**Problem**: ${input.issue.title}.

**Idea**: split the work into ${plan.stories.length} stories on one epic branch.

## Stories

\`\`\`mermaid
${planGraph(plan.stories)}
\`\`\`

${plan.stories.map((s) => `### ${s.key}: ${s.title}\n\n${s.body.split('\n')[0]}\n\nDepends on: ${s.dependsOn.join(', ') || 'nothing'}.`).join('\n\n')}
`;
}

import { describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../src/agent/types';
import type { RepoConfig } from '../src/config';
import { persistResult } from '../src/temporal/step-result';
import type { Deps } from '../src/temporal/deps';
import { taskRow } from './helpers/typed-fakes';

const pattern = '^\\s*(?i)(TECH|CI)\\b.*';

function run(subjects: string[], commitMessage: { pattern: string; prefix: string } | null) {
  const mirror = {
    fetch: vi.fn(async () => ({ defaultBranch: 'main', baseSha: 'b' })),
    importBranch: vi.fn(async () => 'a'.repeat(40)),
    changedFiles: vi.fn(async () => []),
    log: vi.fn(async () => subjects.map((subject, i) => ({ sha: `${i}`.repeat(40), subject }))),
  };
  const deps = { mirror, store: { prs: { setTaskBranch: vi.fn(async () => {}) } } } as unknown as Deps;
  const result = {
    outcome: 'succeeded',
    findings: [],
    outputs: {},
    branchBundle: new Uint8Array([1]),
  } as never as AgentResult;
  return persistResult(deps, {
    task: taskRow({ commitMessage }),
    repo: { repo: 'o/a', with: [] } as unknown as RepoConfig,
    step: { role: 'code' } as never,
    runId: 'r',
    result,
    checkResult: null,
    baseSha: null,
    emit: vi.fn(),
  });
}

describe('the check of the agent commits after the import', () => {
  it('gives a blocking finding for a commit that does not match', async () => {
    const saved = await run(['TECH Add it', 'wip'], { pattern, prefix: 'TECH' });
    expect(saved.findings).toHaveLength(1);
    expect(saved.findings[0]).toMatchObject({
      severity: 'blocking',
      title: 'Commit messages do not match the pattern',
    });
    expect(saved.findings[0]?.detail).toContain('"wip"');
    expect(saved.findings[0]?.detail).not.toContain('"TECH Add it"');
  });

  it('gives no finding for matching commits or for a task with no pattern', async () => {
    expect((await run(['TECH Add it', 'ci: x'], { pattern, prefix: 'TECH' })).findings).toEqual([]);
    expect((await run(['wip'], null)).findings).toEqual([]);
  });
});

describe('the questions of the plan step', () => {
  it('saves out/questions.json of the plan run', async () => {
    const saveSpec = vi.fn(async () => 1);
    const deps = {
      store: {
        spec: { saveSpec },
        comments: { applyReplies: vi.fn(async () => {}), addComment: vi.fn(async () => {}) },
      },
    } as unknown as Deps;
    const questions = [{ id: 'q1', question: 'Which?', options: ['a', 'b'], recommended: 0 }];
    const enc = new TextEncoder();
    const result = {
      outcome: 'succeeded',
      findings: [],
      outputs: {
        'out/plan.md': enc.encode('## Summary\n\nx'),
        'out/questions.json': enc.encode(JSON.stringify(questions)),
      },
      plan: { stories: [] },
    } as never as AgentResult;
    await persistResult(deps, {
      task: taskRow({}),
      repo: { repo: 'o/a', with: [] } as unknown as RepoConfig,
      step: { role: 'plan' } as never,
      runId: 'r',
      result,
      checkResult: null,
      baseSha: null,
      emit: vi.fn(),
    });
    expect(saveSpec).toHaveBeenCalledWith(
      expect.anything(),
      'r',
      expect.anything(),
      expect.objectContaining({ questions }),
    );
  });
});

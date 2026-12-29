import { type Client, WorkflowNotFoundError } from '@temporalio/client';
import { describe, expect, it } from 'vitest';
import type { WorkflowSignals } from '../src/commands/workflow-signals';
import { createWorkflowSignals } from '../src/temporal/workflow-signals';

function setup(fail?: Error) {
  const sent: unknown[] = [];
  const client = {
    workflow: {
      getHandle: (workflowId: string) => ({
        signal: async (def: { name: string }, ...args: unknown[]) => {
          if (fail) throw fail;
          sent.push({ workflowId, name: def.name, args });
        },
      }),
    },
  };
  return { signals: createWorkflowSignals(client as unknown as Client), sent };
}

type Send = (s: WorkflowSignals) => Promise<unknown>;

const cases: [keyof WorkflowSignals, unknown[], Send][] = [
  ['stop', [], (s) => s.stop('wf')],
  ['retry', [], (s) => s.retry('wf')],
  ['cancel', [], (s) => s.cancel('wf')],
  ['approveSpec', [{ version: 2, repos: ['api'] }], (s) => s.approveSpec('wf', { version: 2, repos: ['api'] })],
  ['requestChanges', [], (s) => s.requestChanges('wf')],
  [
    'resolveProblem',
    [{ action: 'continue', instruction: 'go' }],
    (s) => s.resolveProblem('wf', { action: 'continue', instruction: 'go' }),
  ],
  ['epicAction', [{ action: 'skip', key: 'a' }], (s) => s.epicAction('wf', { action: 'skip', key: 'a' })],
  ['fixChecks', [], (s) => s.fixChecks('wf')],
  ['resolveConflict', [{ source: 'poller' }], (s) => s.resolveConflict('wf', { source: 'poller' })],
  ['prEvent', [{ kind: 'merged' }], (s) => s.prEvent('wf', { kind: 'merged' })],
];

describe('createWorkflowSignals', () => {
  it.each(cases)('sends the signal %s to the workflow with its argument', async (name, args, send) => {
    const { signals, sent } = setup();
    expect(await send(signals)).toEqual({ sent: true });
    expect(sent).toEqual([{ workflowId: 'wf', name, args }]);
  });

  it.each(cases)('%s tells that no workflow runs, and throws another error', async (_name, _args, send) => {
    const gone = setup(new WorkflowNotFoundError('workflow not found', 'wf', undefined));
    expect(await send(gone.signals)).toEqual({ sent: false, error: 'workflow not found' });
    const down = new Error('temporal down');
    await expect(send(setup(down).signals)).rejects.toBe(down);
  });
});

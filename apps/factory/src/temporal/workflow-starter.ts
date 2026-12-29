import { type Client, WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy } from '@temporalio/client';
import type { WorkflowStart, WorkflowStarter } from '../commands/workflow-starter';
import { errorMessage } from '../util';
import { environmentCheckWorkflow, onboardingWorkflow, taskWorkflow } from './workflows';

const outcome = async (start: Promise<unknown>): Promise<WorkflowStart> => {
  try {
    await start;
    return { started: true };
  } catch (err) {
    if (err instanceof WorkflowExecutionAlreadyStartedError) return { started: false, error: errorMessage(err) };
    throw err;
  }
};

export function createWorkflowStarter(client: Client, taskQueue: () => string): WorkflowStarter {
  return {
    startTask: (workflowId, input) =>
      outcome(
        client.workflow.start(taskWorkflow, {
          taskQueue: taskQueue(),
          workflowId,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          args: [input],
        }),
      ),
    startOnboarding: (workflowId, input) =>
      outcome(client.workflow.start(onboardingWorkflow, { taskQueue: taskQueue(), workflowId, args: [input] })),
    startEnvironmentCheck: (workflowId, input) =>
      outcome(client.workflow.start(environmentCheckWorkflow, { taskQueue: taskQueue(), workflowId, args: [input] })),
  };
}

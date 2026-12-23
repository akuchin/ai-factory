export interface TaskWorkflowInput {
  taskId: number;
  story?: boolean;
}

export interface TaskWorkflowResult {
  draft: boolean;
  rounds: number;
  openFindings: number;
  cancelled?: boolean;
  merged?: boolean;
  prRounds?: number;
}

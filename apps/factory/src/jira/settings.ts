export interface JiraStatuses {
  trigger: string;
  review: string;
  merged: string;
}

export interface JiraSettings {
  url: string;
  emailEnv: string;
  tokenEnv: string;
  project: string;
  filter?: string;
  branchField?: string;
  statuses: JiraStatuses;
}

export type JiraSite = Pick<JiraSettings, 'url' | 'emailEnv' | 'tokenEnv'>;

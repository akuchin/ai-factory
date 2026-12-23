import type { GitHubAuth } from '../github/auth';
import type { JiraSettings } from '../jira/settings';
import type { AuthorsMode } from './schema';

export interface RepoRef {
  repo: string;
  auth: GitHubAuth;
  branch?: string | null;
}

export interface RepoSettings extends RepoRef {
  label: string;
  authors: AuthorsMode;
  jira?: JiraSettings;
  branchLabelPrefix?: string;
}

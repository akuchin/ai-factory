import type { z } from 'zod';
import type { GitHubAuth } from '../github/auth';
import type { JiraSettings } from '../jira/settings';
import type { AgentSettings, AgentType, FileConfig } from './schema';

export type EnvironmentEnv = FileConfig['environments'][string]['env'];

export interface WithRepoConfig {
  repo: string;
  branch: string | null;
  path: string;
  description: string | null;
  always: boolean;
  auth: GitHubAuth;
}

export type EnvironmentTemplate = FileConfig['environments'][string];

export interface EnvironmentOverride {
  tools: Record<string, string>;
  env: Record<string, string>;
}

export type RepoConfig = Omit<
  FileConfig['repositories'][number],
  'with' | 'tokenEnv' | 'app' | 'jira' | 'environment'
> & {
  environment?: string;
  environmentOverride?: EnvironmentOverride;
  auth: GitHubAuth;
  jira?: JiraSettings;
  with: WithRepoConfig[];
};

export interface Config extends Omit<FileConfig, 'repositories'> {
  repositories: RepoConfig[];
  databaseUrl: string;
  temporalAddress: string;
  listenHost: string;
  listenPort: number;
  dataDir: string;
  dashboardDir: string;
  sessionKey: string | null;
  secretEnvNames: string[];
}

export type AgentSettingsValue = z.infer<typeof AgentSettings>;

export interface ConfiguredAgent {
  name: string;
  type: AgentType;
  settings: AgentSettingsValue;
}

export interface ConfigError {
  key: string;
  message: string;
}

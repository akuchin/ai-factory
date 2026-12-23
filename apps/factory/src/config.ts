import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import { isTranslationLang, MODEL_TIERS } from '@ai-factory/shared';
import { z } from 'zod';
import { authEnvNames, type GitHubAuth } from './github/auth';
import type { JiraSettings } from './jira/settings';
import {
  agentConfigErrors,
  agentErrors,
  authErrors,
  openAccessErrors,
  databaseUrlErrors,
  commitMessageErrors,
  environmentErrors,
  mcpErrors,
  placeErrors,
  processSettings,
  resolveRepositories,
  runnerErrors,
  secretEnvNames,
} from './config-rules';
import { errorMessage } from './util';
import { mergeLayers } from './merge';
import { isReservedTopDir, SecretName } from './names';
import { agentLayer } from './pipeline/load';
import { PipelineLayer, PipelineLimits } from './pipeline/schema';

export const DEFAULTS_PATH = fileURLToPath(new URL('../factory.defaults.yaml', import.meta.url));
const RepoName = z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');
const VarName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'use the name of an environment variable');
const GitAuthor = z.object({ name: z.string().min(1), email: z.string().email() });
export const WithPath = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use one folder name')
  .refine((p) => p !== '.git' && !isReservedTopDir(p), 'this folder name is reserved');
const BranchPrefix = z
  .string()
  .max(60)
  .regex(
    /^[a-z][a-z0-9_-]*(\/[a-z][a-z0-9_-]*)*$/,
    'use parts of lowercase letters, digits, "_", and "-", with a letter first, separated by "/"',
  )
  .refine((p) => !p.split('/').some((part) => part.startsWith('epic-')), 'a part cannot start with "epic-"');
export const AuthorsMode = z.enum(['trusted', 'any']);
export type AuthorsMode = z.infer<typeof AuthorsMode>;

const Languages = z
  .array(z.string().refine(isTranslationLang, 'use two lowercase letters, not en'))
  .superRefine((list, ctx) => {
    list.forEach((l, i) => {
      if (list.indexOf(l) !== i) ctx.addIssue({ code: 'custom', path: [i], message: `${l} occurs two times` });
    });
  });
const AppName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
const JiraSiteSchema = z
  .object({
    url: z.string().url().startsWith('https://', 'use an https URL'),
    emailEnv: EnvName,
    tokenEnv: EnvName,
  })
  .strict();
const JiraProject = z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'use a Jira project key: uppercase letters, digits, "_"');
const RepoJira = z
  .object({
    site: AppName,
    project: JiraProject,
    filter: z.string().optional(),
    branchField: z.string().min(1).optional(),
    statuses: z
      .object({
        trigger: z.string().min(1),
        review: z.string().min(1),
        merged: z.string(),
      })
      .strict(),
  })
  .strict();
const BranchName = z
  .string()
  .regex(/^[A-Za-z0-9._/-]+$/, 'use letters, digits, ".", "_", "/", and "-"')
  .refine((b) => !b.includes('..'), 'a branch has no ".."');
const WithRepoWithBranch = z
  .string()
  .regex(/^[^@]+@/, 'use owner/name@branch')
  .transform((v, ctx) => {
    const i = v.indexOf('@');
    const repo = RepoName.safeParse(v.slice(0, i));
    const branch = BranchName.safeParse(v.slice(i + 1));
    if (!repo.success || !branch.success) {
      ctx.addIssue({ code: 'custom', message: 'use owner/name@branch, with a correct branch' });
      return z.NEVER;
    }
    return {
      repo: repo.data,
      branch: branch.data,
      path: undefined,
      tokenEnv: undefined,
      app: undefined,
      description: undefined,
      always: undefined,
    };
  });
const WithRepo = z.union([
  WithRepoWithBranch,
  RepoName.transform((repo) => ({
    repo,
    branch: undefined,
    path: undefined,
    tokenEnv: undefined,
    app: undefined,
    description: undefined,
    always: undefined,
  })),
  z
    .object({
      repo: RepoName,
      branch: BranchName.optional(),
      path: WithPath.optional(),
      tokenEnv: EnvName.optional(),
      app: AppName.optional(),
      description: z.string().min(1).optional(),
      always: z.boolean().optional(),
    })
    .strict(),
]);

export const SECRET_REF = /\$\{secret:([a-z0-9][a-z0-9-]*)\}/g;
const McpServerName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
const McpCommon = {
  tools: z
    .array(z.string().regex(/^[A-Za-z0-9_.-]+$/, 'use letters, digits, ".", "_", and "-"'))
    .refine((t) => new Set(t).size === t.length, 'a tool is two times in the list')
    .optional(),
};
const McpServer = z.union([
  z
    .object({
      command: z.array(z.string().min(1)).min(1),
      env: z.record(z.string(), z.string()).optional(),
      ...McpCommon,
    })
    .strict(),
  z
    .object({
      url: z
        .string()
        .url()
        .regex(/^https?:\/\//, 'use an http or https URL'),
      headers: z.record(z.string(), z.string()).optional(),
      ...McpCommon,
    })
    .strict(),
]);
export type McpServer = z.infer<typeof McpServer>;

const SecretPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]+$/, 'use an absolute path with letters, digits, ".", "_", "-", and "/"')
  .refine((p) => !p.split('/').includes('..') && !p.endsWith('/'), 'use the path of a file')
  .refine((p) => p !== '/work' && !p.startsWith('/work/'), 'the folder /work belongs to the factory');

export const SIMULATED_AGENT = 'simulated';
export const AGENT_TYPES = ['claude-code', 'copilot-cli', 'opencode'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];
export const SECTION_TYPES = { claude: 'claude-code', copilot: 'copilot-cli', opencode: 'opencode' } as const;
export type AgentSection = keyof typeof SECTION_TYPES;
export const AGENT_SECTIONS = Object.keys(SECTION_TYPES) as AgentSection[];
const AGENT_SETTING_KEYS = ['models', 'credentialEnv', 'image', 'tools'] as const;
const INHERITED_KEYS = ['models', 'image', 'tools'] as const;

const ModelMap = z.record(
  z.enum(MODEL_TIERS),
  z.string().regex(/^[A-Za-z0-9._:/[\]-]+$/, 'use a model alias or a model name'),
);

const AzureVmPower = z
  .object({
    provider: z.literal('azure-vm'),
    resourceGroup: z.string().min(1),
    vm: z.string().min(1),
    idleMinutes: z.number().int().min(1),
    pollSeconds: z.number().positive(),
    startMinutes: z.number().positive(),
    stopMinutes: z.number().positive(),
  })
  .strict();
const PowerSchema = z.discriminatedUnion('provider', [AzureVmPower]);
export type PowerConfig = z.infer<typeof PowerSchema>;

export const AZURE_ENV = [
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_SUBSCRIPTION_ID',
] as const;
export const AZURE_FEDERATION_ENV = [
  'AZURE_FEDERATION_ISSUER',
  'AZURE_FEDERATION_SUBJECT',
  'AZURE_FEDERATION_KEY_FILE',
] as const;

const RoleName = z.string().min(1);
const Roles = z.union([RoleName.transform((r) => [r]), z.array(RoleName)]);
const ClaimPlace = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const AuthProviderCommon = {
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes')
    .refine((id) => id !== 'none', 'the id "none" is reserved'),
  name: z.string().min(1),
  issuer: z.string().url(),
  clientId: z.string().min(1),
  rolesClaims: z.array(ClaimPlace).min(1),
};
const CodeProvider = z.object({ ...AuthProviderCommon, flow: z.literal('code'), clientSecretEnv: EnvName }).strict();
const IdTokenProvider = z
  .object({
    ...AuthProviderCommon,
    flow: z.literal('id-token'),
    authorizationEndpoint: z.string().url(),
    jwksFile: z.string().min(1),
  })
  .strict();
const AuthProvider = z.discriminatedUnion('flow', [CodeProvider, IdTokenProvider]);

const ToolName = z
  .string()
  .regex(/^[A-Za-z0-9@][A-Za-z0-9@:/._-]*$/, 'use a mise tool name, for example java or aqua:owner/repo');
const ToolVersion = z
  .string({ error: 'write the version as a string in quotes, for example "8.10"' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, 'use a mise version, for example 21 or zulu-21.54.201.0');
const Tools = z.record(ToolName, ToolVersion);

const RepoEnvironment = z.union(
  [
    z.string().min(1),
    z
      .object({
        name: z.string().min(1).describe('The name of an environment template.'),
        tools: Tools.optional().describe('More mise tools, or other versions of the tools of the template.'),
        env: z
          .record(VarName, z.string())
          .optional()
          .describe('More plain variables, or other values of the plain variables of the template. No secrets.'),
      })
      .strict(),
  ],
  {
    error:
      'use the name of an environment, or { name, tools, env }. Each value of env is a plain string: a repository cannot add a secret',
  },
);

const CredentialItem = z.union([EnvName, z.object({ env: EnvName, as: EnvName }).strict()]);

const AgentSettings = z
  .object({
    models: ModelMap,
    credentialEnv: z
      .array(CredentialItem)
      .min(1)
      .describe('Each item is a variable name, or { env, as }: the factory variable env goes to the container as as.'),
    image: z.string().min(1),
    tools: Tools.describe('The mise tools of the agent CLI. The installer puts them in each run.'),
  })
  .strict();

const AgentSection = z.record(AppName, AgentSettings);

const SmtpSchema = z
  .object({
    host: z.string().min(1).describe('The host name of the SMTP server.'),
    port: z.number().int().min(1).max(65535).describe('The port of the SMTP server.'),
    secure: z.boolean().describe('true: TLS from the start of the connection (usually port 465).'),
    userEnv: EnvName.optional().describe('The environment variable with the SMTP user. Set it with passwordEnv.'),
    passwordEnv: EnvName.optional().describe('The environment variable with the SMTP password. Set it with userEnv.'),
  })
  .strict()
  .refine((s) => (s.userEnv === undefined) === (s.passwordEnv === undefined), {
    message: 'set userEnv and passwordEnv together, or none of them',
    path: ['userEnv'],
  });

const NotificationsSchema = z
  .object({
    email: z
      .object({
        from: z.string().min(1).describe('The sender address of the emails.'),
        smtp: SmtpSchema,
      })
      .strict()
      .optional()
      .describe('The email notifications. No block: no email.'),
  })
  .strict();

const RunLogsSchema = z
  .object({
    store: z.enum(['file', 'azure-blob']).describe('Where the logs of finished runs are kept: file or azure-blob.'),
    azureBlob: z
      .object({ account: z.string().trim().min(1), container: z.string().trim().min(1) })
      .strict()
      .optional()
      .describe('The Azure storage account and the container. Needed for the store azure-blob.'),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.store === 'azure-blob' && !v.azureBlob)
      ctx.addIssue({
        code: 'custom',
        path: ['azureBlob'],
        message: 'The store azure-blob needs azureBlob.account and azureBlob.container.',
      });
  });

export const FileSchema = z.object({
  publicUrl: z.string().url().describe('The address that the browser uses.'),
  docsUrl: z
    .string()
    .url()
    .refine((v) => URL.canParse(v) && ['http:', 'https:'].includes(new URL(v).protocol), 'use an http or https URL')
    .nullable()
    .describe('The address of the documentation that the dashboard header links to. null hides the link.'),
  authProviders: z.array(AuthProvider).describe('The login providers (OIDC). No provider: no login.'),
  notifications: NotificationsSchema.optional().describe('The notifications to the users.'),
  admins: Roles.describe('The roles with all rights on all repositories.'),
  gitAuthor: GitAuthor.describe('The Git author of the commits of the agents.'),
  pollIntervalSeconds: z.number().int().min(5).describe('The time between two reads of the trackers, in seconds.'),
  checkIntervalSeconds: z
    .number()
    .int()
    .min(30)
    .describe('The time between two checks of the repositories, in seconds.'),
  agent: z
    .string()
    .min(1)
    .describe('The name of the agent of all steps: simulated, or an agent of claude, copilot, or opencode.'),
  claude: AgentSection.describe('The Claude Code agents by name: models, credentials, image, and tools.'),
  copilot: AgentSection.describe('The Copilot CLI agents by name: models, credentials, image, and tools.'),
  opencode: AgentSection.describe(
    'The OpenCode agents by name: models (provider/model IDs of OpenCode), credentials, image, and tools.',
  ),
  github: z
    .object({
      write: z.boolean(),
      branchLabelPrefix: z.string().min(1),
      apps: z.record(AppName, z.object({ appIdEnv: EnvName, privateKeyEnv: EnvName }).strict()),
    })
    .strict()
    .describe('The GitHub access: write mode and the GitHub Apps.'),
  jira: z
    .object({ sites: z.record(AppName, JiraSiteSchema) })
    .strict()
    .describe('The Jira Cloud sites by name.'),
  secrets: z
    .record(SecretName, z.union([z.object({ file: z.string().min(1) }).strict(), z.object({ env: EnvName }).strict()]))
    .describe('The project secrets by name. Each one has a file or an env source.'),
  environments: z
    .record(
      z.string().regex(/^[a-z0-9-]+$/),
      z
        .object({
          image: z.string().min(1),
          volumes: z.array(
            z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/), path: z.string().startsWith('/') }),
          ),
          files: z.array(z.object({ secret: SecretName, path: SecretPath }).strict()),
          env: z
            .record(VarName, z.union([z.string(), z.object({ secret: SecretName }).strict()]))
            .describe(
              'The variables of the agent container. A string is a plain value. { secret: name } is a project secret.',
            ),
          docker: z.boolean(),
          tools: Tools.describe(
            'The mise tools of the environment. The installer puts them and the agent CLI in each run.',
          ),
        })
        .strict(),
    )
    .describe('The environment templates by name.'),
  toolcache: z
    .object({
      image: z.string().min(1).describe('The image of the installer. It must have mise, flock, and jq.'),
      volume: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
        .describe('The Docker volume on each runner host that keeps the installed tools.'),
    })
    .strict()
    .describe('The tool cache of the runners: the agent CLI and the tools of the environments.'),
  mcpServers: z
    .record(McpServerName, McpServer)
    .describe('The MCP servers by name. A repository grants them in "mcp".'),
  runLogs: RunLogsSchema.describe('The store of the logs of finished runs.'),
  simulation: z
    .object({ stepSeconds: z.number().min(1) })
    .strict()
    .describe('The settings of the simulated agent.'),
  epicPlan: z
    .object({ maxStories: z.number().int().min(1) })
    .strict()
    .describe('The limit of the plan of an epic.'),
  ciFailureContext: z
    .object({
      summaryChars: z.number().int().min(1),
      annotations: z.number().int().min(0),
      annotationChars: z.number().int().min(1),
      logLines: z.number().int().min(0),
      logChars: z.number().int().min(1),
      totalChars: z.number().int().min(1),
    })
    .strict()
    .describe('The size limits of the failed CI checks that a PR round gives to the agent.'),
  settingsHistory: z
    .number()
    .int()
    .min(0)
    .describe('The number of old versions of factory.yaml that the settings page keeps.'),
  configWatchSeconds: z
    .number()
    .int()
    .min(5)
    .describe('The seconds between two reads of factory.yaml. A new version of the file applies as a reload.'),
  reconnectSeconds: z
    .number()
    .int()
    .min(0)
    .describe('The seconds after the start in which a step can connect again to an agent run that the restart kept.'),
  reports: z
    .object({ defaultFrom: z.string().min(1) })
    .strict()
    .describe('The settings of the reports page.'),
  apiTokens: z
    .object({
      dayChoices: z
        .array(z.number().int().min(1).max(3650))
        .min(1)
        .describe('The lifetimes in days that a user can choose for an API token.'),
      neverExpires: z.boolean().describe('Permit API tokens with no expiry.'),
      maxPerUser: z.number().int().min(1).describe('The most API tokens of one user. Expired tokens count.'),
    })
    .strict()
    .describe('The settings of the read-only API tokens (the oidc mode only).'),
  translation: z
    .object({
      languages: Languages,
      level: z.enum(MODEL_TIERS),
      glossary: z.array(z.string().min(1)),
      maxCostUsd: z.number().positive(),
      maxSeconds: z.number().int().positive(),
    })
    .strict()
    .describe('The translation of specs and replies to the review languages.'),
  onboarding: z
    .object({
      model: z.enum(MODEL_TIERS),
      maxRounds: z.number().int().min(1).max(5),
      maxMinutes: z.number().positive(),
      maxCostUsd: z.number().positive(),
    })
    .strict()
    .describe('The onboarding run, in which an agent writes .ai-factory/. The limits apply to one agent run.'),
  pipeline: PipelineLayer.describe('The pipeline settings of each repository.'),
  pipelineLimits: PipelineLimits.describe('The highest values of the pipeline settings of each repository.'),
  repositories: z
    .array(
      z
        .object({
          repo: RepoName.describe('The GitHub repository as owner/name.'),
          tokenEnv: EnvName.optional().describe(
            'The environment variable with a fine-grained token of this repository.',
          ),
          app: AppName.optional().describe('The name of a GitHub App in github.apps.'),
          label: z.string().min(1).describe('The label that starts a task.'),
          authors: AuthorsMode.describe('trusted: only trusted authors start a task. any: all authors.'),
          runsOn: z.array(z.string().min(1)).describe('The runner labels that a run of this repository can use.'),
          environment: RepoEnvironment.optional().describe(
            'The name of an environment template, or { name, tools, env } to change its tools and plain variables.',
          ),
          mcp: z
            .array(McpServerName)
            .refine((m) => new Set(m).size === m.length, 'a server is two times in the list')
            .optional()
            .describe('The names of the MCP servers that this repository grants to its steps.'),
          gitAuthor: GitAuthor.optional().describe('The Git author of this repository.'),
          branches: z
            .array(z.string().min(1))
            .describe(
              'The branches that a task can go to. "*" matches any text. The default branch is always permitted.',
            ),
          github: z
            .object({ branchLabelPrefix: z.string().min(1).optional() })
            .strict()
            .optional()
            .describe('The GitHub settings of this repository.'),
          branchPrefix: BranchPrefix.describe(
            'The task branches of this repository and of its "with" repositories: <branchPrefix>/<issue>.',
          ),
          commitMessage: z
            .object({ pattern: z.string().min(1).optional() })
            .strict()
            .describe('The commit message rule of this repository.'),
          agent: z.string().min(1).optional().describe('The name of the agent of this repository.'),
          jira: RepoJira.optional().describe('The Jira project that gives the tasks of this repository.'),
          with: z.array(WithRepo).describe('More repositories of a task.'),
          access: z
            .object({ viewers: Roles, approvers: Roles })
            .strict()
            .describe('The roles that can view and approve.'),
          pipeline: PipelineLayer.optional().describe('The pipeline settings of this repository.'),
          pipelineLimits: PipelineLimits.describe('The highest pipeline values of this repository.'),
          translation: z
            .object({ languages: Languages })
            .strict()
            .optional()
            .describe('The review languages of this repository.'),
        })
        .strict(),
    )
    .min(1, 'add at least one repository')
    .describe('The target repositories.'),
  runners: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/),
        type: z.enum(['simulated', 'docker']),
        host: z.string(),
        slots: z.number().int().min(1),
        labels: z.array(z.string().min(1)),
        pull: z.enum(['always', 'missing', 'never']),
        commandSeconds: z.number().int().min(1),
        power: PowerSchema.optional(),
      }),
    )
    .min(1)
    .describe('The runners that execute the runs.'),
  temporal: z
    .object({ namespace: z.string(), taskQueue: z.string(), uiUrl: z.string().url() })
    .strict()
    .describe('The connection settings of Temporal.'),
});

export const ItemDefaults = z
  .object({
    repository: z.record(z.string(), z.unknown()),
    environment: z.record(z.string(), z.unknown()),
    runner: z.record(z.string(), z.unknown()),
    authProvider: z.record(z.string(), z.unknown()),
    smtp: z.record(z.string(), z.unknown()),
    power: z.record(z.string(), z.unknown()),
  })
  .strict();

export type FileConfig = z.infer<typeof FileSchema>;
export type EnvironmentEnv = FileConfig['environments'][string]['env'];

export function plainEnv(env: EnvironmentEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])),
  );
}

export function secretEnv(env: EnvironmentEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) => (typeof value === 'string' ? [] : [[name, value.secret]])),
  );
}

export function repoEnvironment(
  config: Pick<Config, 'environments'>,
  repo: Pick<RepoConfig, 'environment' | 'environmentOverride'>,
): EnvironmentTemplate | undefined {
  const template = repo.environment ? config.environments[repo.environment] : undefined;
  const override = repo.environmentOverride;
  if (!template || !override) return template;
  return {
    ...template,
    tools: { ...template.tools, ...override.tools },
    env: { ...template.env, ...override.env },
  };
}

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

export function branchLabelPrefix(config: Pick<Config, 'github'>, repo: Pick<RepoConfig, 'github'>): string {
  return repo.github?.branchLabelPrefix ?? config.github.branchLabelPrefix;
}

export type AgentSettingsValue = z.infer<typeof AgentSettings>;

export interface ConfiguredAgent {
  name: string;
  type: AgentType;
  settings: AgentSettingsValue;
}

export function agentsOf(config: Pick<Config, AgentSection>): ConfiguredAgent[] {
  return AGENT_SECTIONS.flatMap((section) =>
    Object.entries(config[section]).map(([name, settings]) => ({ name, type: SECTION_TYPES[section], settings })),
  );
}

export function agentNamesOf(config: Pick<Config, AgentSection>): string[] {
  return [SIMULATED_AGENT, ...agentsOf(config).map((a) => a.name)];
}

export function configuredAgent(config: Pick<Config, AgentSection>, name: string): ConfiguredAgent | undefined {
  return agentsOf(config).find((a) => a.name === name);
}

export function agentFor(config: Pick<Config, 'agent'>, repo: Pick<RepoConfig, 'agent'>): string {
  return repo.agent ?? config.agent;
}

export function repoLanguages(config: Pick<Config, 'translation' | 'repositories'>, repo: string): string[] {
  const own = config.repositories.find((x) => x.repo === repo)?.translation?.languages;
  return own ?? config.translation.languages;
}

function readYaml(path: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
}

const asList = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
const asMap = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export interface ConfigError {
  key: string;
  message: string;
}

const issueKey = (path: PropertyKey[]) => path.map(String).join('.');
const REMOVED_KEYS: Record<string, string> = {
  epicLabel: '`epicLabel` was removed: the label `factory` starts each task, and `epic.autoSplit` makes an epic.',
};

const NOT_SET = (iss: { code: string; input?: unknown; keys?: string[] }) => {
  if (iss.code === 'invalid_type' && iss.input == null) return 'set this value in factory.yaml';
  if (iss.code === 'unrecognized_keys') {
    const key = iss.keys?.find((k) => k in REMOVED_KEYS);
    if (key) return REMOVED_KEYS[key];
  }
  return undefined;
};

function agentSections(rest: Record<string, unknown>): { value: Record<string, unknown> } | { errors: ConfigError[] } {
  const errors: ConfigError[] = [];
  const value: Record<string, unknown> = {};
  for (const section of AGENT_SECTIONS) {
    const map = asMap(rest[section]);
    if (!map) continue;
    const builtin = SECTION_TYPES[section];
    if (AGENT_SETTING_KEYS.some((k) => k in map)) {
      errors.push({ key: section, message: `move the settings to \`${section}.${builtin}\`` });
      continue;
    }
    const base = asMap(map[builtin]) ?? {};
    const inherited = Object.fromEntries(INHERITED_KEYS.filter((k) => k in base).map((k) => [k, base[k]]));
    value[section] = Object.fromEntries(
      Object.entries(map).map(([name, a]) => [name, name === builtin ? a : mergeLayers(inherited, a)]),
    );
  }
  return errors.length > 0 ? { errors } : { value };
}

function withItemDefaults(raw: unknown): { value: unknown } | { errors: ConfigError[] } {
  const all = asMap(raw);
  if (!all) return { value: raw };
  const { defaults, ...rest } = all;
  const d = ItemDefaults.safeParse(defaults);
  if (!d.success) {
    return { errors: d.error.issues.map((i) => ({ key: issueKey(['defaults', ...i.path]), message: i.message })) };
  }
  const { jira: jiraDefaults, ...repositoryDefaults } = d.data.repository;
  const repositories = asList(rest.repositories)?.map((r) => {
    const repo = mergeLayers(repositoryDefaults, asMap(r)?.jira === undefined ? undefined : { jira: jiraDefaults }, r);
    const own = asMap(repo)?.pipelineLimits;
    return asMap(repo) ? { ...asMap(repo), pipelineLimits: mergeLayers(rest.pipelineLimits, own) } : repo;
  });
  const authProviders = asList(rest.authProviders)?.map((p) => mergeLayers(d.data.authProvider, p));
  const notifications = asMap(rest.notifications);
  const email = asMap(notifications?.email);
  const withSmtp =
    notifications && email
      ? { notifications: { ...notifications, email: { ...email, smtp: mergeLayers(d.data.smtp, email.smtp) } } }
      : {};
  const sections = agentSections(rest);
  if ('errors' in sections) return sections;
  const environments = asMap(rest.environments);
  const runners = asList(rest.runners)?.map((r) => {
    const runner = asMap(mergeLayers(d.data.runner, r));
    return runner?.power ? { ...runner, power: mergeLayers(d.data.power, runner.power) } : (runner ?? r);
  });
  return {
    value: {
      ...rest,
      ...sections.value,
      ...(repositories ? { repositories } : {}),
      ...(environments
        ? {
            environments: Object.fromEntries(
              Object.entries(environments).map(([k, e]) => [k, mergeLayers(d.data.environment, e)]),
            ),
          }
        : {}),
      ...(runners ? { runners } : {}),
      ...(authProviders ? { authProviders } : {}),
      ...withSmtp,
    },
  };
}

export function pipelineLayers(
  config: Pick<Config, 'agent' | 'pipeline'>,
  repo: Pick<RepoConfig, 'agent' | 'pipeline'>,
): PipelineLayer[] {
  return [
    agentLayer(config.agent),
    config.pipeline,
    ...(repo.agent ? [agentLayer(repo.agent)] : []),
    ...(repo.pipeline ? [repo.pipeline] : []),
  ];
}

export const RESTART_KEYS = ['runners', 'authProviders', 'temporal', 'publicUrl', 'simulation', 'runLogs'] as const;

export const SETTING_KEYS = Object.keys(FileSchema.shape) as (keyof FileConfig)[];

export { agentErrors, permittedAgents } from './config-rules';

export function missingEnvNames(config: Config, env: NodeJS.ProcessEnv): string[] {
  const names = [
    ...config.repositories.flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)]).flatMap((a) => authEnvNames(a)),
    ...Object.values(config.github.apps).flatMap((a) => [a.appIdEnv, a.privateKeyEnv]),
    ...Object.values(config.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
  ];
  return [...new Set(names)].filter((n) => !env[n]).sort();
}

type ParsedConfig = { ok: true; config: Config } | { ok: false; errors: ConfigError[] };

function removedMcpKeyErrors(value: unknown): ConfigError[] {
  return Object.entries(asMap(asMap(value)?.mcpServers) ?? {})
    .filter(([, server]) => 'readOnly' in (asMap(server) ?? {}))
    .map(([name]) => ({
      key: issueKey(['mcpServers', name]),
      message: '`readOnly` was removed: delete it, and limit the server with `tools` and a read-only token.',
    }));
}

function parseLayers(text: string): { data: FileConfig } | { errors: ConfigError[] } {
  let user: unknown;
  try {
    user = parse(text);
  } catch (err) {
    return { errors: [{ key: '', message: errorMessage(err) }] };
  }
  if (!asMap(user)) return { errors: [{ key: '', message: 'the file must be a map of settings.' }] };
  const layered = withItemDefaults(mergeLayers(readYaml(DEFAULTS_PATH), user));
  if ('errors' in layered) return { errors: layered.errors };
  const removed = removedMcpKeyErrors(layered.value);
  if (removed.length > 0) return { errors: removed };
  const parsed = FileSchema.safeParse(layered.value, { error: NOT_SET });
  if (!parsed.success) {
    return { errors: parsed.error.issues.map((i) => ({ key: issueKey(i.path), message: i.message })) };
  }
  return { data: parsed.data };
}

export function resolvedRepositoryItems(text: string): unknown[] {
  const layered = withItemDefaults(mergeLayers(readYaml(DEFAULTS_PATH), parse(text)));
  return 'value' in layered ? (asList(asMap(layered.value)?.repositories) ?? []) : [];
}

export function parseConfigText(text: string, env: NodeJS.ProcessEnv = process.env): ParsedConfig {
  const layers = parseLayers(text);
  if ('errors' in layers) return { ok: false, errors: layers.errors };
  const { data } = layers;
  const auth = authErrors(data, env);
  const resolved = resolveRepositories(data);
  const errors = [
    ...environmentErrors(data),
    ...mcpErrors(data),
    ...commitMessageErrors(data),
    ...auth.errors,
    ...openAccessErrors(data),
    ...resolved.errors,
    ...placeErrors(resolved.repositories),
    ...agentConfigErrors(data),
    ...agentErrors(data),
    ...runnerErrors(data),
    ...databaseUrlErrors(env),
  ];
  if (errors.length > 0) return { ok: false, errors };
  const repositories = resolved.repositories.map((r) => r.repo);
  const config = {
    ...data,
    repositories,
    ...processSettings(env),
    sessionKey: auth.sessionKey,
    secretEnvNames: secretEnvNames(data, repositories, auth.sessionKey),
  };
  return { ok: true, config };
}

function formatConfigErrors(path: string, errors: ConfigError[]): string {
  const lines = errors.map((e) => (e.key ? `${e.key}: ${e.message}` : e.message));
  return `The configuration file ${path} is not correct:\n${lines.join('\n')}`;
}

export function configFilePath(env: NodeJS.ProcessEnv): string {
  return resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = configFilePath(env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
  const result = parseConfigText(text, env);
  if (!result.ok) throw new Error(formatConfigErrors(path, result.errors));
  return result.config;
}

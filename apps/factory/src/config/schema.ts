import { isTranslationLang, MAX_IMAGE_BUILD_MINUTES, MAX_SETUP_MINUTES, MODEL_TIERS } from '@ai-factory/shared';
import { z } from 'zod';
import { isReservedTopDir, SecretName } from '../names';
import { PipelineLayer, PipelineLimits } from '../pipeline/schema';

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
export const AGENT_SETTING_KEYS = ['models', 'credentialEnv', 'image', 'tools'] as const;
export const INHERITED_KEYS = ['models', 'image', 'tools'] as const;

const ModelMap = z.record(
  z.enum(MODEL_TIERS),
  z.string().regex(/^[A-Za-z0-9._:/[\]-]+$/, 'use a model alias or a model name'),
);

const PowerTimes = {
  idleMinutes: z.number().int().min(1),
  pollSeconds: z.number().positive(),
  startMinutes: z.number().positive(),
  stopMinutes: z.number().positive(),
};
const AzureVmPower = z
  .object({
    provider: z.literal('azure-vm'),
    resourceGroup: z.string().min(1),
    vm: z.string().min(1),
    ...PowerTimes,
  })
  .strict();
const AwsEc2Power = z
  .object({
    provider: z.literal('aws-ec2'),
    region: z.string().regex(/^[a-z]+(-[a-z]+)+-\d+$/, 'use a region name, for example eu-central-1'),
    instanceId: z.string().regex(/^i-[0-9a-f]+$/, 'use an instance ID, for example i-0123456789abcdef0'),
    ...PowerTimes,
  })
  .strict();
const PowerSchema = z.discriminatedUnion('provider', [AzureVmPower, AwsEc2Power]);
export type PowerConfig = z.infer<typeof PowerSchema>;

export const AWS_ENV = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'] as const;

export const AZURE_STORAGE_KEY_ENV = 'FACTORY_AZURE_STORAGE_KEY';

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

export const AgentSettings = z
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

function isPlainHttpUrl(value: string): boolean {
  if (!URL.canParse(value) || /[?#]/.test(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}

const StoreEndpoint = z
  .string()
  .refine(isPlainHttpUrl, 'use an http or https URL with no user, password, query, or fragment')
  .optional();

const StorageSchema = z
  .object({
    type: z.enum(['file', 'azure-blob', 's3']).describe('Where the logs and the screenshots are kept.'),
    s3: z
      .object({
        bucket: z.string().trim().min(1),
        region: z.string().trim().min(1),
        prefix: z
          .string()
          .regex(/^(?!\/).*\/$/, 'must end with / and must not start with /')
          .optional(),
        endpoint: StoreEndpoint,
        forcePathStyle: z.boolean().optional(),
      })
      .strict()
      .optional()
      .describe('The S3 bucket. Needed for the type s3.'),
    azureBlob: z
      .object({ account: z.string().trim().min(1), container: z.string().trim().min(1), endpoint: StoreEndpoint })
      .strict()
      .optional()
      .describe('The Azure storage account and the container. Needed for the type azure-blob.'),
  })
  .strict()
  .superRefine((v, ctx) => {
    const section = ({ file: null, s3: 's3', 'azure-blob': 'azureBlob' } as const)[v.type];
    if (section && !v[section])
      ctx.addIssue({ code: 'custom', path: [section], message: `The type ${v.type} needs the section ${section}.` });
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
          image: z.string().min(1).optional().describe('The image of the agent container. Or "dockerfile".'),
          dockerfile: z
            .string()
            .optional()
            .describe('The text of a Dockerfile. The factory builds the image on the runner host. Or "image".'),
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
  imageBuild: z
    .object({
      maxMinutes: z.number().positive().max(MAX_IMAGE_BUILD_MINUTES).describe('The time limit of one build.'),
      maxAgeDays: z.number().int().min(1).describe('The age at which the factory builds an image again.'),
    })
    .strict()
    .describe('The builds of the images of the environments that have a "dockerfile".'),
  runnerDisk: z
    .object({
      cleanBelowPercent: z
        .number()
        .min(0)
        .max(90)
        .describe('The free disk space, in percent, below which the factory removes the caches of a runner host.'),
      stopBelowPercent: z
        .number()
        .min(0)
        .max(90)
        .describe('The free disk space, in percent, below which a runner host gets no new runs. 0 turns it off.'),
      tidyHours: z.number().min(1).describe('The hours between two removals of old images and containers.'),
      buildCacheDays: z.number().int().min(1).describe('The age at which the regular removal deletes build cache.'),
    })
    .strict()
    .refine((d) => d.stopBelowPercent <= d.cleanBelowPercent, {
      path: ['stopBelowPercent'],
      message: 'stopBelowPercent must not be above cleanBelowPercent.',
    })
    .describe('The disk space of the runner hosts: when the factory removes old images and caches.'),
  mcpServers: z
    .record(McpServerName, McpServer)
    .describe('The MCP servers by name. A repository grants them in "mcp".'),
  storage: StorageSchema.describe('The object store of the logs of finished runs and the screenshots.'),
  runLogs: RunLogsSchema.describe('The old setting of the store of the run logs. Use storage.'),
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
  issueAttachments: z
    .object({
      maxCount: z.number().int().min(0),
      maxFileMb: z.number().positive(),
      maxTotalMb: z.number().positive(),
      maxSeconds: z.number().int().min(1),
    })
    .strict()
    .describe('The limits of the attachments of an issue that the factory gives to the agent.'),
  screenshots: z
    .object({
      maxCount: z.number().int().min(0),
      maxFileMb: z.number().positive().max(10),
      keepDays: z.number().int().min(1),
    })
    .strict()
    .describe('The screenshots that the agents make of a UI change.'),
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
        setupMinutes: z.number().positive().max(MAX_SETUP_MINUTES),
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
export const RESTART_KEYS = [
  'runners',
  'authProviders',
  'temporal',
  'publicUrl',
  'simulation',
  'runLogs',
  'storage',
] as const;

export const SETTING_KEYS = Object.keys(FileSchema.shape) as (keyof FileConfig)[];

import type { Emit } from '@ai-factory/shared';

import type { FileBundle } from '../files/bundle';

export type { FileBundle };

export interface WorkspaceSpec {
  taskId: number;
  runId: string;
  image: string;
  env: Record<string, string>;
  vars?: Record<string, string>;
  volumes?: { name: string; path: string }[];
  docker?: boolean;
  tools?: ToolsSpec;
  build?: ImageBuild;
}

export interface ImageBuild {
  template: string;
  dockerfile: string;
  maxSeconds: number;
  maxAgeDays: number;
}

export interface ToolsSpec {
  image: string;
  volume: string;
  tools: Record<string, string>;
  lock: string;
  lockPage: string;
}

export const TOOLS_DIR = '/opt/mise';

export type SetupPhase =
  'tools_lock' | 'image_build' | 'tools_install' | 'docker_daemon' | 'container' | 'copy' | 'repository_setup';

export type SetupProgress = (phase: SetupPhase | 'ready') => void;

const REMOVE_LIMIT_MS = 60_000;

export const removeLimit = (): AbortSignal => AbortSignal.timeout(REMOVE_LIMIT_MS);

export interface Workspace {
  id: string;
  runner: string;
  runId: string;
}

export interface ExecOptions {
  env?: Record<string, string>;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  signal: AbortSignal;
  waitForLog?: WaitForLog;
}

export interface DetachedOptions {
  env?: Record<string, string>;
  signal: AbortSignal;
}

export interface FollowOptions {
  fromLine: number;
  onStdout: (line: string, lineNumber: number) => void;
  signal: AbortSignal;
  waitForLog?: WaitForLog;
}

export interface WorkspaceState {
  workspace: Workspace | null;
  started: boolean;
  exited: boolean;
}

export const RUN_DIR = '/work/run';

export const SHUTDOWN_ABORT = 'shutdown';
export const LOG_CONFLICT_ABORT = 'log_conflict';
export type WaitForLog = () => Promise<void> | null;

export interface RunnerHealth {
  ok: boolean;
  detail: string;
}

export interface CopyInOptions {
  mode?: number;
  signal?: AbortSignal;
}

export interface CopyOutOptions {
  signal?: AbortSignal;
}

export interface DiskPlan {
  probeImage: string;
  images: string[];
  toolVolume: string;
  cacheVolumes: string[];
  buildCacheDays: number;
}

export interface RunnerDisk {
  freePercent(plan: DiskPlan): Promise<number>;
  removeLeftRuns(): Promise<void>;
  tidy(plan: DiskPlan): Promise<void>;
  reclaim(plan: DiskPlan): AsyncIterable<void>;
}

export interface Runner {
  readonly name: string;
  readonly type: string;
  readonly host: string;
  readonly slots: number;
  readonly setupSeconds: number;
  readonly disk?: RunnerDisk;

  start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal, onSetup?: SetupProgress): Promise<Workspace>;
  copyIn(ws: Workspace, files: FileBundle, opts?: CopyInOptions): Promise<void>;
  exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }>;
  execDetached(ws: Workspace, cmd: string[], opts: DetachedOptions): Promise<void>;
  follow(ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }>;
  inspect(runId: string): Promise<WorkspaceState>;
  copyOut(ws: Workspace, paths: string[], opts?: CopyOutOptions): Promise<FileBundle>;
  remove(ws: Workspace, signal?: AbortSignal): Promise<void>;
  listOrphans(activeRunIds: Set<string>): Promise<Workspace[]>;
  health(signal?: AbortSignal): Promise<RunnerHealth>;
  lockTools(image: string, tools: Record<string, string>, opts: LockToolsOptions): Promise<ToolLock[]>;
}

export const TOOL_PLATFORMS = ['linux-x64', 'linux-arm64'] as const;

export type ToolPlatforms = Record<string, Record<string, unknown>>;

export interface ToolLock {
  tool: string;
  request: string;
  version: string;
  backend: string;
  platforms: ToolPlatforms;
  options: Record<string, unknown> | null;
}

export interface LockToolsOptions {
  bump?: boolean;
  signal?: AbortSignal;
}

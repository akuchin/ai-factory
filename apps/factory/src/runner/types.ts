import type { Emit } from '@ai-factory/shared';

export type FileBundle = Record<string, Uint8Array>;

export interface WorkspaceSpec {
  taskId: number;
  runId: string;
  image: string;
  env: Record<string, string>;
  volumes?: { name: string; path: string }[];
  docker?: boolean;
}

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
}

export interface DetachedOptions {
  env?: Record<string, string>;
  signal: AbortSignal;
}

export interface FollowOptions {
  fromLine: number;
  onStdout: (line: string, lineNumber: number) => void;
  signal: AbortSignal;
}

export interface WorkspaceState {
  workspace: Workspace | null;
  started: boolean;
  exited: boolean;
}

export const RUN_DIR = '/work/run';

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

export interface Runner {
  readonly name: string;
  readonly type: string;
  readonly host: string;
  readonly slots: number;

  start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace>;
  copyIn(ws: Workspace, files: FileBundle, opts?: CopyInOptions): Promise<void>;
  exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }>;
  execDetached(ws: Workspace, cmd: string[], opts: DetachedOptions): Promise<void>;
  follow(ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }>;
  inspect(runId: string): Promise<WorkspaceState>;
  copyOut(ws: Workspace, paths: string[], opts?: CopyOutOptions): Promise<FileBundle>;
  remove(ws: Workspace): Promise<void>;
  listOrphans(activeRunIds: Set<string>): Promise<Workspace[]>;
  health(signal?: AbortSignal): Promise<RunnerHealth>;
}

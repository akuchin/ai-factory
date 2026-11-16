import type { Emit } from '@ai-factory/shared';

/** Files by path. The factory copies them into and out of a workspace. */
export type FileBundle = Record<string, Uint8Array>;

export interface WorkspaceSpec {
  taskId: number;
  runId: string;
  /** The container image. The Docker runner uses it from stage 2. */
  image: string;
  /** The environment variables of the workspace. The factory gives only the granted secrets. */
  env: Record<string, string>;
  /** Named volumes on the runner host, for example build caches. They are not factory folders. */
  volumes?: { name: string; path: string }[];
  /**
   * A Docker daemon for the run, for example for Testcontainers. The Docker runner starts a docker:dind sidecar
   * in a network of the run. The workspace gets DOCKER_HOST. The host socket is never in the workspace.
   */
  docker?: boolean;
}

export interface Workspace {
  /** The container ID or another runner-specific ID. */
  id: string;
  runner: string;
  runId: string;
}

export interface ExecOptions {
  /** Environment variables for this command only. */
  env?: Record<string, string>;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  signal: AbortSignal;
  /** Used only by the simulated runner: the time and the output of the command. */
  simulate?: { durationMs: number; stdout: string[]; exitCode?: number };
}

export interface RunnerHealth {
  ok: boolean;
  detail: string;
}

/**
 * A machine that executes agent runs. One run uses one workspace (a container).
 *
 * Rule: a runner shares no folders with the factory. It copies the input into the
 * workspace and copies the result out. A local host and a remote host then work the same.
 */
export interface Runner {
  readonly name: string;
  readonly type: string;
  /** "local" or "ssh://user@host". */
  readonly host: string;
  readonly slots: number;

  start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace>;
  /** mode: the permissions of the files. Default 644. The folders get 755. */
  copyIn(ws: Workspace, files: FileBundle, mode?: number): Promise<void>;
  exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }>;
  copyOut(ws: Workspace, paths: string[]): Promise<FileBundle>;
  remove(ws: Workspace): Promise<void>;
  /** Workspaces that exist on the runner but have no active run. The factory removes them at the start. */
  listOrphans(activeRunIds: Set<string>): Promise<Workspace[]>;
  health(): Promise<RunnerHealth>;
}

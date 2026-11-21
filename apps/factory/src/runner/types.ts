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

export interface RunnerHealth {
  ok: boolean;
  detail: string;
}

export interface Runner {
  readonly name: string;
  readonly type: string;
  readonly host: string;
  readonly slots: number;

  start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace>;
  copyIn(ws: Workspace, files: FileBundle, mode?: number): Promise<void>;
  exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }>;
  copyOut(ws: Workspace, paths: string[]): Promise<FileBundle>;
  remove(ws: Workspace): Promise<void>;
  listOrphans(activeRunIds: Set<string>): Promise<Workspace[]>;
  health(): Promise<RunnerHealth>;
}

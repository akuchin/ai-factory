import type { Emit } from '@ai-factory/shared';
import type { ExecOptions, FileBundle, Runner, RunnerHealth, Workspace, WorkspaceSpec } from './types';
import { abortableSleep } from '../util';
import { defaultResponder, type SimulatedResponder } from './simulated-responder';

/** It keeps the copy rule: the agent sees only the files that the factory copied in. */
export class SimulatedRunner implements Runner {
  readonly type = 'simulated';
  private readonly workspaces = new Map<string, { spec: WorkspaceSpec; files: Map<string, Uint8Array> }>();
  private counter = 0;

  constructor(
    readonly name: string,
    readonly host: string,
    readonly slots: number,
    private readonly responder: SimulatedResponder = defaultResponder,
  ) {}

  async start(spec: WorkspaceSpec, emit: Emit, _signal?: AbortSignal): Promise<Workspace> {
    const id = `${this.name}-ws-${++this.counter}`;
    this.workspaces.set(id, { spec, files: new Map() });
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Started workspace ${id} (image ${spec.image}) on ${this.host}`,
    });
    return { id, runner: this.name, runId: spec.runId };
  }

  async copyIn(ws: Workspace, files: FileBundle): Promise<void> {
    const w = this.get(ws);
    for (const [path, content] of Object.entries(files)) w.files.set(path, new Uint8Array(content));
  }

  async exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }> {
    const w = this.get(ws);
    const sim = this.responder(cmd, { files: w.files, env: opts.env ?? {} });
    const lines = sim.stdout.length > 0 ? sim.stdout : [''];
    const pause = sim.durationMs / lines.length;
    for (const line of lines) {
      await abortableSleep(pause, opts.signal);
      opts.onStdout?.(line);
    }
    return { exitCode: sim.exitCode };
  }

  async copyOut(ws: Workspace, paths: string[]): Promise<FileBundle> {
    const w = this.get(ws);
    const out: FileBundle = {};
    for (const p of paths) {
      const content = w.files.get(p);
      if (content) out[p] = new Uint8Array(content);
    }
    return out;
  }

  async remove(ws: Workspace): Promise<void> {
    this.workspaces.delete(ws.id);
  }

  async listOrphans(activeRunIds: Set<string>): Promise<Workspace[]> {
    return [...this.workspaces.entries()]
      .filter(([, w]) => !activeRunIds.has(w.spec.runId))
      .map(([id, w]) => ({ id, runner: this.name, runId: w.spec.runId }));
  }

  async health(): Promise<RunnerHealth> {
    return { ok: true, detail: `${this.workspaces.size} workspaces in memory` };
  }

  private get(ws: Workspace) {
    const w = this.workspaces.get(ws.id);
    if (!w) throw new Error(`The workspace ${ws.id} does not exist on runner ${this.name}`);
    return w;
  }
}

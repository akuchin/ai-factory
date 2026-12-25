import type { Emit } from '@ai-factory/shared';
import {
  type CopyInOptions,
  type CopyOutOptions,
  type DetachedOptions,
  type ExecOptions,
  type FollowOptions,
  type LockToolsOptions,
  type Runner,
  type RunnerHealth,
  type ToolLock,
  type Workspace,
  type WorkspaceSpec,
  type WorkspaceState,
  TOOL_PLATFORMS,
} from './types';
import type { FileBundle } from '../files/bundle';
import { createHash } from 'node:crypto';
import { AbortError, abortableSleep } from '../util';
import { defaultResponder, type SimulatedResponder } from './simulated-responder';

const STREAM = 'run/stream.jsonl';
const EXIT = 'run/exit';
const enc = new TextEncoder();
const dec = new TextDecoder();

// why: a Node.js timer changes a longer delay, Infinity, or undefined to 1 ms.
const LONGEST_TIMER_SECONDS = 2_147_483_647 / 1000;

export interface SimulatedRunnerOptions {
  setupSeconds: number;
  responder?: SimulatedResponder;
}

export class SimulatedRunner implements Runner {
  readonly type = 'simulated';
  private readonly workspaces = new Map<string, { spec: WorkspaceSpec; files: Map<string, Uint8Array> }>();
  private counter = 0;
  readonly setupSeconds: number;
  private readonly responder: SimulatedResponder;

  constructor(
    readonly name: string,
    readonly host: string,
    readonly slots: number,
    { setupSeconds, responder = defaultResponder }: SimulatedRunnerOptions = { setupSeconds: LONGEST_TIMER_SECONDS },
  ) {
    this.setupSeconds = setupSeconds;
    this.responder = responder;
  }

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

  async copyIn(ws: Workspace, files: FileBundle, opts: CopyInOptions = {}): Promise<void> {
    if (opts.signal?.aborted) throw new AbortError();
    const w = this.get(ws);
    for (const [path, content] of Object.entries(files)) w.files.set(path, new Uint8Array(content));
  }

  async exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }> {
    const { lines, pause, exitCode } = this.simulate(this.get(ws).files, cmd, opts.env);
    for (const line of lines) {
      await abortableSleep(pause, opts.signal);
      opts.onStdout?.(line);
    }
    return { exitCode };
  }

  async execDetached(ws: Workspace, cmd: string[], opts: DetachedOptions): Promise<void> {
    const w = this.get(ws);
    const { lines, pause, exitCode } = this.simulate(w.files, cmd, opts.env);
    w.files.set(STREAM, new Uint8Array());
    void (async () => {
      for (const line of lines) {
        await new Promise((r) => setTimeout(r, pause));
        if (!this.workspaces.has(ws.id)) return;
        w.files.set(STREAM, enc.encode(`${dec.decode(w.files.get(STREAM))}${line}\n`));
      }
      w.files.set(EXIT, enc.encode(String(exitCode)));
    })();
  }

  async follow(ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }> {
    const w = this.get(ws);
    let next = opts.fromLine;
    for (;;) {
      const exit = w.files.get(EXIT);
      const lines = dec.decode(w.files.get(STREAM) ?? new Uint8Array()).split('\n');
      lines.pop();
      while (next <= lines.length) {
        opts.onStdout(lines[next - 1] ?? '', next);
        next++;
      }
      if (exit) return { exitCode: Number(dec.decode(exit)) };
      await abortableSleep(10, opts.signal);
    }
  }

  async inspect(runId: string): Promise<WorkspaceState> {
    const found = [...this.workspaces.entries()].find(([, w]) => w.spec.runId === runId);
    if (!found) return { workspace: null, started: false, exited: false };
    const [id, w] = found;
    return {
      workspace: { id, runner: this.name, runId },
      started: w.files.has(STREAM),
      exited: w.files.has(EXIT),
    };
  }

  async copyOut(ws: Workspace, paths: string[], opts: CopyOutOptions = {}): Promise<FileBundle> {
    if (opts.signal?.aborted) throw new AbortError();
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

  async lockTools(_image: string, tools: Record<string, string>, opts: LockToolsOptions): Promise<ToolLock[]> {
    if (opts.signal?.aborted) throw new AbortError();
    return Object.entries(tools).map(([tool, request]) => ({
      tool,
      request,
      version: request,
      backend: tool,
      platforms: Object.fromEntries(
        TOOL_PLATFORMS.map((platform) => [
          platform,
          {
            url: `https://simulated.invalid/${tool}/${request}/${platform}`,
            checksum: `sha256:${createHash('sha256').update(`${tool}@${request}@${platform}`).digest('hex')}`,
          },
        ]),
      ),
      options: null,
    }));
  }

  async health(): Promise<RunnerHealth> {
    return { ok: true, detail: `${this.workspaces.size} workspaces in memory` };
  }

  private simulate(files: Map<string, Uint8Array>, cmd: string[], env: Record<string, string> = {}) {
    const sim = this.responder(cmd, { files, env });
    const lines = sim.stdout.length > 0 ? sim.stdout : [''];
    return { lines, pause: sim.durationMs / lines.length, exitCode: sim.exitCode };
  }

  private get(ws: Workspace) {
    const w = this.workspaces.get(ws.id);
    if (!w) throw new Error(`The workspace ${ws.id} does not exist on runner ${this.name}`);
    return w;
  }
}

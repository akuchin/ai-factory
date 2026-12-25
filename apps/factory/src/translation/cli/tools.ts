import type { Config } from '../../config';
import { DockerRunner, type InstalledTools } from '../../runner/docker';
import { TOOLS_DIR } from '../../runner/types';
import { lockedToolsSpec, type ToolLockStore } from '../../runner/locked-tools';

export interface CliTools {
  install(runId: string, image: string, tools: Record<string, string>): Promise<InstalledTools>;
  remove(runId: string): Promise<void>;
}

type Source = { current(): Pick<Config, 'toolcache' | 'publicUrl' | 'translation'> };

export function toolArgs(tools: InstalledTools): string[] {
  const env = Object.entries(tools.env).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  return ['--volume', `${tools.volume}:${TOOLS_DIR}`, ...env];
}

export function localCliTools(holder: Source, store: ToolLockStore, env: NodeJS.ProcessEnv = process.env): CliTools {
  const runner = () => {
    const { maxSeconds } = holder.current().translation;
    return new DockerRunner('translation', 'local', 1, {
      env,
      pull: 'missing',
      commandSeconds: maxSeconds,
      setupSeconds: maxSeconds,
    });
  };
  return {
    async install(runId, image, tools) {
      const { toolcache, publicUrl, translation } = holder.current();
      const signal = AbortSignal.timeout(translation.maxSeconds * 1000);
      const docker = runner();
      try {
        const spec = await lockedToolsSpec(
          store,
          docker,
          { taskId: 0, runId, image, env: {}, tools: { ...toolcache, tools, lock: '', lockPage: '' } },
          'factory (translation)',
          `${publicUrl}/settings/tools`,
          signal,
        );
        if (!spec.tools) throw new Error('The translator has no tools to install.');
        return await docker.installRunTools(runId, image, spec.tools, signal);
      } catch (err) {
        if (!signal.aborted) throw err;
        throw new Error(`The installation of the translator tools took more than ${translation.maxSeconds} seconds.`);
      }
    },
    remove: (runId) => runner().remove({ id: runId, runner: 'translation', runId }),
  };
}

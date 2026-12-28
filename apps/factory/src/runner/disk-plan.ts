import type { Config } from '../config';
import { agentsOf } from '../config/select';
import { environmentImage } from './docker-image-build';
import type { DiskPlan } from './types';

export function diskPlan(
  config: Pick<Config, 'environments' | 'toolcache' | 'runnerDisk' | 'claude' | 'copilot' | 'opencode'>,
): DiskPlan {
  const environments = Object.entries(config.environments);
  const images = [
    config.toolcache.image,
    ...agentsOf(config).map((a) => a.settings.image),
    ...environments.map(([name, e]) => (e.dockerfile === undefined ? e.image : environmentImage(name, e.dockerfile))),
  ];
  return {
    probeImage: config.toolcache.image,
    images: [...new Set(images.filter((i) => i !== undefined))],
    toolVolume: config.toolcache.volume,
    cacheVolumes: [...new Set(environments.flatMap(([, e]) => e.volumes.map((v) => v.name)))],
    buildCacheDays: config.runnerDisk.buildCacheDays,
  };
}

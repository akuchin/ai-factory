import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { DEFAULTS_PATH } from '../../src/config';

export const DEFAULT_CONFIG = parse(readFileSync(DEFAULTS_PATH, 'utf8')) as {
  runners: { name: string; type: string }[];
  temporal: { namespace: string; taskQueue: string; uiUrl: string };
  toolcache: { image: string; volume: string };
  defaults: {
    smtp: { port: number; secure: boolean };
    runner: { pull: string; commandSeconds: number; setupMinutes: number } & Record<string, unknown>;
    power: { idleMinutes: number; pollSeconds: number; startMinutes: number; stopMinutes: number };
    repository: { jira: { statuses: { trigger: string; review: string; merged: string } } };
  };
};

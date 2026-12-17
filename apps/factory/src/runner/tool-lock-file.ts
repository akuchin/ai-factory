import { parse, stringify } from 'smol-toml';
import { TOOL_PLATFORMS, type ToolLock, type ToolPlatforms } from './types';

const PLATFORM_PREFIX = 'platforms.';
const LOCKFILE_VERSION = 5;

type Table = Record<string, unknown>;

const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseLockFile(text: string, tools: Record<string, string>): ToolLock[] {
  const doc = parse(text) as Table;
  const entries = isTable(doc.tools) ? doc.tools : {};
  return Object.entries(tools).map(([tool, request]) => {
    const raw = entries[tool];
    const list = [raw].flat().filter(isTable);
    const entry = list.find((e) => Array.isArray(e.specifiers) && e.specifiers.includes(request)) ?? list[0];
    if (!entry || typeof entry.version !== 'string') throw new Error(`mise lock gave no lock for the tool ${tool}.`);
    const platforms: ToolPlatforms = {};
    for (const platform of TOOL_PLATFORMS) {
      const value = entry[`${PLATFORM_PREFIX}${platform}`];
      if (isTable(value)) platforms[platform] = value;
    }
    return {
      tool,
      request,
      version: entry.version,
      backend: typeof entry.backend === 'string' ? entry.backend : tool,
      platforms,
      options: isTable(entry.options) ? entry.options : null,
    };
  });
}

export function lockFileText(locks: ToolLock[]): string {
  const tools: Record<string, Table[]> = {};
  for (const l of locks) {
    const entry: Table = { version: l.version, backend: l.backend, specifiers: [l.request] };
    if (l.options) entry.options = l.options;
    for (const [platform, value] of Object.entries(l.platforms)) entry[`${PLATFORM_PREFIX}${platform}`] = value;
    tools[l.tool] = [entry];
  }
  return stringify({ lockfile_version: LOCKFILE_VERSION, tools });
}

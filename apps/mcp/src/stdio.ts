import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { FactoryClient } from './client';
import { createServer } from './server';
import type { Settings } from './settings';

export async function startStdio(settings: Settings): Promise<void> {
  const client = new FactoryClient(settings.factoryUrl, settings.token ? `Bearer ${settings.token}` : null);
  await createServer(client).connect(new StdioServerTransport());
  console.error(`ai-factory-mcp: stdio, factory ${settings.factoryUrl}`);
}

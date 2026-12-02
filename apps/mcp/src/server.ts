import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { version } from '../package.json';
import type { FactoryClient } from './client';
import { registerStatus } from './tools/status';
import { registerTask } from './tools/task';
import { registerTasks } from './tools/tasks';

export function createServer(client: FactoryClient): McpServer {
  const server = new McpServer({ name: 'ai-factory', version });
  registerTasks(server, client);
  registerTask(server, client);
  registerStatus(server, client);
  return server;
}

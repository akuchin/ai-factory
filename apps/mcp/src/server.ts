import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FactoryClient } from './client';
import { registerStatus } from './tools/status';
import { registerTask } from './tools/task';
import { registerTasks } from './tools/tasks';

export function createServer(client: FactoryClient): McpServer {
  const server = new McpServer({ name: 'ai-factory', version: '0.1.0' });
  registerTasks(server, client);
  registerTask(server, client);
  registerStatus(server, client);
  return server;
}

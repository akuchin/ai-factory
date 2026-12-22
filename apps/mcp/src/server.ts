import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { version } from '../package.json';
import type { FactoryClient } from './client';
import { registerRepoChecks } from './tools/repo-checks';
import { registerRunLog } from './tools/run-log';
import { registerStatus } from './tools/status';
import { registerTaskFailure } from './tools/task-failure';
import { registerTask } from './tools/task';
import { registerTasks } from './tools/tasks';

export function createServer(client: FactoryClient): McpServer {
  const server = new McpServer({ name: 'ai-factory', version });
  registerTasks(server, client);
  registerTask(server, client);
  registerStatus(server, client);
  registerRepoChecks(server, client);
  registerRunLog(server, client);
  registerTaskFailure(server, client);
  return server;
}

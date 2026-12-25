import type { Diagram } from '../.vitepress/theme/diagram-layout';

export const triggers: Diagram = {
  grid: { nodeHeight: 78 },
  nodes: {
    github: { row: 0, col: 0, kind: 'github', title: 'GitHub issue', lines: ['label factory'], tag: 'HITL' },
    jira: { row: 0, col: 1, kind: 'github', title: 'Jira issue', lines: ['to or out of', 'AI-FACTORY'], tag: 'HITL' },
    pr: { row: 0, col: 2, kind: 'github', title: 'Pull request', lines: ['review, CI,', 'merge, close'], tag: 'HITL' },
    dashboard: {
      row: 0,
      col: 3,
      kind: 'person',
      title: 'Dashboard',
      lines: ['approve, retry,', 'fix checks'],
      tag: 'HITL',
    },
    poller: { row: 1, col: 1, kind: 'factory', title: 'Poller', lines: ['every 30 s'] },
    api: { row: 1, col: 3, kind: 'factory', title: 'HTTP API' },
    workflow: { row: 2, col: 2, kind: 'factory', title: 'Task workflow', lines: ['Temporal'] },
    runs: { row: 2, col: 3, kind: 'agent', title: 'Agent runs', lines: ['on a runner'] },
  },
  edges: [
    { from: 'github.bottom', to: 'poller.left', style: 'main', label: 'new issue' },
    { from: 'jira.bottom', to: 'poller.top', style: 'main', label: 'start or cancel' },
    { from: 'pr.bottom-20', to: 'poller.right', style: 'main', label: 'PR event' },
    { from: 'dashboard.bottom', to: 'api.top', style: 'person' },
    { from: 'poller.bottom', to: 'workflow.left', style: 'main', label: 'start or signal' },
    { from: 'api.left', to: 'workflow.top+20', style: 'main', label: 'signal' },
    { from: 'workflow.right', to: 'runs.left', style: 'main' },
  ],
  legend: { github: 'Tracker and GitHub' },
};

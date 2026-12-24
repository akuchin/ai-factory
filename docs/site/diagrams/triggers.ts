import type { Diagram } from '../.vitepress/theme/diagram-layout';

export const triggers: Diagram = {
  grid: { nodeWidth: 124, nodeHeight: 70, colStep: 176, rowHeight: 134, nodeTop: 50 },
  lanes: { sources: 'Sources', factory: 'Factory' },
  nodes: {
    github: { row: 'sources', col: 0, kind: 'github', title: 'GitHub issue', lines: ['label factory'], tag: 'HITL' },
    jira: {
      row: 'sources',
      col: 1,
      kind: 'github',
      title: 'Jira issue',
      lines: ['to or out of', 'AI-FACTORY'],
      tag: 'HITL',
    },
    pr: {
      row: 'sources',
      col: 2,
      kind: 'github',
      title: 'Pull request',
      lines: ['review, CI,', 'merge, close'],
      tag: 'HITL',
    },
    dashboard: {
      row: 'sources',
      col: 3,
      kind: 'person',
      title: 'Dashboard',
      lines: ['approve, retry,', 'fix checks'],
      tag: 'HITL',
    },
    poller: { row: 'factory', col: 1, kind: 'factory', title: 'Poller', lines: ['every 30 s'] },
    api: { row: 'factory', col: 3, kind: 'factory', title: 'HTTP API' },
    workflow: { row: 'factory', col: 4, kind: 'factory', title: 'Task workflow', lines: ['Temporal'] },
    runs: { row: 'factory', col: 5, kind: 'agent', title: 'Agent runs', lines: ['on a runner'] },
  },
  edges: [
    { from: 'github.bottom+30', to: 'poller.left', style: 'main', label: 'new issue' },
    { from: 'jira.bottom', to: 'poller.top', style: 'main', label: 'start or cancel' },
    { from: 'pr.bottom', to: 'poller.right', style: 'main', label: 'PR event' },
    { from: 'dashboard.bottom', to: 'api.top', style: 'person' },
    { from: 'poller.bottom', to: 'workflow.bottom', style: 'main', label: 'start or signal', channel: 30 },
    { from: 'api.right', to: 'workflow.left', style: 'main', label: 'signal' },
    { from: 'workflow.right', to: 'runs.left', style: 'main' },
  ],
  legend: { github: 'Tracker and GitHub' },
};

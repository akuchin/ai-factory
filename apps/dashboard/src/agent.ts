const AGENT_ICONS: Record<string, string> = {
  'claude-code': 'i-simple-icons-claude',
  'copilot-cli': 'i-simple-icons-githubcopilot',
  opencode: 'i-lucide-square-terminal',
  simulated: 'i-lucide-bot-message-square',
};

export function agentIcon(agent: string): string | undefined {
  return Object.hasOwn(AGENT_ICONS, agent) ? AGENT_ICONS[agent] : undefined;
}

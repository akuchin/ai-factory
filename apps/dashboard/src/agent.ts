const AGENT_ICONS: Record<string, string> = {
  'claude-code': 'i-simple-icons-claude',
  'copilot-cli': 'i-simple-icons-githubcopilot',
  simulated: 'i-lucide-flask-conical',
};

export function agentIcon(agent: string): string | undefined {
  return Object.hasOwn(AGENT_ICONS, agent) ? AGENT_ICONS[agent] : undefined;
}

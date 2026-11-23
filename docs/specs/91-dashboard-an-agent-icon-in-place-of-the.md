## Summary

**Problem**
- The dashboard shows the agent of a run as a long text (`claude-code`, `copilot-cli`, `simulated`). The run lines are long, and the agent is hard to see quickly.

**Idea**
- We show a small brand icon for each known agent: Claude, GitHub Copilot, and a flask for the simulated agent. One shared component does this in all places. The icon shows the agent name when the mouse pointer is on it.
- An agent that the dashboard does not know stays as text, so no agent becomes invisible.
- The icons go into the dashboard bundle at build time, the same as the current icons. The dashboard does not load them from the Internet.

**What the agent will do**
1. Add the brand icon set (Simple Icons) to the dashboard in `apps/dashboard/package.json`, so that the Claude and Copilot logos are available.
2. Add a small map from the agent name to the icon in a new file `apps/dashboard/src/agent.ts`, and a test for it.
3. Add the component `AgentIcon.vue` in `apps/dashboard/src/components/`: an icon with a tooltip, or the text for an unknown agent.
4. Use the component in the run card and the run history (`RunList.vue`), in the log drawer (`LogDrawer.vue`), and in the pipeline steps of the task page (`TaskView.vue`).
5. Let the build-time icon collection read `.ts` files in `apps/dashboard/vite.config.ts`, because it reads only `.vue` and some other files now, and the icon names are in `agent.ts`.

**Result**
- Before: "runner-1 · 3m · claude-code · opus". After: "runner-1 · 3m · [Claude logo] · opus", and the pointer on the logo shows "claude-code".

**No change**
- The model text after the agent. The log line "Run started: ... agent ..." in the log view. The control plane and the agent names in `factory.yaml`.

**Risks and assumptions**
- Simple Icons has the icons `claude` and `githubcopilot`. The agent can check it in the installed package.
- In the run history, the whole line already has a tooltip with the run summary. The agent tooltip is inside it, so both tooltips can show for a moment.
- The brand logos are trademarks. We use them only to name the agent, which is normal use.

## Goal

The dashboard shows a known agent as an icon with a tooltip, and an unknown agent as text.

## Current behavior

- `apps/dashboard/src/components/RunList.vue:51` (active run card) and `:90` (run history) show `{{ r.agent }}` as text between the runner/cost part and the model.
- `apps/dashboard/src/components/LogDrawer.vue:49` shows `{{ shown.agent }}` as text in the drawer description.
- `apps/dashboard/src/views/TaskView.vue:220` shows `{{ s.agent }}` as text for each pipeline step (spec, code, checks).
- The agent IDs are `AGENT_IDS` in `apps/factory/src/config.ts`: `claude-code`, `copilot-cli`, `simulated`.
- The dashboard has only `@iconify-json/lucide`. The icons go into the bundle by `icon.clientBundle.scan` in `apps/dashboard/vite.config.ts` (docs/DECISIONS.md, dashboard section).
- The scan of Nuxt UI (`IconUsageScanner`) reads only `**/*.{vue,jsx,tsx,md,mdc,mdx,yml,yaml}` by default. It does not read `.ts` files.

## Required behavior

- A known agent shows only its icon, with a `UTooltip` that has the agent ID and an `aria-label` with the agent ID.
- An unknown agent shows the agent ID as text, with no icon and no tooltip.
- The separators (` · `) and the model text do not change.

## Requirements

- R1. `apps/dashboard/package.json` has the dependency `@iconify-json/simple-icons` with an exact version, the same style as `@iconify-json/lucide`. `pnpm-lock.yaml` is updated.
- R2. `apps/dashboard/src/agent.ts` exports `agentIcon(agent: string): string | undefined`. It returns `i-simple-icons-claude` for `claude-code`, `i-simple-icons-githubcopilot` for `copilot-cli`, `i-lucide-flask-conical` for `simulated`, and `undefined` for each other value.
- R3. `apps/dashboard/src/components/AgentIcon.vue` has the prop `agent: string`. When `agentIcon(agent)` gives an icon, it renders a `UTooltip` with `text` equal to the agent ID around a `UIcon` with this icon, `role="img"`, and `aria-label` equal to the agent ID. The icon size fits the `text-xs` line (`size-3.5`, `align-middle` or in an inline flex box). When there is no icon, it renders only the agent ID as text.
- R4. `RunList.vue` uses `AgentIcon` in place of `r.agent` in the active run card and in the run history.
- R5. `LogDrawer.vue` uses `AgentIcon` in place of `shown.agent` in the description.
- R6. `TaskView.vue` uses `AgentIcon` in place of `s.agent` in the pipeline steps.
- R7. `LogView.vue` does not change. The log line "Run started: ... agent ..." stays text.
- R8. `vite.config.ts` sets `icon.clientBundle.scan` so that the scan also reads `.ts` files (for example `globInclude: ['**/*.{vue,ts}']`). A production build (`pnpm --filter @ai-factory/dashboard build`) contains the three agent icons, and the dashboard does not request `api.iconify.design` for them.
- R9. `apps/dashboard/test/agent.test.ts` checks the three known agent IDs and their icons, and checks that `codex` and an empty string give `undefined`.
- R10. The typecheck, Biome, and all tests pass. The new files have no comments that `apps/factory/test/no-comments.test.ts` rejects.

## Design

```mermaid
flowchart LR
  A[run.agent] --> B[AgentIcon.vue]
  B --> C{agentIcon in agent.ts}
  C -- icon name --> D[UTooltip + UIcon, aria-label = agent ID]
  C -- undefined --> E[agent ID as text]
```

- The map is a `Record<string, string>` constant in `agent.ts`. A pure function is easy to test with Vitest. The dashboard tests do not mount Vue components now.
- The icon names are full literal strings in `agent.ts`, so the scan finds them. Do not build a name from parts.
- `AgentIcon` imports `agentIcon` explicitly (`components: { dirs: [] }`). Each user imports `AgentIcon` explicitly.
- Do not import `AGENT_IDS` from `apps/factory`: the dashboard must not depend on the factory code. The run model keeps `agent` as a string, so a new agent shows as text until somebody adds it to the map.
- Add to `docs/DECISIONS.md`, dashboard section: the brand icons of the agents come from `@iconify-json/simple-icons`; a known agent is an icon with a tooltip, an unknown agent is text; the icon scan reads `.ts` files too. Update the line about `@iconify-json/lucide` (it is no longer the only icon set). Update the "Dashboard icons" part of `docs/ALTERNATIVES.md` only if a different approach was examined.
- Update the comment in `vite.config.ts` about the icons if it becomes false.

## Tests

- `apps/dashboard/test/agent.test.ts`: R2 and R9.
- Manual check: run the dashboard with the simulated runner (`README.md`). The run card, the run history, the log drawer, and the task page show the flask icon. The pointer on it shows `simulated`.
- Build check: `vite build`, then check that the bundle has the icons `claude` and `githubcopilot` (search the output for `githubcopilot`).

## Out of scope

- Icons for the runner, the model, or the step.
- A change of the agent IDs or of `AGENT_IDS`.
- The log view text.
- Component tests with a mounted Vue component.

<script setup lang="ts">
import { withBase } from 'vitepress';
import SiteFooter from './SiteFooter.vue';

type Kind = 'person' | 'agent' | 'factory' | 'tracker';

const points = [
  {
    title: 'For the whole team',
    text: 'Everyone works in one dashboard, not on one laptop. Roles set who can approve.',
  },
  { title: 'Virtual monorepos', text: 'One task changes several repositories. Each gets its own pull request.' },
  { title: 'Any SSH runner', text: 'A host needs only Docker and an SSH account.' },
  { title: 'Your choice of agent', text: 'Claude Code, Copilot CLI, or OpenCode, for each repository or step.' },
  { title: 'Flexible and safe', text: 'Each repository sets its own pipeline. The server sets the limits.' },
];

const cards: { x: number; y: number; kind: Kind; title: string; lines: string[] }[] = [
  { x: 0, y: 76, kind: 'tracker', title: 'Issue', lines: ['Export the task list as', 'CSV'] },
  { x: 257, y: 76, kind: 'agent', title: 'Spec agent', lines: ['Writes the spec, asks', 'which tasks to export'] },
  { x: 514, y: 76, kind: 'agent', title: 'Code agent', lines: ['Writes the code, runs', 'the check script'] },
  { x: 771, y: 76, kind: 'agent', title: 'Review and QA', lines: ['A comma in a title', 'breaks the CSV'] },
  { x: 1028, y: 76, kind: 'factory', title: 'Pull request', lines: ['The factory opens it', 'and waits for CI'] },
  { x: 257, y: 244, kind: 'person', title: 'Approve the spec', lines: ['“Only the tasks that', 'match the filter”'] },
  { x: 1028, y: 244, kind: 'person', title: 'Review the PR', lines: ['Merge it, or request', 'changes'] },
];

const arrows = [
  'M188 124H250',
  'M351 172V237',
  'M445 292H577V179',
  'M702 124H764',
  'M865 76V48H608V69',
  'M959 124H1021',
  'M1122 172V237',
  'M1028 292H639V179',
];

const labels = [
  { x: 737, y: 40, text: 'fix the findings' },
  { x: 511, y: 316, text: 'approved' },
  { x: 833, y: 316, text: 'request changes' },
];

const story: { who: string; kind: Kind; answer?: string; text: string }[] = [
  { who: 'Issue', kind: 'tracker', text: 'Export the task list as CSV.' },
  {
    who: 'Factory',
    kind: 'factory',
    text: 'Takes the issue and runs each step below. It starts the agents in containers, runs the checks, and asks you to decide.',
  },
  { who: 'Spec agent', kind: 'agent', text: 'Writes the spec and asks one question: which tasks go into the file?' },
  { who: 'You', kind: 'person', answer: 'Only the tasks that match the filter.', text: 'Spec approved.' },
  { who: 'Code agent', kind: 'agent', text: 'Commits the change. The check script passes.' },
  {
    who: 'Review and QA',
    kind: 'agent',
    text: 'One blocking finding: a comma in a title breaks the row. The code agent fixes it.',
  },
  { who: 'Factory', kind: 'factory', text: 'Merges the base branch, pushes, and waits for the CI checks.' },
  {
    who: 'You',
    kind: 'person',
    answer: 'Review the pull request.',
    text: 'Merge it, or request changes and the agents do another round.',
  },
];

// biome-ignore lint/correctness/noUnusedVariables: why: Biome does not see a use inside <pre> of the template.
const commands = `gh label create factory-dev -R <you>/<test-repo>
export MY_REPO_GITHUB_TOKEN=github_pat_...
mkdir -p config
cp compose.override.example.yaml compose.override.yaml
# write config/factory.yaml, see the quick start
docker compose up -d --build --wait
pnpm install
pnpm sim:seed --repo <you>/<test-repo> simple`;

const sections = [
  {
    title: 'Guide',
    pages: [
      { title: 'Get started', text: 'Install the factory and run a first task.', link: '/guide/' },
      { title: 'Use the dashboard', text: 'Review a spec, follow a task, work with epics.', link: '/guide/usage' },
    ],
  },
  {
    title: 'Architecture',
    pages: [
      {
        title: 'From issue to merge',
        text: 'Each step of a task, and where it waits for you.',
        link: '/architecture/task-lifecycle',
      },
      { title: 'Triggers', text: 'What starts a task or a new round.', link: '/architecture/triggers' },
      {
        title: 'Where the work runs',
        text: 'Local Docker, SSH, or a VM on Azure or AWS.',
        link: '/architecture/runtime',
      },
      { title: 'PR round', text: 'What happens after “Request changes”.', link: '/architecture/pr-round' },
    ],
  },
  {
    title: 'Reference',
    pages: [
      { title: 'Factory configuration', text: 'Every key of factory.yaml.', link: '/reference/config' },
      {
        title: 'Pipeline configuration',
        text: 'Steps, checks, and limits for a repository.',
        link: '/reference/pipeline',
      },
      { title: 'MCP server', text: 'Read the factory from your own agent.', link: '/reference/mcp' },
      { title: 'Simulated agent', text: 'Test the factory with no tokens.', link: '/reference/simulation' },
      { title: 'Prompts', text: 'What each agent is told to do.', link: '/reference/prompts' },
      { title: 'Other topics', text: 'Commands, HTTPS, Kubernetes, development.', link: '/reference/others' },
      { title: 'Decisions', text: 'Why the factory works this way.', link: '/reference/decisions' },
    ],
  },
];
</script>

<template>
  <div class="home">
    <section class="wrap hero">
      <div class="hero-head">
        <h1>AI Factory turns an idea into a pull request</h1>
        <div class="hero-side">
          <p>
            Coding agents write the spec, the code, and the review in Docker containers. Shape the spec together,
            improve the design, and let the agents do the boring part.
          </p>
          <div class="actions">
            <a class="button" :href="withBase('/guide/')">Get started</a>
            <a class="link" :href="withBase('/architecture/')">See the architecture</a>
          </div>
        </div>
      </div>
      <ul class="points">
        <li v-for="point in points" :key="point.title">
          <h2>{{ point.title }}</h2>
          <p>{{ point.text }}</p>
        </li>
      </ul>
    </section>

    <section class="run">
      <div class="wrap">
        <h2>How a task runs</h2>
        <svg
          class="flow"
          viewBox="-21 0 1258 365"
          role="img"
          aria-label="The factory takes an issue and runs all the steps. The spec agent writes the spec, and your team approves it. The code agent writes the code, and review and QA send findings back to it. The factory opens the pull request. Your team merges it or requests changes, which go back to the code agent."
        >
          <defs>
            <marker
              id="flow-head"
              orient="auto"
              markerWidth="10"
              markerHeight="10"
              refX="0"
              refY="4"
              markerUnits="userSpaceOnUse"
            >
              <path d="M0 0L7 4L0 8Z" />
            </marker>
          </defs>
          <rect class="flow-factory" x="229" y="1" width="1007" height="191" rx="6" />
          <text class="flow-factory-title" x="257" y="33">AI Factory</text>
          <text x="257" y="55">Starts the agents, runs the checks, asks your team</text>
          <rect class="flow-band" x="-20" y="220" width="1256" height="144" rx="6" />
          <text class="flow-band-title" x="0" y="289">Your team decides</text>
          <text class="flow-band-note" x="0" y="312">The rest runs on its own</text>
          <path v-for="arrow in arrows" :key="arrow" class="flow-arrow" :d="arrow" marker-end="url(#flow-head)" />
          <g v-for="card in cards" :key="card.title" class="flow-card" :class="`is-${card.kind}`">
            <rect :x="card.x + 0.5" :y="card.y + 0.5" width="187" height="95" rx="6" />
            <text class="flow-card-title" :x="card.x + 14" :y="card.y + 35">{{ card.title }}</text>
            <text v-for="(line, i) in card.lines" :key="line" :x="card.x + 14" :y="card.y + 56 + i * 19">
              {{ line }}
            </text>
          </g>
          <text v-for="label in labels" :key="label.text" class="flow-label" :x="label.x" :y="label.y">
            {{ label.text }}
          </text>
        </svg>
        <ol class="story">
          <li v-for="(step, i) in story" :key="i" :class="`is-${step.kind}`">
            <span class="story-who">{{ step.who }}</span>
            <p><strong v-if="step.answer">{{ step.answer }}</strong> {{ step.text }}</p>
          </li>
        </ol>
      </div>
    </section>

    <section class="wrap start">
      <div>
        <h2>Try it with the simulated agent</h2>
        <p>
          You need no Claude token and no agent image. The factory reads one GitHub repository and writes nothing to it.
        </p>
        <p>
          Then open <a href="http://localhost:8080">localhost:8080</a>, or read the
          <a :href="withBase('/guide/#quick-start-with-the-simulated-agent')">full quick start</a>.
        </p>
      </div>
      <pre>{{ commands }}</pre>
    </section>

    <section class="contents">
      <div class="wrap">
        <h2>Documentation</h2>
        <div class="contents-columns">
          <section v-for="section in sections" :key="section.title">
            <h3>{{ section.title }}</h3>
            <ul>
              <li v-for="page in section.pages" :key="page.link">
                <a :href="withBase(page.link)">{{ page.title }}</a>
                <span>{{ page.text }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </section>

    <div class="contents">
      <div class="wrap">
        <SiteFooter />
      </div>
    </div>
  </div>
</template>

<style scoped>
.home {
  font-size: 17px;
  line-height: 1.55;
  color: var(--vp-c-text-1);
}

.wrap {
  max-width: 1280px;
  margin: 0 auto;
  padding: 0 32px;
}

h1,
h2,
h3 {
  font-weight: 700;
  letter-spacing: -0.01em;
}

h2 {
  font-size: 28px;
  line-height: 1.2;
}

.hero {
  padding-top: 56px;
  padding-bottom: 48px;
}

.hero-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 24px 64px;
}

.hero-head h1 {
  flex: 1 1 640px;
  min-width: 0;
  font-size: clamp(34px, 4vw, 51px);
  line-height: 1.08;
  letter-spacing: -0.025em;
  text-wrap: balance;
}

.hero-side {
  flex: 1 1 380px;
  min-width: 0;
  font-size: 18px;
  line-height: 1.5;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 24px;
  margin-top: 20px;
}

.button {
  padding: 12px 20px;
  border-radius: 3px;
  background: var(--af-solid);
  color: #fff;
  font-weight: 600;
}

.button:hover {
  background: #22379e;
}

.link {
  padding: 10px 0;
  font-weight: 600;
}

.points {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 28px;
  margin-top: 40px;
}

.points li {
  padding-top: 14px;
  border-top: 2px solid var(--vp-c-brand-1);
}

.points h2 {
  font-size: 19px;
  line-height: 1.3;
}

.points p {
  margin-top: 6px;
  font-size: 16px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.run {
  border-block: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
}

.run .wrap {
  position: relative;
  padding-top: 40px;
  padding-bottom: 48px;
}

.run h2 {
  position: absolute;
  top: 34px;
  font-size: 26px;
}

.flow {
  display: block;
  width: calc(100% + 40px);
  max-width: none;
  height: auto;
  margin: 0 -20px;
}

.flow text {
  fill: var(--vp-c-text-1);
  font-size: 14px;
}

.flow-factory {
  fill: var(--vp-c-bg);
  stroke: var(--af-factory);
  stroke-width: 2;
}

.flow .flow-factory-title {
  fill: var(--af-factory-text);
  font-size: 20px;
  font-weight: 700;
}

.flow-band {
  fill: var(--af-person-band);
}

.flow .flow-band-title {
  fill: var(--af-person-text);
  font-size: 20px;
  font-weight: 700;
}

.flow .flow-band-note {
  fill: var(--af-person-text);
  font-size: 15px;
}

.flow-arrow {
  fill: none;
  stroke: var(--vp-c-text-3);
  stroke-width: 2;
}

.flow marker path {
  fill: var(--vp-c-text-3);
}

.flow .flow-label {
  fill: var(--vp-c-text-2);
  text-anchor: middle;
}

.flow .flow-card-title {
  fill: var(--role-text);
  font-size: 17px;
  font-weight: 700;
}

.flow-card rect {
  fill: var(--role-fill);
  stroke: var(--role);
}

.is-tracker {
  --role: var(--af-tracker);
  --role-text: var(--vp-c-text-2);
  --role-fill: var(--vp-c-bg);
}

.is-agent {
  --role: var(--af-agent);
  --role-text: var(--af-agent-text);
  --role-fill: color-mix(in srgb, var(--af-agent) 13%, var(--vp-c-bg));
}

.is-factory {
  --role: var(--af-factory);
  --role-text: var(--af-factory-text);
  --role-fill: color-mix(in srgb, var(--af-factory) 13%, var(--vp-c-bg));
}

.flow-card.is-person {
  --role: var(--af-solid);
  --role-fill: var(--af-solid);
}

.flow .is-person text {
  fill: #fff;
}

.story {
  display: none;
  overflow: hidden;
  border: 1px solid var(--vp-c-border);
  border-radius: 6px;
  background: var(--vp-c-bg);
  font-size: 16px;
  line-height: 1.5;
}

.story li {
  padding: 15px 18px;
}

.story li + li {
  border-top: 1px solid var(--vp-c-divider);
}

.story .is-person {
  --role-text: var(--af-person-text);
  background: var(--af-person-soft);
}

.story-who {
  font-weight: 600;
  color: var(--role-text);
}

.start {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
  gap: 32px 72px;
  padding-top: 64px;
  padding-bottom: 64px;
}

.start p {
  max-width: 34em;
  margin-top: 16px;
}

.start pre {
  margin: 0;
  padding: 20px 22px;
  overflow-x: auto;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg-alt);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  line-height: 1.75;
}

.contents {
  border-top: 1px solid var(--vp-c-divider);
}

.contents h2 {
  padding-top: 64px;
}

.contents-columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
  gap: 32px 56px;
  padding: 32px 0 64px;
}

.contents h3 {
  margin-bottom: 14px;
  font-size: 20px;
  line-height: 1.3;
}

.contents li {
  margin-bottom: 14px;
}

.contents li a {
  font-weight: 600;
}

.contents li span {
  display: block;
  font-size: 16px;
  color: var(--vp-c-text-3);
}

.home a:not(.button) {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.home a:not(.button):hover {
  color: var(--vp-c-brand-2);
}

@media (max-width: 959px) {
  .run h2 {
    position: static;
    margin-bottom: 20px;
  }

  .flow {
    display: none;
  }

  .story {
    display: block;
  }

  .start {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .wrap {
    padding-inline: 24px;
  }
}
</style>

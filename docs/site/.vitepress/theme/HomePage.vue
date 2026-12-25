<script setup lang="ts">
import { withBase } from 'vitepress';

type Kind = 'person' | 'agent' | 'factory' | 'tracker';

const legend: { kind: Kind; text: string }[] = [
  { kind: 'person', text: 'A person decides' },
  { kind: 'agent', text: 'Agent in a container' },
  { kind: 'factory', text: 'Factory, no agent' },
  { kind: 'tracker', text: 'Tracker and GitHub' },
];

const stations: { n: string; title: string; note: string; kind: Kind }[] = [
  { n: '01', title: 'Issue', note: 'A GitHub label or a Jira status starts the task.', kind: 'tracker' },
  { n: '02', title: 'Spec', note: 'The agent writes a spec with open questions.', kind: 'agent' },
  { n: '03', title: 'Approve spec', note: 'Approve, answer, or comment.', kind: 'person' },
  { n: '04', title: 'Code', note: 'The code step and the check script.', kind: 'agent' },
  { n: '05', title: 'Review + QA', note: 'Two agents, at the same time.', kind: 'agent' },
  { n: '06', title: 'Pull request', note: 'Merge of the base, then the push.', kind: 'factory' },
  { n: '07', title: 'Review PR', note: 'Merge, or "Request changes".', kind: 'person' },
];

const parts = [
  {
    title: 'Triggers',
    details: 'A GitHub label or a Jira status starts a task. A "Request changes" review starts a PR round.',
    link: '/architecture/triggers',
  },
  {
    title: 'Runners',
    details:
      'Local Docker, Docker through SSH, or an Azure or AWS VM that starts on demand. Runner labels select the runner.',
    link: '/architecture/runtime',
  },
  {
    title: 'Human in the loop',
    details: 'A person approves the spec, answers open questions, and reviews the PR. All other steps are automatic.',
    link: '/architecture/task-lifecycle#where-a-person-decides',
  },
  {
    title: 'Spec first',
    details: 'The agent writes a spec with open questions. specApproval sets when a person must look.',
    link: '/architecture/task-lifecycle#spec-approval',
  },
  {
    title: 'PR rounds',
    details:
      'Triage sorts the review remarks into code, test, spec, or a reply, and the factory pushes to the same PR.',
    link: '/architecture/pr-round',
  },
  {
    title: 'Epics',
    details: 'A big task splits into stories that run in parallel on an epic branch, with one final PR.',
    link: '/architecture/task-lifecycle#the-path',
  },
];

function nodeClass(index: number, kind: Kind) {
  if (index === 0) return 'start';
  if (index === stations.length - 1) return 'end';
  return kind === 'person' ? 'person' : '';
}

// biome-ignore lint/correctness/noUnusedVariables: why: Biome does not see a use inside <pre> of the template.
const commands = [
  'gh label create factory-dev -R <you>/<test-repo>',
  'export MY_REPO_GITHUB_TOKEN=github_pat_...',
  'mkdir -p config',
  'cp compose.override.example.yaml compose.override.yaml',
  '# write config/factory.yaml (see the quick start)',
  'docker compose up -d --build --wait',
  'pnpm install',
  'pnpm sim:seed --repo <you>/<test-repo> simple',
];
</script>

<template>
  <div class="af-home">
    <section class="af-hero">
      <div class="af-wrap">
        <p class="af-kicker">
          <span class="af-ring" aria-hidden="true"></span>
          Idea
          <svg
            class="af-arrow"
            width="72"
            height="12"
            viewBox="0 0 72 12"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M1 6h69M64 1l6 5-6 5" />
          </svg>
          Production-ready code
          <span class="af-disc" aria-hidden="true"></span>
        </p>
        <h1 class="af-title">
          Bring the idea.<br>Get code ready to ship.<br><span>Decide only where it counts.</span>
        </h1>
        <p class="af-lead">
          <strong>Spec-driven development, fully automated.</strong> An agent writes the spec. Then agents write the
          code, review it, and test it against that spec, in Docker containers. You put your time into quality: the
          spec, the open questions, the review. Not into managing chats and agents.
        </p>
        <div class="af-actions">
          <a class="af-btn af-btn-brand" :href="withBase('/guide/')">
            Get started
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </a>
          <a class="af-btn af-btn-alt" :href="withBase('/architecture/')">See the architecture</a>
        </div>
      </div>
    </section>

    <section class="af-line">
      <div class="af-wrap">
        <div class="af-line-head">
          <h2>The line</h2>
          <ul class="af-legend">
            <li v-for="item in legend" :key="item.kind">
              <span :class="['af-sw', `k-${item.kind}`]"></span>{{ item.text }}
            </li>
          </ul>
        </div>
        <ol class="af-stations">
          <li v-for="(s, i) in stations" :key="s.n" :class="['af-station', `k-${s.kind}`]">
            <div class="af-rail">
              <span :class="['af-node', nodeClass(i, s.kind)]"></span>
              <span v-if="i < stations.length - 1" class="af-track"></span>
            </div>
            <div class="af-box">
              <span class="af-num"><span :class="['af-sw', `k-${s.kind}`]"></span>{{ s.n }}</span>
              <span class="af-box-title">{{ s.title }}</span>
              <span class="af-box-note">{{ s.note }}</span>
            </div>
          </li>
        </ol>
        <p class="af-line-foot">
          Review and QA run at the same time. A blocking finding starts a fix round, up to <code>maxFixRounds</code>.
          <a :href="withBase('/architecture/task-lifecycle')">Read the task flow →</a>
        </p>
      </div>
    </section>

    <section class="af-parts">
      <div class="af-wrap af-parts-grid">
        <div class="af-parts-intro">
          <p class="af-eyebrow">What the factory does</p>
          <h2>Six parts, one path from idea to merge.</h2>
          <p>Each part has its own page in Architecture, with a diagram you can open and follow.</p>
        </div>
        <ul class="af-rows">
          <li v-for="(p, i) in parts" :key="p.title">
            <a :href="withBase(p.link)">
              <span class="af-row-num">{{ String(i + 1).padStart(2, '0') }}</span>
              <span class="af-row-body">
                <span class="af-row-title">{{ p.title }}</span>
                <span class="af-row-text">{{ p.details }}</span>
              </span>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </a>
          </li>
        </ul>
      </div>
    </section>

    <section class="af-dry">
      <div class="af-wrap">
        <div class="af-dry-panel">
          <div class="af-dry-text">
            <p class="af-eyebrow">Dry run</p>
            <h2>Start with the simulated agent.</h2>
            <p>
              The simulated agent and runner write test events and start no containers. You need no Claude token and no
              agent image. The factory reads one GitHub repository and writes nothing to it.
            </p>
            <a :href="withBase('/guide/#quick-start-with-the-simulated-agent')">Full quick start →</a>
          </div>
          <pre
            class="af-dry-code"
          ><template v-for="c in commands" :key="c"><span v-if="c.startsWith('#')" class="af-prompt">{{ c }}</span><template v-else><span class="af-prompt">$ </span>{{ c }}</template>
</template>
<span class="af-prompt"># then open</span> <span class="af-url">http://localhost:8080</span></pre>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.af-home {
  --af-person: var(--hitl);
  --af-agent: #2b8a3e;
  --af-factory: #d9480f;
  --af-tracker: #868e96;
  font-family: var(--vp-font-family-base);
  color: var(--vp-c-text-1);
}

.af-wrap {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
}

.af-hero {
  border-bottom: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-alt);
  background-image:
    linear-gradient(var(--af-grid) 1px, transparent 1px), linear-gradient(90deg, var(--af-grid) 1px, transparent 1px);
  background-size: 32px 32px;
}

.af-hero .af-wrap {
  padding-top: 88px;
  padding-bottom: 72px;
}

.af-kicker,
.af-eyebrow {
  margin: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--vp-c-brand-1);
}

.af-kicker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.af-arrow {
  flex: none;
  color: var(--vp-c-text-3);
}

.af-ring {
  width: 12px;
  height: 12px;
  border: 2.5px solid var(--vp-c-brand-1);
  border-radius: 50%;
  box-sizing: border-box;
}

.af-disc {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--vp-c-brand-1);
}

.af-title {
  margin: 28px 0 0;
  max-width: 1140px;
  font-family: var(--af-font-display);
  font-weight: 600;
  font-size: clamp(44px, 7.5vw, 92px);
  line-height: 0.98;
  letter-spacing: -0.015em;
}

.af-lead strong {
  color: var(--vp-c-text-1);
  font-weight: 600;
}

.af-title span {
  color: var(--vp-c-brand-1);
}

.af-lead {
  margin: 28px 0 0;
  max-width: 660px;
  font-size: 20px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.af-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 36px;
}

.af-btn {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 48px;
  padding: 0 22px;
  border-radius: 6px;
  font-weight: 600;
  font-size: 16px;
  text-decoration: none;
  transition:
    background-color 0.15s,
    border-color 0.15s;
}

.af-btn-brand {
  background: var(--vp-c-brand-1);
  color: var(--vp-button-brand-text);
}

.af-btn-brand:hover {
  background: var(--vp-c-brand-2);
}

.af-btn-alt {
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  border: 1px solid var(--vp-c-border);
}

.af-btn-alt:hover {
  border-color: var(--vp-c-brand-1);
}

.af-line {
  background: var(--vp-c-bg);
  border-bottom: 1px solid var(--vp-c-divider);
}

.af-line .af-wrap {
  padding-top: 56px;
  padding-bottom: 64px;
}

.af-line-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

.af-line h2,
.af-parts h2,
.af-dry h2 {
  margin: 0;
  border: 0;
  padding: 0;
  font-family: var(--af-font-display);
  font-weight: 600;
}

.af-line h2 {
  font-size: 28px;
}

.af-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  color: var(--vp-c-text-2);
}

.af-legend li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.af-sw {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex: none;
}

.k-person .af-sw,
.af-sw.k-person {
  background: var(--af-person);
}

.k-agent .af-sw,
.af-sw.k-agent {
  background: var(--af-agent);
}

.k-factory .af-sw,
.af-sw.k-factory {
  background: var(--af-factory);
}

.k-tracker .af-sw,
.af-sw.k-tracker {
  background: var(--af-tracker);
}

.af-stations {
  display: flex;
  flex-wrap: wrap;
  margin: 36px 0 0;
  padding: 0;
  list-style: none;
}

.af-station {
  flex: 1 1 150px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 16px;
}

.af-rail {
  display: flex;
  align-items: center;
  height: 16px;
}

.af-node {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--vp-c-text-1);
}

.af-node.start {
  width: 14px;
  height: 14px;
  border: 3px solid var(--vp-c-brand-1);
  box-sizing: border-box;
  background: var(--vp-c-bg);
}

.af-node.end {
  width: 16px;
  height: 16px;
  background: var(--vp-c-brand-1);
}

.af-node.person {
  border-radius: 1px;
  width: 11px;
  height: 11px;
  transform: rotate(45deg);
  background: var(--af-person);
}

.af-track {
  flex: 1;
  height: 2px;
  background: var(--vp-c-text-1);
}

.af-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 112px;
  margin-right: 12px;
  padding: 14px 14px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
}

.k-person .af-box {
  border-color: var(--af-person);
  background: var(--af-person-soft);
}

.af-num {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--vp-c-text-2);
}

.af-box-title {
  font-family: var(--af-font-display);
  font-weight: 600;
  font-size: 19px;
  line-height: 1.15;
}

.af-box-note {
  font-size: 13px;
  line-height: 1.4;
  color: var(--vp-c-text-2);
}

.af-line-foot {
  margin: 20px 0 0;
  font-size: 15px;
  color: var(--vp-c-text-2);
}

.af-line-foot code {
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--vp-c-default-soft);
}

.af-line-foot a,
.af-dry-text a {
  color: var(--vp-c-brand-1);
  font-weight: 600;
  text-decoration: none;
}

.af-dry-text a {
  color: #91a7ff;
}

.af-parts-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 32px 64px;
  align-items: start;
  padding-top: 80px;
  padding-bottom: 24px;
}

.af-parts-intro {
  max-width: 360px;
}

.af-parts-intro h2 {
  margin-top: 14px;
  font-size: 40px;
  line-height: 1.05;
}

.af-parts-intro p:last-child {
  margin: 16px 0 0;
  font-size: 16px;
  line-height: 1.55;
  color: var(--vp-c-text-2);
}

.af-rows {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--vp-c-text-1);
}

.af-rows li {
  border-bottom: 1px solid var(--vp-c-divider);
}

.af-rows a {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) 28px;
  gap: 16px;
  align-items: start;
  padding: 22px 8px;
  color: var(--vp-c-text-1);
  text-decoration: none;
  transition: background-color 0.15s;
}

.af-rows a:hover {
  background: var(--vp-c-bg-soft);
}

.af-rows svg {
  margin-top: 6px;
  color: var(--vp-c-brand-1);
}

.af-row-num {
  padding-top: 4px;
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  color: var(--vp-c-text-2);
}

.af-row-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.af-row-title {
  font-family: var(--af-font-display);
  font-weight: 600;
  font-size: 24px;
}

.af-row-text {
  font-size: 16px;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.af-dry .af-wrap {
  padding-top: 72px;
  padding-bottom: 96px;
}

.af-dry-panel {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
  overflow: hidden;
  border-radius: 10px;
  background: #151823;
  color: #e7e9f0;
}

.af-dry-text {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 40px;
}

.af-dry-text .af-eyebrow {
  color: #91a7ff;
}

.af-dry-text h2 {
  font-size: 36px;
  line-height: 1.05;
  color: #fff;
}

.af-dry-text p:not(.af-eyebrow) {
  margin: 0;
  font-size: 16px;
  line-height: 1.55;
  color: #b8bdcc;
}

.af-dry-code {
  min-width: 0;
  margin: 0;
  padding: 40px;
  overflow-x: auto;
  border-left: 1px solid #262a38;
  background: #0e1018;
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  line-height: 1.85;
  color: #e7e9f0;
}

.af-prompt {
  color: #6b7185;
}

.af-url {
  color: #91a7ff;
}

@media (max-width: 860px) {
  .af-parts-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .af-hero .af-wrap {
    padding-top: 56px;
  }

  .af-dry-text,
  .af-dry-code {
    padding: 28px 24px;
  }
}

@media (max-width: 640px) {
  .af-stations {
    flex-direction: column;
  }

  .af-station {
    flex: none;
    flex-direction: row;
    gap: 14px;
    padding-bottom: 0;
  }

  .af-rail {
    flex-direction: column;
    width: 16px;
    height: auto;
    padding-top: 18px;
  }

  .af-track {
    flex: 1;
    width: 2px;
    height: auto;
    margin-top: 2px;
  }

  .af-box {
    flex: 1;
    min-height: 0;
    margin: 0 0 12px;
  }

  .af-dry-code {
    border-left: 0;
    border-top: 1px solid #262a38;
  }
}
</style>

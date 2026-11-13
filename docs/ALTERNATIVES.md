# AI Factory: alternatives

This file lists the tools and the approaches that the author examined and did not select.
Read it before you propose a tool. If the tool is in this file, the reason is here.

`docs/DECISIONS.md` contains the selected design.

## How to add an entry

- Add one section for each tool or approach.
- Write what it is, where it is the same as AI Factory, and why it was not selected.
- Write the date and the source of the facts. A fact from a search can be out of date.
- If a condition can change the result, write the condition.

## Summary

| Alternative | Type | Result |
|---|---|---|
| Claude Code GitHub Action, Copilot coding agent | Ready issue-to-PR service | Rejected |
| OpenHands | Open-source agent platform | Not selected |
| Hermes Agent | Open-source personal agent | Not selected. Possible as an agent later. |
| LangChain, LangGraph | Agent framework | Not necessary |
| Own state table | Approach, in place of a workflow engine | Rejected |
| Agent and sandbox from zero | Approach | Rejected |

## Claude Code GitHub Action and Copilot coding agent

Date: 2026-11-13. Source: knowledge of the assistant, not examined in detail.

What it is: a ready service that makes a PR from a GitHub issue. It needs no own infrastructure.

Why rejected:

- No Jira support.
- No own virtual machines (VMs).
- No complex pipelines that a project can adjust.
- No spec review with versions and comments before the code step.

## OpenHands

Date: 2026-11-13. Source: knowledge of the assistant, not examined in detail.

What it is: an open-source agent platform. It has an agent, a Docker runtime, an issue resolver, and a web page.

Why not selected:

- No control of a VM fleet.
- No Jira support.
- No project steps that a repository defines.

## Hermes Agent

Date: 2026-11-14. Source: a web search of the project site and its documentation. The author and the assistant did not run it.

What it is: an open-source personal agent from Nous Research. It runs on a server of the user. The user talks to it through chat programs, for example Telegram, Slack, and Discord. It keeps a memory of the user between sessions and makes its own skills from experience.

Where it is the same as AI Factory:

- It can run commands in Docker as a configured environment.
- It uses skills in the open `SKILL.md` format.
- It isolates the agent from the host.

Where it is different:

| Topic | Hermes Agent | AI Factory |
|---|---|---|
| What it is | An agent | A pipeline around a ready agent |
| Work model | One assistant that lives a long time and talks | Many short stateless runs, one for each step of a task |
| Input | A chat message | An issue with the `factory` label |
| Output | A reply or an action | A PR and a task status |
| Review by a person | In the conversation | A spec with versions, comments on blocks, and an approval |
| Memory | Grows automatically, one memory for all tasks | One checkpoint for each task. Skills stay in the repository and get a review. |
| Orchestration | In the agent | Temporal. It survives a restart and a wait of many days. |

Why not selected:

- Hermes Agent is on the same level as Claude Code in the design. It is an agent, not a factory.
- It has no path from an issue to a spec, a review, and a PR.
- It has no control of a runner fleet.
- A team pipeline needs runs that give the same result, skills that get a review, and a record of who approved what. A memory that changes automatically works against this.

Condition that can change the result: Hermes Agent can become a third implementation of the `Agent` interface, after Claude Code and GitHub Copilot.

## LangChain and LangGraph

Date: 2026-11-14. Source: knowledge of the assistant.

What it is: LangChain is a framework to build an agent from model calls. LangGraph is a framework for a graph of steps with saved state and stops for a person.

Why not necessary:

- The agent loop is Claude Code. LangChain is for a team that builds its own agent.
- The orchestration of steps is Temporal. LangGraph does a similar job, so two state engines would do the same work.
- The primary LangGraph version is for Python. AI Factory uses TypeScript.
- LangGraph orchestrates model calls in one agent. AI Factory orchestrates runs of ready agents on many machines, with a review wait of many days.

Condition that can change the result: the factory starts to call a model directly, for example to classify issues or to summarize logs. A direct model call from a Temporal activity is enough for this. A framework is still not necessary.

## Own state table in place of a workflow engine

Date: 2026-11-13.

What it is: the factory keeps the task state in its own database table. At the start, it compares the table with the containers on the runners.

Why rejected:

- The author must write the retries, the time limits, and the recovery.
- The target of 100 or more parallel tasks needs a workflow engine.
- The author selected Temporal from the first version. See "Workflow engine" in `docs/DECISIONS.md`.

A durable job library on PostgreSQL was the third option. It was not selected for the same reason.

## Agent and sandbox from zero

Date: 2026-11-13.

What it is: the author writes the agent loop and the isolated environment.

Why rejected:

- Claude Code gives the agent, the skills, the hooks, and the tool connections.
- The work of the factory is the task control, the runner fleet, and the status updates. No ready tool gives these parts together.

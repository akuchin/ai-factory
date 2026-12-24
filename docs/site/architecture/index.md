# Architecture

AI Factory moves a task from a tracker issue to a pull request. Each page in this section shows one view.

| View | What it shows |
|---|---|
| [Triggers](./triggers) | What starts a task or moves it forward. |
| [Where the work runs](./runtime) | The factory host, the runners, and the agent containers. |
| [From issue to merge](./task-lifecycle) | The full path of a task and of an epic, the spec approval, and each point where a person decides. |
| [PR round](./pr-round) | What happens after "Request changes" on the PR. |

The colors are the same in all views:

- <span class="hitl">Blue</span>: a person decides (HITL).
- Green: an agent runs in a container.
- Orange: the factory, with no agent.
- Grey: the tracker and GitHub.

Point to a node to see only its arrows. Click **Full size** to open a diagram on the full page. The Escape key closes it.

<ArchDiagram name="runtime" alt="Runtime overview." />

For the parts of the factory process, the task states, and the data flows, see the [architecture document](./details).

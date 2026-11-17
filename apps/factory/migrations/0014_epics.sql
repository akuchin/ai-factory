-- Epics and stories. See "Epics" in docs/DECISIONS.md.
-- kind: task, epic, or story. A story has the issue number of its epic and a key that is unique in the epic.
-- story: the story of the plan (title, body, acceptance, dependsOn, areas).
-- base_branch: the branch that the task starts from and that its PR goes to. null: the default branch.
-- story_skipped: a person selected "Skip": the dependent stories can start.
-- Up Migration
alter table tasks
  add column kind text not null default 'task',
  add column epic_id bigint references tasks (id),
  add column story_key text not null default '',
  add column story jsonb,
  add column story_skipped boolean not null default false,
  add column base_branch text;

alter table tasks drop constraint tasks_repo_issue_number_key;
alter table tasks add constraint tasks_repo_issue_story_key unique (repo, issue_number, story_key);
create index tasks_epic_idx on tasks (epic_id) where epic_id is not null;

alter table spec_versions add column plan jsonb;

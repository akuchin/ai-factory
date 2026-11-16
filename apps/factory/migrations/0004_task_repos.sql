-- The "with" repositories of a task: the task branch and the PR in each one.
-- Up Migration
create table task_repos (
  task_id bigint not null references tasks (id),
  repo text not null,
  branch text not null,
  head_sha text not null,
  pr_number integer,
  pr_url text,
  updated_at timestamptz not null default now(),
  primary key (task_id, repo)
);

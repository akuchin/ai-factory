-- Stage 2: spec versions, the task branch, and the PR.
-- Up Migration
create table spec_versions (
  task_id bigint not null references tasks (id),
  version integer not null,
  run_id uuid not null references runs (id),
  content text not null,
  created_at timestamptz not null default now(),
  primary key (task_id, version)
);

alter table tasks
  add column branch text,
  add column head_sha text,
  add column pr_number integer,
  add column pr_url text,
  add column status_label text;

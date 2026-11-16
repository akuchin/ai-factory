-- The process facts for the reports: a log of the task states, the time of the label, and the end of the PR.
-- The log starts with this migration. Older state changes are not known.
-- Up Migration
create table task_state_log (
  id bigserial primary key,
  task_id bigint not null references tasks (id),
  state text not null,
  step text,
  at timestamptz not null default now()
);
create index task_state_log_task_idx on task_state_log (task_id, id);
create index task_state_log_at_idx on task_state_log (at);

alter table tasks
  add column labeled_at timestamptz,
  add column pr_merged_at timestamptz,
  add column pr_closed_at timestamptz;

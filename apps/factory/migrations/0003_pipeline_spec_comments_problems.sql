-- Stage 3: the pipeline of the task, spec comments, problem reports, and the approved spec.
-- Up Migration
alter table spec_versions
  add column base_sha text,
  add column mermaid_errors jsonb not null default '[]';

create table spec_comments (
  id bigserial primary key,
  task_id bigint not null references tasks (id),
  version integer not null,
  block_id text not null,
  block_text text not null,
  body text not null,
  author text not null,
  state text not null default 'open',
  reply text,
  reply_version integer,
  sent_run_id uuid references runs (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index spec_comments_task_idx on spec_comments (task_id, id);

create table spec_problems (
  id bigserial primary key,
  task_id bigint not null references tasks (id),
  run_id uuid not null references runs (id),
  content text not null,
  action text,
  instruction text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

alter table tasks
  add column pipeline jsonb,
  add column spec_changes integer not null default 0,
  add column approved_spec_version integer,
  add column approved_spec_path text,
  add column approved_spec_sha text;

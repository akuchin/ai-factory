create table tool_locks (
  id serial primary key,
  tool text not null,
  request text not null,
  version text not null,
  backend text not null,
  platforms jsonb not null,
  options jsonb,
  locked_by text not null,
  locked_at timestamptz not null default now(),
  replaced_at timestamptz
);

create unique index tool_locks_current on tool_locks (tool, request) where replaced_at is null;

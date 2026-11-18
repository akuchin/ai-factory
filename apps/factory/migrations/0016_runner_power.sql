-- Up Migration
alter table runners
  add column power_state text check (power_state in ('stopped', 'starting', 'ready', 'stopping')),
  add column power_started_at timestamptz,
  add column power_stopped_at timestamptz;

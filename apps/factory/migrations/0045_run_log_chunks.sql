create table run_log_chunks (
  run_id uuid not null references runs (id),
  first_seq integer not null,
  last_seq integer not null,
  last_stream_line integer not null,
  finished boolean not null,
  writer uuid not null,
  events text not null,
  primary key (run_id, first_seq)
);
alter table runs alter column log_path drop not null;

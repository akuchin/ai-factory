-- Up Migration
alter table runners
  add column disk_free_percent real,
  add column disk_low boolean not null default false;

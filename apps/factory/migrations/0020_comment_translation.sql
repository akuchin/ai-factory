-- Up Migration
alter table spec_comments
  add column body_original text null,
  add column translated boolean not null default true;

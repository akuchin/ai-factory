-- Up Migration
alter table runs
  add column waiting_for text null;

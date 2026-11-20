-- Up Migration
alter table pr_rounds
  add column sync jsonb null;

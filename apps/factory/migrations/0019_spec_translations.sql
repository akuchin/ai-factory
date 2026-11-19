-- Up Migration
create table spec_translations (
  block_hash text not null,
  lang text not null,
  model text not null,
  text text not null,
  created_at timestamptz not null default now(),
  primary key (block_hash, lang)
);

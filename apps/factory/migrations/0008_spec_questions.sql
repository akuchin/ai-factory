-- The open questions of each spec version, the answers, and the kind of the spec approval.
-- questions is null for an older version, or when the agent wrote no correct questions file.
-- Up Migration
alter table spec_versions
  add column questions jsonb,
  add column answers jsonb not null default '[]';
alter table tasks
  add column approved_spec_by text;

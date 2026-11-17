-- The answer of the triage to a review text of the kind "no_change". The comment of the PR round shows it.
-- Up Migration
alter table pr_reviews
  add column reply text;

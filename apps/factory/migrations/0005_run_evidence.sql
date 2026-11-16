-- The evidence of a code run or a QA run: /work/out/evidence.md. The PR shows it.
-- Up Migration
alter table runs add column evidence text;

-- The model of each run: the model level of the step and the model.
-- At the start, "model" is the name from factory.yaml. At the end, it is the model ID that the agent reports.
-- Older runs have no values.
-- Up Migration
alter table runs
  add column model_tier text,
  add column model text;

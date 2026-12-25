alter table runs add column kind text not null default 'agent'
  constraint runs_kind_check check (kind in ('agent', 'sync', 'baseline'));
update runs set kind = step where role = 'code' and step in ('sync', 'baseline');
alter table runs alter column kind drop default;
delete from baseline_checks where not passed;

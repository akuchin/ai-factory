import type pg from 'pg';

/** Each migration runs one time. Add new migrations at the end. Do not change old ones. */
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      create table repositories (
        repo text primary key,
        label text not null,
        token_env text not null,
        checks jsonb not null default '[]',
        checked_at timestamptz,
        last_poll_at timestamptz,
        last_poll_error text
      );

      create table tasks (
        id bigserial primary key,
        repo text not null,
        issue_number integer not null,
        title text not null,
        issue_url text not null,
        workflow_id text not null unique,
        workflow_started boolean not null default false,
        state text not null,
        step text,
        round integer not null default 0,
        note text,
        error text,
        label_present boolean not null default true,
        cost_usd double precision not null default 0,
        run_ms bigint not null default 0,
        input_tokens bigint not null default 0,
        output_tokens bigint not null default 0,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        finished_at timestamptz,
        unique (repo, issue_number)
      );

      create table runs (
        id uuid primary key,
        task_id bigint not null references tasks (id),
        step text not null,
        role text not null,
        round integer not null,
        attempt integer not null,
        agent text not null,
        runner text,
        state text not null,
        summary text,
        error text,
        findings jsonb not null default '[]',
        issue_snapshot jsonb,
        log_path text not null,
        cost_usd double precision not null default 0,
        input_tokens bigint not null default 0,
        output_tokens bigint not null default 0,
        cache_read_tokens bigint not null default 0,
        started_at timestamptz not null default now(),
        finished_at timestamptz
      );
      create index runs_task_idx on runs (task_id, started_at);

      create table checkpoints (
        task_id bigint not null references tasks (id),
        version integer not null,
        run_id uuid not null references runs (id),
        content bytea not null,
        created_at timestamptz not null default now(),
        primary key (task_id, version)
      );

      create table runners (
        name text primary key,
        type text not null,
        host text not null,
        slots integer not null,
        busy integer not null default 0,
        last_seen_at timestamptz
      );
    `,
  },
  {
    // Stage 2: spec versions, the task branch, and the PR.
    version: 2,
    sql: `
      create table spec_versions (
        task_id bigint not null references tasks (id),
        version integer not null,
        run_id uuid not null references runs (id),
        content text not null,
        created_at timestamptz not null default now(),
        primary key (task_id, version)
      );

      alter table tasks
        add column branch text,
        add column head_sha text,
        add column pr_number integer,
        add column pr_url text,
        add column status_label text;
    `,
  },
  {
    // Stage 3: the pipeline of the task, spec comments, problem reports, and the approved spec.
    version: 3,
    sql: `
      alter table spec_versions
        add column base_sha text,
        add column mermaid_errors jsonb not null default '[]';

      create table spec_comments (
        id bigserial primary key,
        task_id bigint not null references tasks (id),
        version integer not null,
        block_id text not null,
        block_text text not null,
        body text not null,
        author text not null,
        state text not null default 'open',
        reply text,
        reply_version integer,
        sent_run_id uuid references runs (id),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create index spec_comments_task_idx on spec_comments (task_id, id);

      create table spec_problems (
        id bigserial primary key,
        task_id bigint not null references tasks (id),
        run_id uuid not null references runs (id),
        content text not null,
        action text,
        instruction text,
        created_at timestamptz not null default now(),
        resolved_at timestamptz
      );

      alter table tasks
        add column pipeline jsonb,
        add column spec_changes integer not null default 0,
        add column approved_spec_version integer,
        add column approved_spec_path text,
        add column approved_spec_sha text;
    `,
  },
  {
    // The "with" repositories of a task: the task branch and the PR in each one.
    version: 4,
    sql: `
      create table task_repos (
        task_id bigint not null references tasks (id),
        repo text not null,
        branch text not null,
        head_sha text not null,
        pr_number integer,
        pr_url text,
        updated_at timestamptz not null default now(),
        primary key (task_id, repo)
      );
    `,
  },
  {
    // The evidence of a code run or a QA run: /work/out/evidence.md. The PR shows it.
    version: 5,
    sql: `alter table runs add column evidence text;`,
  },
  {
    // The process facts for the reports: a log of the task states, the time of the label, and the end of the PR.
    // The log starts with this migration. Older state changes are not known.
    version: 6,
    sql: `
      create table task_state_log (
        id bigserial primary key,
        task_id bigint not null references tasks (id),
        state text not null,
        step text,
        at timestamptz not null default now()
      );
      create index task_state_log_task_idx on task_state_log (task_id, id);
      create index task_state_log_at_idx on task_state_log (at);

      alter table tasks
        add column labeled_at timestamptz,
        add column pr_merged_at timestamptz,
        add column pr_closed_at timestamptz;
    `,
  },
];

export async function migrate(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // An advisory lock stops two factory processes from migrating at the same time.
    await client.query('select pg_advisory_lock(424242)');
    await client.query(
      'create table if not exists schema_migrations (version integer primary key, applied_at timestamptz not null default now())',
    );
    const { rows } = await client.query<{ version: number }>('select version from schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      await client.query('begin');
      try {
        await client.query(m.sql);
        await client.query('insert into schema_migrations (version) values ($1)', [m.version]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(424242)').catch(() => undefined);
    client.release();
  }
}

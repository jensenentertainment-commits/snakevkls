set client_encoding = 'UTF8';

create table private.full_registration_runs (
  id uuid primary key,
  actor_id uuid not null,
  request_hash text not null,
  specification jsonb not null,
  category_name text,
  created_at timestamptz not null default clock_timestamp()
);
create index full_registration_runs_actor_idx on private.full_registration_runs(actor_id, created_at desc);
create table private.full_registration_steps (
  run_id uuid not null references private.full_registration_runs(id),
  step text not null,
  phase text not null check (phase in ('sent','verified','rejected','conflict')),
  remote_id text,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(run_id,step)
);
create table private.full_registration_variant_keys (
  run_id uuid not null references private.full_registration_runs(id),
  ordinal int not null,
  job_id uuid not null unique references private.product_registration_jobs(id),
  primary key (run_id,ordinal)
);
create table private.full_registration_uploads (
  id uuid primary key,
  actor_id uuid not null,
  mime text not null check (mime in ('image/jpeg','image/png','image/webp')),
  digest text not null,
  bytes bytea not null check (octet_length(bytes) between 1 and 10000000),
  created_at timestamptz not null default clock_timestamp()
);
create table private.full_registration_simulator (
  run_id uuid not null,
  step text not null,
  observation jsonb not null,
  primary key(run_id,step)
);
revoke all on private.full_registration_runs, private.full_registration_steps,
  private.full_registration_variant_keys, private.full_registration_uploads,
  private.full_registration_simulator from public, anon, authenticated, service_role;

create table private.full_registration_staged_uploads (
  id uuid primary key,
  actor_id uuid not null,
  mime text not null check (mime in ('image/jpeg','image/png','image/webp')),
  digest text not null,
  byte_count integer not null check (byte_count between 1 and 10000000),
  resource text not null,
  ready boolean not null default false,
  created_at timestamptz not null default clock_timestamp()
);
revoke all on private.full_registration_staged_uploads from public, anon, authenticated, service_role;

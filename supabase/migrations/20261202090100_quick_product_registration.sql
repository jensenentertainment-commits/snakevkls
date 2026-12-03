set client_encoding = 'UTF8';

create table private.quick_registration_sessions (
  id uuid primary key,
  actor_id uuid not null,
  request_hash text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index quick_registration_sessions_actor_idx on private.quick_registration_sessions(actor_id,created_at desc);

create table private.quick_registration_lines (
  session_id uuid not null references private.quick_registration_sessions(id),
  line_index integer not null check (line_index between 0 and 49),
  job_id uuid not null unique default gen_random_uuid(),
  specification jsonb not null,
  failure text,
  primary key (session_id,line_index)
);

revoke all on private.quick_registration_sessions, private.quick_registration_lines
  from public, anon, authenticated, service_role;

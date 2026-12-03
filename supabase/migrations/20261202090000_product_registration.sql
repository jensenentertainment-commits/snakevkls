set client_encoding = 'UTF8';

create sequence private.product_registration_sku_seq
  as integer minvalue 1 maxvalue 999999 no cycle;

create table private.product_registration_jobs (
  id uuid primary key,
  actor_id uuid not null,
  request_hash text not null,
  specification jsonb not null,
  sku text,
  state text not null default 'queued' check (state in
    ('queued','creating','created','configuring','configured','synced','conflict')),
  remote_product_id text unique,
  remote_variant_id text unique,
  local_product_id uuid references public.products(id),
  created_at timestamptz not null default clock_timestamp()
);

create table private.product_registration_skus (
  normalized_sku text primary key,
  job_id uuid not null unique references private.product_registration_jobs(id)
);

create table private.product_registration_events (
  event_id bigint generated always as identity primary key,
  job_id uuid not null references private.product_registration_jobs(id),
  state text not null,
  created_at timestamptz not null default clock_timestamp()
);
create index product_registration_events_job_idx on private.product_registration_events(job_id,event_id);

revoke all on private.product_registration_jobs, private.product_registration_skus,
  private.product_registration_events from public, anon, authenticated, service_role;
revoke all on sequence private.product_registration_sku_seq,
  private.product_registration_events_event_id_seq from public, anon, authenticated, service_role;

create function private.guard_product_registration_v1() returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if current_database() <> 'snake_phase4b_test' or host(inet_server_addr()) is distinct from '127.0.0.1'
    then raise exception 'Product registration is disabled' using errcode='42501';
  end if;
end $$;

create function private.reserve_registration_sku_v1(job uuid, mode text, manual_sku text, unavailable text[])
returns text language plpgsql security invoker set search_path='' as $$
declare candidate text; normalized text;
begin
  perform private.guard_product_registration_v1();
  if mode is null or mode not in ('none','manual','automatic') then
    raise exception 'Invalid SKU mode' using errcode='22023';
  end if;
  if mode='none' then return null; end if;
  if mode='manual' and (nullif(btrim(manual_sku),'') is null or upper(btrim(manual_sku)) like 'VK-SKU-%') then
    raise exception 'Invalid manual SKU' using errcode='22023';
  end if;
  loop
    candidate := case when mode='manual' then btrim(manual_sku)
      else 'VK-SKU-' || lpad(nextval('private.product_registration_sku_seq')::text,6,'0') end;
    normalized := upper(candidate);
    if not coalesce(normalized=any(unavailable),false) and not exists(
      select from public.products p where upper(btrim(p.sku))=normalized
    ) then
      insert into private.product_registration_skus(normalized_sku,job_id) values(normalized,job)
        on conflict (normalized_sku) do nothing;
      if found then return candidate; end if;
    end if;
    if mode='manual' then raise exception 'SKU is already in use' using errcode='23505'; end if;
  end loop;
end $$;

revoke all on function private.guard_product_registration_v1(),
  private.reserve_registration_sku_v1(uuid,text,text,text[]) from public, anon, authenticated, service_role;

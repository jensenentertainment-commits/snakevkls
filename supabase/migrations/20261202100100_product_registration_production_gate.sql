set client_encoding to 'UTF8';
set local lock_timeout = '2s';

-- The operator enables LOGIN separately. No password or active window is created here.
create role snake_registration_login nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;

create table private.product_registration_window (
  singleton boolean primary key default true check (singleton),
  expires_at timestamptz not null
);
alter table private.product_registration_window enable row level security;
revoke all on private.product_registration_window from public, anon, authenticated, service_role, snake_registration_login;

create function private.production_registration_open_v1() returns boolean
language sql stable security definer set search_path = '' as $$
  select session_user = 'snake_registration_login'
    and current_database() = 'postgres'
    and exists (
      select from private.product_registration_window
      where expires_at > statement_timestamp()
        and expires_at <= statement_timestamp() + interval '2 hours'
    )
    and not exists (select from private.sync_runs where status = 'running');
$$;

create or replace function private.guard_product_registration_v1() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if current_database() = 'snake_phase4b_test' and host(inet_server_addr()) = '127.0.0.1'
      and session_user <> 'snake_registration_login' then
    return;
  end if;
  if not private.production_registration_open_v1() then
    raise exception 'Product registration is disabled' using errcode='42501';
  end if;
end $$;

create function private.registration_actor_permissions_v1(actor uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.guard_product_registration_v1();
  return private.effective_permissions_v1(actor);
end $$;

-- Sequence access stays behind the guarded routine.
alter function private.reserve_registration_sku_v1(uuid,text,text,text[]) security definer;

revoke all on function private.production_registration_open_v1(),
  private.registration_actor_permissions_v1(uuid), private.guard_product_registration_v1(),
  private.reserve_registration_sku_v1(uuid,text,text,text[]) from public, anon, authenticated, service_role;
grant usage on schema private to snake_registration_login;
grant execute on function private.production_registration_open_v1(),
  private.registration_actor_permissions_v1(uuid), private.guard_product_registration_v1(),
  private.reserve_registration_sku_v1(uuid,text,text,text[]),
  public.validate_product_label_codes_v1(jsonb) to snake_registration_login;

-- The app may append registration rows and advance its journals. No deletes, truncates,
-- DDL, direct SKU sequence access, or 3C/inventory/location permissions are granted.
do $$
declare registration_table text;
begin
  foreach registration_table in array array[
    'product_registration_jobs', 'product_registration_events', 'quick_registration_sessions',
    'quick_registration_lines', 'full_registration_products', 'full_registration_runs',
    'full_registration_steps', 'full_registration_variant_keys', 'full_registration_staged_uploads'
  ] loop
    execute format('alter table private.%I enable row level security', registration_table);
    execute format('create policy registration_runtime on private.%I to snake_registration_login
      using ((select private.production_registration_open_v1()))
      with check ((select private.production_registration_open_v1()))', registration_table);
    execute format('grant select, insert on private.%I to snake_registration_login', registration_table);
  end loop;
end $$;
grant update (sku,state,remote_product_id,remote_variant_id,local_product_id)
  on private.product_registration_jobs to snake_registration_login;
grant update (specification,failure) on private.quick_registration_lines to snake_registration_login;
grant update (phase,remote_id,updated_at) on private.full_registration_steps to snake_registration_login;
grant update (ready,resource,created_at) on private.full_registration_staged_uploads to snake_registration_login;

-- Targeted import adds new Shopify variants and accepts only matching existing rows.
-- The runtime has no UPDATE or DELETE on existing products.
grant select (id,product_name,variant_name,sku,vendor,product_type,shopify_product_id,shopify_variant_id,
  shopify_inventory_item_id,shopify_status,active,image_url,shopify_quantity,shopify_price_minor,
  shopify_price_currency,barcode_values,barcode_coverage,product_tags,product_tags_observed)
  on public.products to snake_registration_login;
grant insert (product_name,variant_name,sku,vendor,product_type,shopify_product_id,shopify_variant_id,
  shopify_inventory_item_id,shopify_status,active,shopify_quantity,shopify_price_minor,
  shopify_price_currency,barcode_values,barcode_coverage,product_tags,product_tags_observed,synced_at)
  on public.products to snake_registration_login;
create policy registration_runtime_product_read on public.products
  for select to snake_registration_login using ((select private.production_registration_open_v1()));
create policy registration_runtime_product_import on public.products
  for insert to snake_registration_login with check (
    (select private.production_registration_open_v1()) and active and shopify_status = 'ACTIVE'
      and shopify_quantity is null and shopify_product_id is not null and shopify_variant_id is not null
      and shopify_inventory_item_id is not null and shopify_price_currency = 'NOK'
  );

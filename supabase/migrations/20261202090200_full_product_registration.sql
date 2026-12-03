set client_encoding = 'UTF8';

create table private.full_registration_products (
  id uuid primary key,
  actor_id uuid not null,
  request_hash text not null,
  specification jsonb not null,
  shopify_product_id text not null unique,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create index full_registration_actor_idx on private.full_registration_products(actor_id, created_at desc, id);

revoke all on private.full_registration_products from public, anon, authenticated, service_role;

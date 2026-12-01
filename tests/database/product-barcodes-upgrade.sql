\set ON_ERROR_STOP on
set client_encoding = 'UTF8';
begin;
do $$ begin
  if current_database() <> 'snake_package3_review_baseline' then
    raise exception 'Dedicated synthetic upgrade target required';
  end if;
end $$;

insert into public.products(id, product_name, sku, shopify_variant_id, active)
values ('12345678-0000-4000-8000-000000000001','Package 3 existing variant','FIXTURE-SKU','gid://shopify/ProductVariant/990042',true);
insert into public.inventory(id, product_id, quantity)
values ('12345678-0000-4000-8000-000000000002','12345678-0000-4000-8000-000000000001',7);
insert into public.stock_movements(product_id,quantity_delta,reason)
values ('12345678-0000-4000-8000-000000000001',7,'receiving');

create temporary table upgrade_snapshot as
select (select jsonb_agg(to_jsonb(p) order by p.id) from public.products p) products,
       (select jsonb_agg(to_jsonb(i) order by i.id) from public.inventory i) inventory,
       (select jsonb_agg(to_jsonb(m) order by m.id) from public.stock_movements m) movements;

\ir ../../supabase/migrations/20261201120000_product_barcodes_and_tags.sql

do $$
declare before_state upgrade_snapshot; response jsonb;
begin
  select * into strict before_state from upgrade_snapshot;
  assert before_state.products = (select jsonb_agg(to_jsonb(p)-array[
    'barcode_values','product_tags','preferred_barcode','barcode_coverage','product_tags_observed'
  ] order by p.id) from public.products p);
  assert before_state.inventory = (select jsonb_agg(to_jsonb(i) order by i.id) from public.inventory i);
  assert before_state.movements = (select jsonb_agg(to_jsonb(m) order by m.id) from public.stock_movements m);
  response := public.read_product_page_v1(product_id=>'12345678-0000-4000-8000-000000000001');
  assert response#>>'{products,0,id}' = '12345678-0000-4000-8000-000000000001';
  response := public.read_product_page_v2(product_id=>'12345678-0000-4000-8000-000000000001');
  assert response#>>'{summary,barcodeUnknown}'='1' and response#>>'{summary,tagsUnknown}'='1';
  begin
    perform private.reserve_product_barcode_v1(gen_random_uuid(),
      '12345678-0000-4000-8000-000000000001','fixture',gen_random_uuid());
    raise exception 'Expected database-level gate';
  exception when insufficient_privilege then
    assert sqlerrm = 'Barcode reservation is disabled';
  end;
  begin
    perform private.reserve_product_barcode_batch_v1('[]',gen_random_uuid());
    raise exception 'Expected database-level batch gate';
  exception when insufficient_privilege then
    assert sqlerrm = 'Barcode reservation is disabled';
  end;
end $$;
select 'PASS: existing product identity, physical inventory, stock history, legacy RPC and owner-level reservation gate';
rollback;

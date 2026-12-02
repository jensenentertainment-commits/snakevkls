\set ON_ERROR_STOP on
set client_encoding='UTF8';
begin;
do $$ begin
  if current_database() <> 'snake_phase2a_test_barcode' then raise exception 'Synthetic assignment only'; end if;
end $$;
\ir ../../supabase/migrations/20261201183100_barcode_assignment_jobs.sql
do $$
declare batch uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); unknown_id uuid; v uuid; lease uuid; plan jsonb; r jsonb;
begin
  insert into public.products(product_name, shopify_variant_id, barcode_coverage)
  values ('Fixture seeded','gid://shopify/ProductVariant/123456789','complete') returning id into v;
  insert into public.products(product_name, shopify_variant_id)
  values ('Fixture unknown','gid://shopify/ProductVariant/123456790') returning id into unknown_id;
  begin
    perform private.confirm_barcode_assignment_v1(gen_random_uuid(),a,
      jsonb_build_array(jsonb_build_object('productId',unknown_id,'shopifyVariantId','gid://shopify/ProductVariant/123456790','code','VK999998')));
    raise exception 'Expected unknown status rejection';
  exception when unique_violation then null; end;
  plan:=jsonb_build_array(jsonb_build_object('productId',v,'shopifyVariantId','gid://shopify/ProductVariant/123456789','code','VK999999'));
  perform private.confirm_barcode_assignment_v1(batch,a,plan);
  perform private.confirm_barcode_assignment_v1(batch,a,plan);
  begin
    perform private.confirm_barcode_assignment_v1(gen_random_uuid(),a,
      jsonb_build_array(jsonb_build_object('productId',unknown_id,'shopifyVariantId','gid://shopify/ProductVariant/123456790','code','VK999998')));
    raise exception 'Expected stale series rejection';
  exception when invalid_parameter_value then null; end;
  r:=private.claim_barcode_assignment_v1(batch,v);
  lease:=(r->>'lease')::uuid;
  assert r->>'state'='reserved' and lease is not null;
  assert private.claim_barcode_assignment_v1(batch,v) is null;
  perform private.record_barcode_assignment_v1(lease,'writing');
  perform private.record_barcode_assignment_v1(lease,'uncertain');
  r:=private.claim_barcode_assignment_v1(batch,v);
  assert r->>'state'='uncertain' and (r->>'lease')::uuid<>lease;
  begin
    perform private.record_barcode_assignment_v1(lease,'synced',array['VK999999']);
    raise exception 'Expected stale lease rejection';
  exception when serialization_failure then null; end;
  perform private.record_barcode_assignment_v1((r->>'lease')::uuid,'synced',array['manufacturer','VK999999']);
  assert (select barcode_values @> array['manufacturer','VK999999'] from public.products where id=v);
  assert private.claim_barcode_assignment_v1(batch,v)->>'state'='synced';
  assert jsonb_array_length(private.read_barcode_assignment_v1(batch)->'history')=4;
  assert private.read_barcode_assignment_v1(batch)#>>'{counts,synced}'='1';
  assert not has_function_privilege('service_role','private.confirm_barcode_assignment_v1(uuid,uuid,jsonb)','execute');
end $$;
rollback;


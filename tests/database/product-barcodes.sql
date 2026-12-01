\set ON_ERROR_STOP on
set client_encoding = 'UTF8';
begin;
set local snake.phase2a_isolated = 'on';
\ir roy-phase-2a-sync-persistence.helpers.sql

do $$
declare
  claim jsonb;
  result jsonb;
  rid uuid;
  token uuid;
  variants jsonb;
  products jsonb;
  id1 uuid;
  id2 uuid;
  empty_variant uuid;
  batch_variant uuid;
  batch_operation uuid := gen_random_uuid();
  operation uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  first_reservation private.barcode_reservations;
  replay private.barcode_reservations;
begin
  insert into public.products(product_name, product_tags)
    select 'Earlier ' || lpad(x::text, 3, '0'), array['lagersalg'] from generate_series(1, 55) x;
  insert into public.products(product_name, active, barcode_values)
    values ('Inactive manufacturer variant', false, array['0009']) returning id into id2;
  insert into public.products(product_name) values ('Without code') returning id into empty_variant;

  claim := public.claim_shopify_catalog_run_v2(null, true);
  rid := (claim->>'runId')::uuid;
  token := (claim->>'leaseToken')::uuid;
  variants := jsonb_build_array(phase2a_test.variant(98770,98770,null) ||
    '{"barcodeCoverage":"complete","barcodeValues":["0009"," +#Ø ","\t"],"productTags":["lagersalg","b2b"]}'::jsonb);
  products := jsonb_build_array(phase2a_test.product(98770));
  set local role service_role;
  result := public.apply_shopify_catalog_metadata_page_v1(rid,token,null,0,'first',true,variants,products);
  reset role;
  select id into strict id1 from public.products where shopify_variant_id='gid://shopify/ProductVariant/98770';
  assert result->>'pagesProcessed'='1';
  assert public.set_product_preferred_barcode_v1(id1,'0009');
  assert not public.set_product_preferred_barcode_v1(id1,'0008');
  assert not public.set_product_preferred_barcode_v1(id1,' +#Ø ');

  set local role service_role;
  result := public.read_product_page_v2(barcode_query=>'0009',page_size=>1);
  reset role;
  assert result->>'total'='2' and result->>'barcodeMatches'='2' and jsonb_array_length(result->'products')=1;
  result := public.read_product_page_v2(barcode_query=>' +#Ø ');
  assert result#>>'{products,0,id}'=id1::text and result#>>'{products,0,barcode_problem}'='true';
  result := public.read_product_page_v2(barcode_filter=>'duplicate');
  assert result->>'total'='2';
  result := public.read_product_page_v2(tag_filter=>'lagersalg',page_number=>2);
  assert result->>'total'='56' and jsonb_array_length(result->'products')=6;
  result := public.read_product_page_v2(barcode_filter=>'missing',product_id=>empty_variant);
  assert result->>'total'='0' and result#>>'{summary,barcodeUnknown}'='1' and result#>>'{summary,tagsUnknown}'='1';
  result := public.read_product_page_v2(barcode_filter=>'unknown',product_id=>empty_variant);
  assert result->>'total'='1';
  update public.products set barcode_coverage='legacy', product_tags_observed=true where id=empty_variant;
  result := public.read_product_page_v2(barcode_filter=>'unknown',product_id=>empty_variant);
  assert result->>'total'='1' and result#>>'{summary,tagsUnknown}'='0';
  update public.products set barcode_coverage='complete' where id=empty_variant;
  result := public.read_product_page_v2(barcode_filter=>'missing',product_id=>empty_variant);
  assert result->>'total'='1' and result#>>'{summary,barcodeUnknown}'='0';

  begin
    perform public.apply_shopify_catalog_metadata_page_v1(rid,token,'first',1,'second',false,
      jsonb_build_array(phase2a_test.variant(98770,98770,'bad-page') || '{"barcodeCoverage":"complete","barcodeValues":[1]}'::jsonb),
      jsonb_build_array(phase2a_test.product(98770)));
    raise exception 'Expected invalid page rejection';
  exception when invalid_parameter_value then
    assert public.get_shopify_sync_run(rid)->>'cursor'='first';
  end;
  result := public.apply_shopify_catalog_metadata_page_v1(rid,token,'first',1,'second',false,
    jsonb_build_array(phase2a_test.variant(98770,98770,'updated') ||
      '{"barcodeCoverage":"complete","barcodeValues":["new-code"],"productTags":["nettsalg"]}'::jsonb),
    jsonb_build_array(phase2a_test.product(98770)));
  assert (select p.id=id1 and p.barcode_values @> array['0009',' +#Ø ','new-code'] and
    p.preferred_barcode='0009' and p.product_tags=array['nettsalg']
    from public.products p where p.shopify_variant_id='gid://shopify/ProductVariant/98770');

  begin
    perform private.reserve_product_barcode_v1(operation,empty_variant,'0009',actor);
    raise exception 'Expected collision with imported manufacturer code';
  exception when unique_violation then null; end;
  update public.products set barcode_values=array['inactive-only'] where id=id2;
  begin
    perform private.reserve_product_barcode_v1(operation,empty_variant,'inactive-only',actor);
    raise exception 'Expected collision with inactive manufacturer code';
  exception when unique_violation then null; end;
  first_reservation := private.reserve_product_barcode_v1(operation,empty_variant,'fixture-internal',actor);
  replay := private.reserve_product_barcode_v1(operation,empty_variant,'fixture-internal',actor);
  assert replay=first_reservation;
  begin
    perform private.reserve_product_barcode_v1(operation,empty_variant,'changed',actor);
    raise exception 'Expected idempotency conflict';
  exception when invalid_parameter_value then null; end;
  assert (select barcode_values='{}' from public.products where id=empty_variant);
  insert into public.products(product_name) values ('Batch fixture') returning id into batch_variant;
  begin
    perform private.reserve_product_barcode_batch_v1(jsonb_build_array(
      jsonb_build_object('operation_id',batch_operation,'product_id',batch_variant,'candidate','batch-free'),
      jsonb_build_object('operation_id',gen_random_uuid(),'product_id',empty_variant,'candidate','batch-collision')
    ), actor);
    raise exception 'Expected batch collision';
  exception when unique_violation then null; end;
  assert not exists (select from private.barcode_reservations r where r.operation_id=batch_operation);
  assert (select count(*) from private.reserve_product_barcode_batch_v1(jsonb_build_array(
    jsonb_build_object('operation_id',batch_operation,'product_id',batch_variant,'candidate','batch-free'),
    jsonb_build_object('operation_id',operation,'product_id',empty_variant,'candidate','fixture-internal')
  ),actor))=2;
  assert not has_function_privilege('anon','public.read_product_page_v2(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text)','execute');
  assert not has_function_privilege('authenticated','public.set_product_preferred_barcode_v1(uuid,text)','execute');
  assert not has_function_privilege('service_role','private.reserve_product_barcode_v1(uuid,uuid,text,uuid)','execute');
  assert not has_column_privilege('authenticated','public.products','preferred_barcode','update');
end;
$$;
select 'PASS: barcode metadata, raw lookup, pagination, tag isolation, atomicity, preference, access and reservation replay';
rollback;

-- Executed only by the fixed local runner, inside its rollback transaction.
do $$
declare s jsonb; c jsonb; busy jsonb; rid uuid; token uuid; result jsonb; stable uuid;
  stocked uuid; inv uuid; before_stock jsonb; before_history jsonb; before_products jsonb;
begin
  assert not exists(select 1 from private.sync_runs where status <> 'completed'), 'Unfinished local run; preserve it';
  insert into public.products(product_name,shopify_variant_id) values('Synthetic archived item','gid://shopify/ProductVariant/98772') returning id into stocked;
  insert into public.inventory(product_id,quantity) values(stocked,4) returning id into inv;
  insert into public.stock_movements(product_id,quantity_delta,reason) values(stocked,4,'receiving');
  select jsonb_agg(to_jsonb(i) order by id) into before_stock from public.inventory i;
  select jsonb_agg(to_jsonb(m) order by id) into before_history from public.stock_movements m;
  s:=public.get_shopify_catalog_status_v1();
  set local role service_role;
  c:=public.claim_shopify_catalog_run_v2((s#>>'{latest,runId}')::uuid,true);
  reset role;
  rid:=(c->>'runId')::uuid; token:=(c->>'leaseToken')::uuid;
  assert (c->>'acquired')::boolean;
  busy:=public.claim_shopify_catalog_run_v2(rid,false);
  assert busy->>'acquired'='false', 'Live lease prevents second worker';
  begin
    perform public.claim_shopify_catalog_run_v2(null,true);
    raise exception 'TEST stale start accepted';
  exception when raise_exception then assert sqlerrm like 'Katalogstatus er endret%'; end;
  result:=public.apply_shopify_sync_page_v2(rid,token,null,0,'first',true,
    jsonb_build_array(phase2a_test.variant(98771,98771,null)),jsonb_build_array(phase2a_test.product(98771)),90);
  select id into strict stable from public.products where shopify_variant_id='gid://shopify/ProductVariant/98771';
  perform public.pause_shopify_sync_run(rid,token,'Synthetic interruption');
  s:=public.get_shopify_catalog_status_v1();
  assert s#>>'{latest,status}'='paused' and s#>>'{latest,pagesProcessed}'='1';
  c:=public.claim_shopify_catalog_run_v2(rid,false);token:=(c->>'leaseToken')::uuid;
  assert c->>'cursor'='first';
  result:=public.apply_shopify_sync_page_v2(rid,token,'first',1,'final',false,
    jsonb_build_array(phase2a_test.variant(98771,98771,'CHANGED-SKU')),jsonb_build_array(phase2a_test.product(98771)),90);
  assert (select id=stable and sku='CHANGED-SKU' from public.products where shopify_variant_id='gid://shopify/ProductVariant/98771');
  assert (select jsonb_agg(to_jsonb(i) order by id) from public.inventory i)=before_stock, 'Pages must preserve all physical rows';
  select jsonb_agg(to_jsonb(p) order by id) into before_products from public.products p;
  begin
    perform public.complete_shopify_sync_run(rid,token);
    raise exception 'TEST expected rest-stock blocker';
  exception when raise_exception then assert sqlerrm='SHOPIFY_DEACTIVATION_BLOCKED',sqlerrm; end;
  assert (select jsonb_agg(to_jsonb(p) order by id) from public.products p)=before_products, 'Blocked finalization is atomic';
  assert public.get_shopify_sync_run(rid)->>'pagesProcessed'='2', 'Committed pages remain';
  -- Simulate an explicitly resolved dependency only in this rollback fixture.
  update public.inventory set quantity=0 where id=inv;
  result:=public.complete_shopify_sync_run(rid,token);
  assert (select not active from public.products where id=stocked), 'History alone does not block';
  assert exists(select 1 from public.inventory where id=inv and product_id=stocked), 'Never move/delete physical identities';
  assert (select jsonb_agg(to_jsonb(m) order by id) from public.stock_movements m)=before_history, 'History preserved';
  s:=public.get_shopify_catalog_status_v1();
  assert s#>>'{latest,status}'='completed' and s#>>'{lastSuccessful,runId}'=rid::text;
  result:=public.claim_shopify_catalog_run_v2(rid,false);
  assert result->>'status'='completed' and result->>'acquired'='false', 'Replay must not create a new run';
  c:=public.claim_shopify_catalog_run_v2(rid,true);
  assert c->>'runId'<>rid::text;
  perform public.fail_shopify_sync_run((c->>'runId')::uuid,(c->>'leaseToken')::uuid,'Synthetic API failure');
  s:=public.get_shopify_catalog_status_v1();
  assert s#>>'{latest,status}'='failed' and s#>>'{lastSuccessful,runId}'=rid::text;
  assert not has_function_privilege('anon','public.get_shopify_catalog_status_v1()','execute');
  assert not has_function_privilege('authenticated','public.claim_shopify_catalog_run_v2(uuid,boolean,text)','execute');
  assert has_function_privilege('service_role','public.get_shopify_catalog_status_v1()','execute');
end $$;
select 'PASS: catalog status, fenced start/resume, live lease, stable identity, completion replay and ACL';

\set ON_ERROR_STOP on
set client_encoding = 'UTF8';
begin;
do $$ begin
  if current_database() <> 'snake_phase2a_test_barcode' then raise exception 'Synthetic workspace only'; end if;
end $$;
\ir ../../supabase/migrations/20261201183000_product_workspace.sql
insert into public.products(product_name,active,product_tags,barcode_values,barcode_coverage)
select 'Page '||lpad(n::text,3,'0'),true,array['tag'],case when n=58 then array['001 +','unique-058'] else '{}'::text[] end,'complete'
from generate_series(1,58) n;
insert into public.products(product_name,active,product_tags,barcode_values,barcode_coverage)
values ('Inactive shared code',false,array['tag'],array['001 +'],'complete'),('Unknown active variant',true,'{}','{}',null);
do $$
declare r jsonb; variant uuid;
begin
  r := public.read_product_page_v3(tag_filter=>'tag',page_number=>2);
  assert r->>'total'='58' and jsonb_array_length(r->'products')=8;
  r := public.read_product_page_v3(barcode_query=>'001 +');
  assert r->>'total'='1' and r->>'barcodeMatches'='2';
  assert r#>>'{products,0,product_name}'='Page 058';
  assert r#>'{products,0,shared_barcode_values}'='["001 +"]'::jsonb;
  variant := (r#>>'{products,0,id}')::uuid;
  assert public.validate_product_label_codes_v1(jsonb_build_array(jsonb_build_object('id',variant,'code','unique-058')));
  assert not public.validate_product_label_codes_v1(jsonb_build_array(jsonb_build_object('id',variant,'code','001 +')));
  assert not public.validate_product_label_codes_v1(jsonb_build_array(jsonb_build_object('id',variant,'code','missing')));
  insert into public.products(product_name,active,barcode_values) values('New inactive conflict',false,array['unique-058']);
  assert not public.validate_product_label_codes_v1(jsonb_build_array(jsonb_build_object('id',variant,'code','unique-058')));
  delete from public.products where product_name='New inactive conflict';
  assert r#>>'{summary,total}'='59' and r#>>'{summary,barcodeUnknown}'='1';
  r := public.read_product_page_v3(barcode_query=>'001 +',include_inactive=>true);
  assert r->>'total'='2' and r#>>'{summary,total}'='59';
  r := public.read_product_page_v3(barcode_filter=>'unknown');
  assert r->>'total'='1';
  assert not has_function_privilege('anon','public.read_product_page_v3(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text,boolean)','execute');
  assert not has_function_privilege('authenticated','public.read_product_page_v3(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text,boolean)','execute');
  assert not has_function_privilege('authenticated','public.validate_product_label_codes_v1(jsonb)','execute');
  assert has_function_privilege('service_role','public.read_product_page_v3(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text,boolean)','execute');
end $$;
rollback;

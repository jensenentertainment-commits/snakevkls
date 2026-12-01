set client_encoding = 'UTF8';
set local lock_timeout = '3s';

alter table public.products
  add column barcode_values text[] not null default '{}',
  add column product_tags text[] not null default '{}',
  add column preferred_barcode text,
  add column barcode_coverage text,
  add column product_tags_observed boolean not null default false,
  add constraint product_barcode_coverage_valid check (barcode_coverage in ('legacy','complete')) not valid,
  add constraint product_preferred_barcode_member check (
    preferred_barcode is null or preferred_barcode = any(barcode_values)
  ) not valid;

-- The server RPCs use the service role with ordinary table privileges.
grant select on public.products, public.inventory, public.locations, public.zones, public.product_collections to service_role;
grant update (barcode_values, product_tags, preferred_barcode, barcode_coverage, product_tags_observed) on public.products to service_role;

create index products_barcode_values_idx on public.products using gin (barcode_values);
create index products_product_tags_idx on public.products using gin (product_tags);

-- Preserve observed raw codes, even if absent from a later source snapshot.
create function public.apply_shopify_catalog_metadata_page_v1(
  requested_run_id uuid, requested_lease_token uuid, expected_cursor text,
  expected_pages_processed integer, next_cursor text, page_has_next boolean,
  page_variants jsonb, page_products jsonb, page_lease_seconds integer default 90
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
  item jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('snake_catalog_barcode_registry', 0));
  result := public.apply_shopify_sync_page_v2(
    requested_run_id, requested_lease_token, expected_cursor, expected_pages_processed,
    next_cursor, page_has_next, page_variants, page_products, page_lease_seconds
  );
  for item in select value from jsonb_array_elements(page_variants) loop
    if coalesce(item->>'barcodeCoverage','') not in ('legacy','complete')
      or jsonb_typeof(item->'barcodeValues') is distinct from 'array'
      or jsonb_typeof(item->'productTags') is distinct from 'array'
      or exists (select from jsonb_array_elements(item->'barcodeValues') v where jsonb_typeof(v) <> 'string')
      or exists (select from jsonb_array_elements(item->'productTags') v where jsonb_typeof(v) <> 'string') then
      raise exception 'Invalid catalog metadata' using errcode = '22023';
    end if;

    update public.products p
    set barcode_coverage = case when p.barcode_coverage = 'complete' then 'complete'
                                else item->>'barcodeCoverage' end,
        barcode_values = array(
      select distinct code from unnest(p.barcode_values ||
        array(select jsonb_array_elements_text(item->'barcodeValues'))) code order by code
    )
    where p.shopify_variant_id = item->>'shopifyVariantId';

    update public.products p
    set product_tags_observed = true,
        product_tags = array(select distinct tag from jsonb_array_elements_text(item->'productTags') tag order by tag)
    where p.shopify_product_id = item->>'shopifyProductId';
  end loop;
  return result;
end;
$$;
revoke all on function public.apply_shopify_catalog_metadata_page_v1(uuid,uuid,text,integer,text,boolean,jsonb,jsonb,integer)
  from public, anon, authenticated;
grant execute on function public.apply_shopify_catalog_metadata_page_v1(uuid,uuid,text,integer,text,boolean,jsonb,jsonb,integer)
  to service_role;

create function public.set_product_preferred_barcode_v1(variant_id uuid, code text)
returns boolean language sql security invoker set search_path = '' as $$
  with changed as (
    update public.products p set preferred_barcode = code
    where p.id = variant_id and (code is null or
      (code = any(p.barcode_values) and code collate "C" ~ '^[ -~]{1,120}$' and btrim(code) <> ''))
    returning id
  )
  select exists(select from changed);
$$;
revoke all on function public.set_product_preferred_barcode_v1(uuid,text) from public, anon, authenticated;
grant execute on function public.set_product_preferred_barcode_v1(uuid,text) to service_role;

-- Internal reservation ledger. No API or grants for live allocation.
create table private.barcode_reservations (
  operation_id uuid primary key,
  product_id uuid not null unique references public.products(id),
  raw_code text not null unique,
  actor_id uuid not null,
  reserved_at timestamptz not null default clock_timestamp()
);
revoke all on private.barcode_reservations from public, anon, authenticated, service_role;

create function private.reserve_product_barcode_v1(operation uuid, variant uuid, candidate text, actor uuid)
returns private.barcode_reservations language plpgsql security invoker set search_path = '' as $$
declare
  result private.barcode_reservations;
begin
  if current_database() <> 'snake_phase2a_test_barcode' then
    raise exception 'Barcode reservation is disabled' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('snake_catalog_barcode_registry', 0));
  select * into result from private.barcode_reservations r where r.operation_id = operation;
  if found then
    if (result.product_id, result.raw_code, result.actor_id) is distinct from (variant, candidate, actor) then
      raise exception 'Barcode reservation idempotency conflict' using errcode = '22023';
    end if;
    return result;
  end if;
  if candidate is null or btrim(candidate) = '' then
    raise exception 'Empty candidate' using errcode = '22023';
  end if;
  perform 1 from public.products p where p.id = variant and p.active
    and not exists (select from unnest(p.barcode_values) code where code ~ '[^[:space:]]')
    for update;
  if not found or exists (select from public.products p where p.barcode_values @> array[candidate]) then
    raise exception 'Variant or barcode is unavailable' using errcode = '23505';
  end if;
  insert into private.barcode_reservations(operation_id, product_id, raw_code, actor_id)
  values (operation, variant, candidate, actor) returning * into result;
  return result;
end;
$$;
revoke all on function private.reserve_product_barcode_v1(uuid,uuid,text,uuid) from public, anon, authenticated, service_role;

-- Supplied candidates are format-independent. One transaction covers the entire batch.
create function private.reserve_product_barcode_batch_v1(requests jsonb, actor uuid)
returns setof private.barcode_reservations language plpgsql security invoker set search_path = '' as $$
declare
  item record;
begin
  if current_database() <> 'snake_phase2a_test_barcode' then
    raise exception 'Barcode reservation is disabled' using errcode = '42501';
  end if;
  if jsonb_typeof(requests) is distinct from 'array' or jsonb_array_length(requests) not between 1 and 500 then
    raise exception 'Invalid barcode reservation batch' using errcode = '22023';
  end if;
  if exists (
    select from jsonb_to_recordset(requests) as r(operation_id uuid, product_id uuid, candidate text)
    group by r.product_id having count(*) > 1
  ) then
    raise exception 'Duplicate variant in barcode reservation batch' using errcode = '22023';
  end if;
  for item in select * from jsonb_to_recordset(requests)
    as r(operation_id uuid, product_id uuid, candidate text) order by r.product_id
  loop
    return next private.reserve_product_barcode_v1(item.operation_id, item.product_id, item.candidate, actor);
  end loop;
end;
$$;
revoke all on function private.reserve_product_barcode_batch_v1(jsonb,uuid)
  from public, anon, authenticated, service_role;

create function public.read_product_page_v2(
  search_text text default '', status_filter text default 'all',
  zone_filter uuid default null, location_filter uuid default null,
  collection_filter text default null, sort_direction text default 'az',
  page_number integer default 1, page_size integer default 50, product_id uuid default null,
  barcode_query text default null, barcode_filter text default 'all', tag_filter text default null
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if page_number is null or page_number<1 or page_size is null or page_size<1 or page_size>100
    or sort_direction is null or sort_direction not in ('az','za')
    or status_filter is null or status_filter not in ('all','missing','zone','location','diff')
    or barcode_filter is null or barcode_filter not in ('all','present','missing','unknown','duplicate','problem')
    or length(barcode_query)>250 or length(tag_filter)>250
    or search_text is null or length(search_text)>200 then
    raise exception 'Invalid product query' using errcode='22023';
  end if;
  with base as materialized (
    select p.*,
      exists(select from unnest(p.barcode_values) code where code ~ '[^[:space:]]') as has_barcode,
      exists(select from unnest(p.barcode_values) code where code ~ '[^[:space:]]' and exists (
        select from public.products other where other.id<>p.id and other.barcode_values @> array[code]
      )) as barcode_duplicate,
      exists(select from unnest(p.barcode_values) code
        where code !~ '[^[:space:]]' or code collate "C" !~ '^[ -~]{1,120}$') as barcode_problem,
      coalesce(i.total,0) as snake_total, coalesce(i.unplaced,false) as unplaced,
      coalesce(i.has_zone,false) as has_zone, coalesce(i.has_location,false) as has_location,
      coalesce(i.rows,'[]'::jsonb) as inventory_rows,
      coalesce(c.rows,'[]'::jsonb) as collection_rows,
      lower(concat_ws(' ',p.sku,p.product_name,p.variant_name,p.vendor,p.product_type,i.words,c.words)) as words
    from public.products p
    left join lateral (
      select sum(v.quantity) as total,
        bool_or(v.quantity>0 and (l.id is null or not l.active or z.id is null or not z.active)) as unplaced,
        bool_or(z.id is not null) as has_zone, bool_or(l.id is not null) as has_location,
        string_agg(concat_ws(' ',l.code,z.code,z.name),' ') as words,
        jsonb_agg(to_jsonb(v)||jsonb_build_object('zones',to_jsonb(z),'locations',
          case when l.id is null then null else to_jsonb(l)||jsonb_build_object('zones',to_jsonb(z)) end) order by l.code nulls last,v.id) as rows
      from public.inventory v left join public.locations l on l.id=v.location_id
      left join public.zones z on z.id=coalesce(l.zone_id,v.zone_id) where v.product_id=p.id
    ) i on true
    left join lateral (
      select jsonb_agg(to_jsonb(m) order by m.title,m.id) as rows,string_agg(m.title,' ') as words
      from public.product_collections m where m.product_id=p.id
    ) c on true
    where ((product_id is null and (p.active or barcode_query is not null or barcode_filter <> 'all')) or p.id=product_id)
      and (barcode_query is null or p.barcode_values @> array[barcode_query])
  ), filtered as materialized (
    select b.* from base b where
      strpos(b.words,lower(btrim(search_text)))>0
      and (tag_filter is null or b.product_tags @> array[tag_filter])
      and case barcode_filter when 'present' then b.has_barcode when 'missing' then not b.has_barcode and b.barcode_coverage = 'complete'
        when 'unknown' then not b.has_barcode and b.barcode_coverage is distinct from 'complete'
        when 'duplicate' then b.barcode_duplicate when 'problem' then b.barcode_problem else true end
      and (collection_filter is null or exists(select 1 from public.product_collections m where m.product_id=b.id and m.title=collection_filter))
      and (zone_filter is null or exists(select 1 from public.inventory v left join public.locations l on l.id=v.location_id where v.product_id=b.id and coalesce(l.zone_id,v.zone_id)=zone_filter))
      and (location_filter is null or exists(select 1 from public.inventory v where v.product_id=b.id and v.location_id=location_filter))
      and case status_filter when 'missing' then b.unplaced when 'zone' then b.has_zone when 'location' then b.has_location
        when 'diff' then b.shopify_quantity is not null and b.shopify_quantity<>b.snake_total else true end
  ), counts as (select count(*) as total from filtered), bounds as (
    select total,least(page_number,greatest(1,ceil(total::numeric/page_size)::integer)) as page from counts
  ), paged as (
    select b.*,row_number() over(order by
      case when sort_direction='az' then lower(b.product_name) end asc,
      case when sort_direction='za' then lower(b.product_name) end desc,b.id) as ordinal
    from filtered b order by
      case when sort_direction='az' then lower(b.product_name) end asc,
      case when sort_direction='za' then lower(b.product_name) end desc,b.id
    limit page_size offset (select (page-1)::bigint*page_size from bounds)
  )
  select jsonb_build_object('products',coalesce((select jsonb_agg(
      (to_jsonb(p)-'words'-'inventory_rows'-'collection_rows'-'ordinal')||jsonb_build_object('inventory',p.inventory_rows,'product_collections',p.collection_rows) order by ordinal) from paged p),'[]'),
    'total',(select total from bounds),'page',(select page from bounds),'pageSize',page_size,
    'barcodeMatches',(select count(*) from public.products x where barcode_query is not null and x.barcode_values @> array[barcode_query]),
    'tags', coalesce((select jsonb_agg(tag order by tag) from
      (select distinct unnest(x.product_tags) as tag from public.products x) tags),'[]'),
    'summary',(select jsonb_build_object('total',count(*),'missing',count(*) filter(where unplaced),
      'barcodePresent',count(*) filter(where has_barcode),
      'barcodeMissing',count(*) filter(where not has_barcode and barcode_coverage = 'complete'),
      'barcodeUnknown',count(*) filter(where not has_barcode and barcode_coverage is distinct from 'complete'),
      'tagsUnknown',count(*) filter(where not product_tags_observed),
      'barcodeDuplicate',count(*) filter(where barcode_duplicate),
      'barcodeProblem',count(*) filter(where barcode_problem),
      'diff',count(*) filter(where shopify_quantity is not null and shopify_quantity<>snake_total)) from base),
    'collections',coalesce((select jsonb_agg(x order by x.title) from (select distinct m.title,m.handle from public.product_collections m join public.products p on p.id=m.product_id where p.active and m.title not in ('AVADA Email Marketing - Newest Products','AVADA Email Marketing - Best Sellers')) x),'[]'),
    'locations',coalesce((select jsonb_agg(to_jsonb(l) order by l.code,l.id) from public.locations l where l.active),'[]'),
    'zones',coalesce((select jsonb_agg(to_jsonb(z) order by z.code,z.id) from public.zones z where z.active),'[]')) into result;
  return result;
end; $$;
revoke all on function public.read_product_page_v2(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.read_product_page_v2(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text) to service_role;

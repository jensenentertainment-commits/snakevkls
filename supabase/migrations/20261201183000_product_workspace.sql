set client_encoding = 'UTF8';

create function public.read_product_page_v3(
  search_text text default '', status_filter text default 'all',
  zone_filter uuid default null, location_filter uuid default null,
  collection_filter text default null, sort_direction text default 'az',
  page_number integer default 1, page_size integer default 50, product_id uuid default null,
  barcode_query text default null, barcode_filter text default 'all', tag_filter text default null, include_inactive boolean default false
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
  with catalog as materialized (
    select p.*, conflicts.shared_codes as shared_barcode_values,
      exists(select from unnest(p.barcode_values) code where code ~ '[^[:space:]]') as has_barcode,
      cardinality(conflicts.shared_codes) > 0 as barcode_duplicate,
      exists(select from unnest(p.barcode_values) code
        where code !~ '[^[:space:]]' or code collate "C" !~ '^[ -~]{1,120}$') as barcode_problem
    from public.products p
    cross join lateral (
      select array(
        select distinct code
        from unnest(p.barcode_values) code
        where code ~ '[^[:space:]]' and exists (
          select from public.products other where other.id<>p.id and other.barcode_values @> array[code]
        )
        order by code
      ) as shared_codes
    ) conflicts
  ), base as (
    select p.*,
      coalesce(i.total,0) as snake_total, coalesce(i.unplaced,false) as unplaced,
      coalesce(i.has_zone,false) as has_zone, coalesce(i.has_location,false) as has_location,
      coalesce(i.rows,'[]'::jsonb) as inventory_rows,
      coalesce(c.rows,'[]'::jsonb) as collection_rows,
      lower(concat_ws(' ',p.sku,p.product_name,p.variant_name,p.vendor,p.product_type,i.words,c.words)) as words
    from catalog p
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
    where ((product_id is null and (p.active or include_inactive)) or p.id=product_id)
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
    'summary',(select jsonb_build_object('total',count(*),
      'barcodePresent',count(*) filter(where has_barcode),
      'barcodeMissing',count(*) filter(where not has_barcode and barcode_coverage = 'complete'),
      'barcodeUnknown',count(*) filter(where not has_barcode and barcode_coverage is distinct from 'complete'),
      'tagsUnknown',count(*) filter(where not product_tags_observed),
      'barcodeDuplicate',count(*) filter(where barcode_duplicate),
      'barcodeProblem',count(*) filter(where barcode_problem)) from catalog where active),
    'collections',coalesce((select jsonb_agg(x order by x.title) from (select distinct m.title,m.handle from public.product_collections m join public.products p on p.id=m.product_id where p.active and m.title not in ('AVADA Email Marketing - Newest Products','AVADA Email Marketing - Best Sellers')) x),'[]'),
    'locations',coalesce((select jsonb_agg(to_jsonb(l) order by l.code,l.id) from public.locations l where l.active),'[]'),
    'zones',coalesce((select jsonb_agg(to_jsonb(z) order by z.code,z.id) from public.zones z where z.active),'[]')) into result;
  return result;
end; $$;
revoke all on function public.read_product_page_v3(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.read_product_page_v3(text,text,uuid,uuid,text,text,integer,integer,uuid,text,text,text,boolean) to service_role;

-- Recheck the exact codes against the current register immediately before printing.
create function public.validate_product_label_codes_v1(requested jsonb)
returns boolean language sql stable security invoker set search_path='' as $$
  select count(*) between 1 and 500
    and coalesce(bool_and((
      p.id is not null and r.code = any(p.barcode_values)
      and r.code collate "C" ~ '^[ -~]{1,120}$' and btrim(r.code) <> ''
      and not exists (
        select from public.products other
        where other.id <> p.id and other.barcode_values @> array[r.code]
      )
    ) is true), false)
  from jsonb_to_recordset(requested) as r(id uuid,code text)
  left join public.products p on p.id=r.id;
$$;
revoke all on function public.validate_product_label_codes_v1(jsonb) from public, anon, authenticated;
grant execute on function public.validate_product_label_codes_v1(jsonb) to service_role;

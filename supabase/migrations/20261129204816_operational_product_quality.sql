-- V1.1 package 1. No inventory rewrite. Existing A/B placement/counting RPCs unchanged.
-- Shared movement primitive retains its signature, grants and audit logic, but rejects missing CAS.
create or replace function public.apply_stock_movement(
  requested_inventory_id uuid,
  requested_quantity_delta integer,
  requested_reason text,
  requested_note text default null,
  expected_quantity integer default null,
  requested_actor_id uuid default null,
  requested_actor_email text default null,
  requested_actor_name text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_inventory public.inventory%rowtype;
  product_name text;
  location_code text;
  next_quantity integer;
  effective_quantity_delta integer;
  movement_id uuid;
begin
  -- Legacy product withdrawals omit this precondition. Fail before locking or writing.
  if expected_quantity is null then
    raise exception 'Expected quantity required; legacy withdrawal disabled' using errcode='22023';
  end if;
  if requested_quantity_delta = 0 then
    raise exception 'Quantity delta must not be zero';
  end if;

  select * into current_inventory
  from public.inventory
  where id = requested_inventory_id
  for update;

  if not found then
    raise exception 'Inventory row not found';
  end if;

  select product.product_name into product_name
  from public.products as product
  where product.id = current_inventory.product_id;
  select location.code into location_code
  from public.locations as location
  where location.id = current_inventory.location_id;

  if expected_quantity is not null
    and current_inventory.quantity <> expected_quantity then
    raise exception 'Inventory quantity changed concurrently';
  end if;

  if current_inventory.quantity + requested_quantity_delta < 0 then
    raise exception 'Insufficient inventory';
  end if;
  effective_quantity_delta := requested_quantity_delta;
  next_quantity := current_inventory.quantity + effective_quantity_delta;

  update public.inventory
  set quantity = next_quantity,
      updated_at = now()
  where id = current_inventory.id;

  insert into public.stock_movements (
    product_id, inventory_id, quantity_delta, reason, note
  ) values (
    current_inventory.product_id, current_inventory.id,
    effective_quantity_delta, requested_reason, nullif(btrim(requested_note), '')
  ) returning id into movement_id;

  insert into public.activity_log (
    entity_type, entity_id, action, title, description, metadata,
    actor_id, actor_email, actor_name
  ) values (
    'stock_movement', movement_id, 'manual_stock_movement',
    'Lagerhendelse registrert',
    product_name || ' (' || effective_quantity_delta::text || ')',
    jsonb_build_object(
      'productId', current_inventory.product_id,
      'inventoryId', current_inventory.id,
      'locationId', current_inventory.location_id,
      'locationCode', location_code,
      'previousQuantity', current_inventory.quantity,
      'nextQuantity', next_quantity,
      'quantityDelta', effective_quantity_delta,
      'reason', requested_reason,
      'note', nullif(btrim(requested_note), '')
    ),
    requested_actor_id, requested_actor_email, requested_actor_name
  );

  return jsonb_build_object(
    'inventoryId', current_inventory.id,
    'movementId', movement_id,
    'previousQuantity', current_inventory.quantity,
    'quantityDelta', effective_quantity_delta,
    'nextQuantity', next_quantity
  );
end;
$$;


create function public.read_product_page_v1(
  search_text text default '', status_filter text default 'all',
  zone_filter uuid default null, location_filter uuid default null,
  collection_filter text default null, sort_direction text default 'az',
  page_number integer default 1, page_size integer default 50, product_id uuid default null
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if page_number is null or page_number<1 or page_size is null or page_size<1 or page_size>100
    or sort_direction is null or sort_direction not in ('az','za')
    or status_filter is null or status_filter not in ('all','missing','zone','location','diff')
    or search_text is null or length(search_text)>200 then
    raise exception 'Invalid product query' using errcode='22023';
  end if;
  with base as materialized (
    select p.*, coalesce(i.total,0) as snake_total, coalesce(i.unplaced,false) as unplaced,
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
    where (product_id is null and p.active) or p.id=product_id
  ), filtered as materialized (
    select b.* from base b where
      strpos(b.words,lower(btrim(search_text)))>0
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
    'summary',(select jsonb_build_object('total',count(*),'missing',count(*) filter(where unplaced),
      'diff',count(*) filter(where shopify_quantity is not null and shopify_quantity<>snake_total)) from base),
    'collections',coalesce((select jsonb_agg(x order by x.title) from (select distinct m.title,m.handle from public.product_collections m join public.products p on p.id=m.product_id where p.active and m.title not in ('AVADA Email Marketing - Newest Products','AVADA Email Marketing - Best Sellers')) x),'[]'),
    'locations',coalesce((select jsonb_agg(to_jsonb(l) order by l.code,l.id) from public.locations l where l.active),'[]'),
    'zones',coalesce((select jsonb_agg(to_jsonb(z) order by z.code,z.id) from public.zones z where z.active),'[]')) into result;
  return result;
end; $$;
revoke all on function public.read_product_page_v1(text,text,uuid,uuid,text,text,integer,integer,uuid) from public,anon,authenticated;
grant execute on function public.read_product_page_v1(text,text,uuid,uuid,text,text,integer,integer,uuid) to service_role;

create table public.manual_inventory_operations (
  operation_id uuid primary key, actor_id uuid not null, request jsonb not null,
  result jsonb, created_at timestamptz not null default clock_timestamp()
);
alter table public.manual_inventory_operations enable row level security;
revoke all on public.manual_inventory_operations from public,anon,authenticated;
grant select,insert,update on public.manual_inventory_operations to service_role;

create function public.withdraw_inventory_v1(
  requested_operation_id uuid, requested_product_id uuid, requested_inventory_id uuid,
  expected_location_id uuid, requested_quantity integer, requested_reason text, requested_note text,
  requested_actor_id uuid, requested_actor_email text, requested_actor_name text
) returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare payload jsonb; op public.manual_inventory_operations%rowtype;
  inv public.inventory%rowtype; outcome jsonb;
begin
  if requested_operation_id is null or requested_actor_id is null or requested_product_id is null
    or requested_inventory_id is null or expected_location_id is null or requested_quantity is null or requested_quantity<=0
    or requested_reason is null or requested_reason not in ('manual_sale','waste','internal_use','correction','other')
    or length(coalesce(requested_note,''))>2000 then raise exception 'Invalid withdrawal' using errcode='22023'; end if;
  payload:=jsonb_build_object('productId',requested_product_id,'inventoryId',requested_inventory_id,
    'locationId',expected_location_id,'quantity',requested_quantity,'reason',requested_reason,'note',nullif(btrim(requested_note),''));
  insert into public.manual_inventory_operations(operation_id,actor_id,request)
    values(requested_operation_id,requested_actor_id,payload) on conflict do nothing;
  select * into op from public.manual_inventory_operations where operation_id=requested_operation_id for update;
  if op.actor_id<>requested_actor_id or op.request<>payload then raise exception 'Operation identity conflict' using errcode='22023'; end if;
  if op.result is not null then return op.result; end if;
  -- Same product -> inventory order as placement; a concurrent movement is serialized by the row lock.
  perform id from public.products where id=requested_product_id for update;
  select * into inv from public.inventory where id=requested_inventory_id for update;
  if not found or inv.product_id<>requested_product_id or inv.location_id is distinct from expected_location_id then
    raise exception 'Inventory placement changed' using errcode='40001'; end if;
  if not exists(select 1 from public.locations where id=inv.location_id and active) then
    raise exception 'Location is not active' using errcode='22023'; end if;
  if inv.quantity<requested_quantity then raise exception 'Insufficient inventory' using errcode='22023'; end if;
  outcome:=public.apply_stock_movement(inv.id,-requested_quantity,requested_reason,requested_note,inv.quantity,
    requested_actor_id,requested_actor_email,requested_actor_name)||jsonb_build_object('operationId',requested_operation_id);
  update public.activity_log set metadata=metadata||jsonb_build_object('operationId',requested_operation_id)
    where entity_type='stock_movement' and entity_id=(outcome->>'movementId')::uuid;
  update public.manual_inventory_operations set result=outcome where operation_id=requested_operation_id;
  return outcome;
end; $$;
revoke all on function public.withdraw_inventory_v1(uuid,uuid,uuid,uuid,integer,text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.withdraw_inventory_v1(uuid,uuid,uuid,uuid,integer,text,text,uuid,text,text) to service_role;

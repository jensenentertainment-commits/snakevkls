set client_encoding = 'UTF8';

create table private.barcode_assignment_previews (
  id uuid primary key,
  actor_id uuid not null,
  plan jsonb not null,
  skipped uuid[] not null,
  created_at timestamptz not null default clock_timestamp()
);
create index barcode_assignment_previews_actor_created_idx
  on private.barcode_assignment_previews(actor_id, created_at desc);

create table private.barcode_assignment_batches (
  id uuid primary key,
  actor_id uuid not null,
  plan jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create table private.barcode_assignment_items (
  batch_id uuid not null references private.barcode_assignment_batches(id),
  product_id uuid not null references public.products(id),
  shopify_variant_id text not null,
  code text not null,
  reservation_id uuid not null unique references private.barcode_reservations(operation_id),
  state text not null default 'reserved' check (state in ('reserved','error','writing','uncertain','conflict','synced')),
  lease uuid unique,
  lease_until timestamptz,
  primary key (batch_id,product_id)
);
create table private.barcode_assignment_events (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  product_id uuid not null,
  state text not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (batch_id,product_id) references private.barcode_assignment_items(batch_id,product_id)
);
revoke all on private.barcode_assignment_previews, private.barcode_assignment_batches, private.barcode_assignment_items, private.barcode_assignment_events
  from public, anon, authenticated, service_role;

create function private.guard_barcode_assignment_v1() returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if current_database() <> 'snake_phase2a_test_barcode' then
    raise exception 'Barcode assignment is disabled' using errcode='42501';
  end if;
end $$;

create function private.confirm_barcode_assignment_v1(batch uuid, actor uuid, items jsonb) returns void
language plpgsql security invoker set search_path='' as $$
declare prior private.barcode_assignment_batches; item record; reserved uuid; last_code text;
begin
  perform private.guard_barcode_assignment_v1();
  perform pg_advisory_xact_lock(hashtextextended('snake_catalog_barcode_registry',0));
  select * into prior from private.barcode_assignment_batches b where b.id=batch;
  if found then
    if (prior.actor_id,prior.plan) is distinct from (actor,items) then
      raise exception 'Assignment operation replay differs' using errcode='22023';
    end if;
    return;
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 5000 then
    raise exception 'Invalid assignment plan' using errcode='22023';
  end if;
  select max(code collate "C") into last_code
  from (
    select upper(btrim(r.raw_code)) as code from private.barcode_reservations r
    union all
    select upper(btrim(v.code)) from public.products p cross join lateral unnest(p.barcode_values) v(code)
  ) registry where code ~ '^VK[0-9]{6}$';
  if exists (
    select from jsonb_to_recordset(items) as i(code text)
    where i.code is null or i.code !~ '^VK[0-9]{6}$' or i.code = 'VK000000'
       or i.code collate "C" <= last_code collate "C"
  ) then raise exception 'Invalid or stale internal barcode series preview' using errcode='22023'; end if;
  insert into private.barcode_assignment_batches(id,actor_id,plan) values(batch,actor,items);
  for item in select * from jsonb_to_recordset(items) as i("productId" uuid,"shopifyVariantId" text,code text)
    order by i."productId"
  loop
    perform from public.products p where p.id=item."productId" and p.active
      and p.shopify_variant_id=item."shopifyVariantId" and p.barcode_coverage='complete' and cardinality(p.barcode_values)=0
      for update;
    if not found then raise exception 'Assignment target is unavailable' using errcode='23505'; end if;
    reserved := gen_random_uuid();
    perform private.reserve_product_barcode_v1(reserved,item."productId",item.code,actor);
    insert into private.barcode_assignment_items(batch_id,product_id,shopify_variant_id,code,reservation_id)
      values(batch,item."productId",item."shopifyVariantId",item.code,reserved);
    insert into private.barcode_assignment_events(batch_id,product_id,state) values(batch,item."productId",'reserved');
  end loop;
end $$;

create function private.claim_barcode_assignment_v1(batch uuid, variant uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result private.barcode_assignment_items;
begin
  perform private.guard_barcode_assignment_v1();
  update private.barcode_assignment_items i
  set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes'
  where i.batch_id=batch and i.product_id=variant and i.state in ('reserved','error','writing','uncertain')
    and (i.lease_until is null or i.lease_until<=clock_timestamp())
  returning * into result;
  if not found then
    select * into result from private.barcode_assignment_items i
    where i.batch_id=batch and i.product_id=variant and i.state in ('synced','conflict');
    if not found then return null; end if;
  end if;
  return jsonb_build_object('lease',result.lease,'state',result.state,'item',
    jsonb_build_object('productId',result.product_id,'shopifyVariantId',result.shopify_variant_id,'code',result.code));
end $$;

create function private.record_barcode_assignment_v1(token uuid, next_state text, observed text[] default null) returns void
language plpgsql security invoker set search_path='' as $$
declare item private.barcode_assignment_items;
begin
  perform private.guard_barcode_assignment_v1();
  select * into item from private.barcode_assignment_items i
  where i.lease=token and i.lease_until>clock_timestamp() for update;
  if not found then raise exception 'Assignment lease expired' using errcode='40001'; end if;
  if not coalesce(case when item.state in ('reserved','error') then next_state in ('error','writing','conflict')
    when item.state='writing' then next_state in ('error','conflict','uncertain','synced')
    when item.state='uncertain' then next_state in ('conflict','uncertain','synced') else false end,false)
  then raise exception 'Invalid assignment transition' using errcode='22023'; end if;
  if next_state='synced' then
    if not coalesce(item.code=any(observed),false) or array_position(observed,null::text) is not null then
      raise exception 'Confirmed Shopify list lacks reserved code' using errcode='22023';
    end if;
    update public.products p
    set barcode_values=array(select distinct v from unnest(p.barcode_values||observed) v order by v),
        barcode_coverage='complete'
    where p.id=item.product_id and p.shopify_variant_id=item.shopify_variant_id;
    if not found then raise exception 'Assignment identity changed' using errcode='40001'; end if;
  end if;
  update private.barcode_assignment_items i set state=next_state,
    lease=case when next_state='writing' then token else null end,
    lease_until=case when next_state='writing' then clock_timestamp()+interval '2 minutes' else null end
  where i.batch_id=item.batch_id and i.product_id=item.product_id;
  insert into private.barcode_assignment_events(batch_id,product_id,state)
    values(item.batch_id,item.product_id,next_state);
end $$;

revoke all on function private.guard_barcode_assignment_v1(),
  private.confirm_barcode_assignment_v1(uuid,uuid,jsonb), private.claim_barcode_assignment_v1(uuid,uuid),
  private.record_barcode_assignment_v1(uuid,text,text[]) from public, anon, authenticated, service_role;

create function private.read_barcode_assignment_v1(batch uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  perform private.guard_barcode_assignment_v1();
  select jsonb_build_object('batchId',b.id,'actorId',b.actor_id,'createdAt',b.created_at,
    'counts',(
      select coalesce(jsonb_object_agg(s.state,s.amount),'{}'::jsonb) from (
        select i.state,count(*) as amount from private.barcode_assignment_items i where i.batch_id=b.id group by i.state
      ) s
    ),'history',(
      select coalesce(jsonb_agg(jsonb_build_object('productId',e.product_id,'state',e.state,'at',e.created_at)
        order by e.created_at,e.id),'[]'::jsonb)
      from private.barcode_assignment_events e where e.batch_id=b.id
    )) into result
  from private.barcode_assignment_batches b where b.id=batch;
  return result;
end $$;
revoke all on function private.read_barcode_assignment_v1(uuid) from public, anon, authenticated, service_role;

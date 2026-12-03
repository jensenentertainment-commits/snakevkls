set client_encoding to 'UTF8';

create table private.user_permissions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  permission text not null check (permission in ('products.register','products.cost.read','products.cost.write')),
  primary key (user_id, permission)
);

create table private.user_permission_events (
  id bigint generated always as identity primary key,
  actor_id uuid not null,
  user_id uuid not null,
  permission text not null,
  granted boolean not null,
  changed_at timestamptz not null default clock_timestamp()
);

alter table private.user_permissions enable row level security;
alter table private.user_permission_events enable row level security;
revoke all on private.user_permissions, private.user_permission_events from public, anon, authenticated, service_role;
revoke all on sequence private.user_permission_events_id_seq from public, anon, authenticated, service_role;

create function private.role_permissions_v1(profile_role text) returns text[]
language sql immutable security invoker set search_path = '' as $$
  select case profile_role
    when 'admin' then array['products.register','products.cost.read','products.cost.write']
    when 'warehouse' then array['products.register']
    else array[]::text[] end;
$$;

create function private.effective_permissions_v1(subject uuid) returns text[]
language sql stable security invoker set search_path = '' as $$
  select coalesce(array(
    select distinct permission
      from public.profiles p
      cross join lateral unnest(private.role_permissions_v1(p.role) ||
        array(select g.permission from private.user_permissions g where g.user_id=p.id)) as permission
      where p.id=subject and p.active
      order by permission
  ), array[]::text[]);
$$;

create function public.my_permissions_v1() returns text[]
language sql stable security definer set search_path = '' as $$
  select private.effective_permissions_v1(auth.uid());
$$;

create function private.require_permissions_admin_v1() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select from public.profiles where id=auth.uid() and active and role='admin' for share) then
    raise exception 'Permission administration requires an active administrator' using errcode='42501';
  end if;
end;
$$;

create function public.user_permissions_admin_v1(subject uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare target public.profiles%rowtype;
begin
  perform private.require_permissions_admin_v1();
  select * into strict target from public.profiles where id=subject;
  return jsonb_build_object(
    'inherited', private.role_permissions_v1(target.role),
    'effective', private.effective_permissions_v1(subject),
    'individual', array(select permission from private.user_permissions where user_id=subject order by permission),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.id desc) from (
      select l.id, l.permission, l.granted, l.changed_at, l.actor_id, p.display_name as actor_name
      from private.user_permission_events l left join public.profiles p on p.id=l.actor_id
      where l.user_id=subject order by l.id desc limit 20
    ) e), '[]'::jsonb));
end;
$$;

create function public.set_user_permissions_admin_v1(subject uuid, desired text[], expected text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare current_permissions text[];
begin
  if subject is null or desired is null or expected is null or cardinality(desired)>3
    or exists (select from unnest(desired) k where k is null or k not in
      ('products.register','products.cost.read','products.cost.write'))
    or ('products.cost.write'=any(desired) and not 'products.cost.read'=any(desired)) then
    raise exception 'Invalid permission selection' using errcode='22023';
  end if;
  -- Serialize administrative writes and compare against the state displayed to the operator.
  perform pg_advisory_xact_lock(hashtextextended('snake_user_permissions_admin', 0));
  perform private.require_permissions_admin_v1();
  perform 1 from public.profiles where id=subject for key share;
  if not found then raise exception 'Unknown user' using errcode='P0002'; end if;
  select array(select permission from private.user_permissions where user_id=subject order by permission)
    into current_permissions;
  if not (current_permissions @> expected and current_permissions <@ expected) then
    raise exception 'Permissions changed' using errcode='40001';
  end if;
  with removed as (
    delete from private.user_permissions where user_id=subject and not (permission=any(desired))
    returning permission
  ), added as (
    insert into private.user_permissions(user_id, permission) select subject,k from unnest(desired) k
    on conflict do nothing returning permission
  )
  insert into private.user_permission_events(actor_id,user_id,permission,granted)
    select auth.uid(),subject,permission,false from removed
    union all select auth.uid(),subject,permission,true from added;
  return public.user_permissions_admin_v1(subject);
end;
$$;

revoke all on function private.role_permissions_v1(text), private.effective_permissions_v1(uuid),
  private.require_permissions_admin_v1(), public.my_permissions_v1(), public.user_permissions_admin_v1(uuid),
  public.set_user_permissions_admin_v1(uuid,text[],text[]) from public, anon, authenticated, service_role;
grant execute on function public.my_permissions_v1(), public.user_permissions_admin_v1(uuid),
  public.set_user_permissions_admin_v1(uuid,text[],text[]) to authenticated;

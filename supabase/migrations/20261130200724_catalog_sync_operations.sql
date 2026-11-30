-- Additive admin controls. Existing writer, identity, locks and reconciliation
-- remain unchanged. Private run metadata is read only through service-role RPCs.
create function public.get_shopify_catalog_status_v1()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'latest', (select public.get_shopify_sync_run(r.id) from private.sync_runs r
      order by (r.status<>'completed') desc, r.started_at desc, r.id limit 1),
    'lastSuccessful', (select public.get_shopify_sync_run(r.id)
      from private.sync_runs r where r.status='completed'
      order by r.completed_at desc, r.id limit 1),
    'protected', exists(select 1 from private.shopify_backfill_operations o
      join private.sync_runs r on r.id=o.run_id where r.status<>'completed'),
    'serverNow', statement_timestamp()
  );
$$;

-- Bind the manual action to the run the admin actually saw. A delayed/replayed
-- request cannot silently create another run after completion or resume another.
create function public.claim_shopify_catalog_run_v2(
  expected_run_id uuid, start_new boolean, requested_actor_email text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r private.sync_runs%rowtype;
begin
  if start_new is null then raise exception 'Missing catalog action'; end if;
  perform pg_advisory_xact_lock(hashtextextended('snake_shopify_sync', 0));
  select * into r from private.sync_runs
    order by (status<>'completed') desc, started_at desc, id limit 1 for update;
  if r.id is distinct from expected_run_id then
    raise exception 'Katalogstatus er endret. Oppdater status før neste handling.';
  end if;
  if start_new then
    if r.id is not null and r.status <> 'completed' then
      raise exception 'En uferdig katalogsynkronisering må gjenopptas.';
    end if;
  else
    if r.id is null then raise exception 'Ingen kjøring å gjenoppta'; end if;
    if r.status='completed' then
      return public.get_shopify_sync_run(r.id) || jsonb_build_object('acquired',false);
    end if;
  end if;
  return public.claim_shopify_sync_run('manual', requested_actor_email, 90);
end;
$$;

revoke all on function public.get_shopify_catalog_status_v1() from public, anon, authenticated;
revoke all on function public.claim_shopify_catalog_run_v2(uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.get_shopify_catalog_status_v1() to service_role;
grant execute on function public.claim_shopify_catalog_run_v2(uuid,boolean,text) to service_role;

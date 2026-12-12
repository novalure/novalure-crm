-- DRAFT ONLY. Private guard for the shared credential path. TRUE means
-- blocked, including missing/mismatched Connection; FALSE means no open
-- attempt was visible while the Booking locks are held. It does not
-- authenticate a cookie or itself perform or authorize a provider request.
-- Every actual refresh/booking/disconnect path must use the same transaction
-- and lock protocol before this can be considered an effective gate. Call it
-- BEFORE taking the Connection row lock; reversing the order can deadlock
-- against Start, which takes the Booking advisory locks first.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regclass('public.crm_secretariat_booking_refresh_attempts') is null then
  raise exception 'BOOKING_REFRESH_OPEN_GATE_INSTALLER_DENIED' using errcode='42501';end if;
 if exists (
    select 1 from unnest(array['attempts']) required(name)
    left join pg_class c on c.oid=to_regclass('public.crm_secretariat_booking_refresh_'||required.name)
    where c.oid is null or c.relkind<>'r' or c.relowner<>current_user::regrole
      or not c.relrowsecurity or not c.relforcerowsecurity
      or not exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and k.convalidated)
      or exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
      or exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attacl is not null)
      or (select count(*) from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal and t.tgenabled='A')<>2
  )
  or to_regprocedure('public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text)') is null then
  raise exception 'BOOKING_REFRESH_OPEN_GATE_NOT_QUALIFIED' using errcode='42501';
 end if;
end $guard$;
create function public.crm_booking_refresh_open_gate(p_workspace uuid,p_actor uuid,p_connection uuid,p_revision bigint)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
  or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  or p_actor is null or p_connection is null or p_revision is null or p_revision<1
  or p_workspace::text is distinct from current_setting('app.tenant_id',true)
  or p_actor::text is distinct from current_setting('app.actor_id',true) then return true;end if;
 -- Matches bookingResourceLock and the Start key lock. Locks are held until
 -- this transaction ends, including any subsequently authorized operation.
 perform pg_advisory_xact_lock_shared(hashtextextended('booking-workspace:'||p_workspace::text,0));
 perform pg_advisory_xact_lock(hashtextextended('booking:'||p_workspace::text||':'||p_actor::text,0));
 perform set_config('app.booking_reconnect_connection_id',p_connection::text,true);
 perform set_config('app.booking_reconnect_expected_revision',p_revision::text,true);
 perform c.id from public.booking_calendar_connections c where c.id=p_connection and c.workspace_id=p_workspace
  and c.user_id=p_actor and c.provider='microsoft' and c.revision=p_revision for share of c;
 if not found then return true;end if;
 return exists(select 1 from public.crm_secretariat_booking_refresh_attempts a
  where a.connection_id=p_connection and a.phase in('PENDING','REVIEW'));
end $fn$;
revoke all on function public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_OPEN_GATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- A FALSE is not an authenticated user, a durable commit acknowledgement, an
-- OIDC proof, or a provider fence. No legacy path is connected by this draft.

-- DRAFT ONLY. Append-only receipt tombstones invalidate a previous attested
-- Connection state. An actual account/calendar identity change additionally
-- revokes old identities. Neither is a general log of every change or proof
-- that an external provider action was prevented. No runtime EXECUTE.
do $guard$
declare owner_id oid:=current_user::regrole; table_owner oid:=session_user::regrole;
begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where oid=owner_id and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass
    and relowner=table_owner and relrowsecurity and relforcerowsecurity)
  or exists(select 1 from pg_auth_members where member=owner_id)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,table_owner) and not r.rolsuper
    and (pg_has_role(r.oid,owner_id,'MEMBER') or pg_has_role(r.oid,table_owner,'MEMBER'))) then
  raise exception 'BOOKING_RECONNECT_INVALIDATOR_INSTALLER_DENIED' using errcode='42501';end if;
 -- Registry owners, immutable triggers, membership/ACL and execution role
 -- settings require independent target qualification before installation.
 raise exception 'BOOKING_RECONNECT_INVALIDATOR_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_reconnect_invalidate_connection() returns trigger
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare identity_changed boolean;
begin
 if tg_relid is distinct from 'public.booking_calendar_connections'::regclass
   or tg_op not in('UPDATE','DELETE') then raise exception 'BOOKING_RECONNECT_INVALIDATOR_DENIED' using errcode='42501';end if;
 if old.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid then
  insert into public.crm_secretariat_booking_microsoft_attestation_revocations(attestation_id)
   select a.id from public.crm_secretariat_booking_microsoft_attestations a
    join public.crm_secretariat_booking_microsoft_identities i on i.id=a.identity_id
    where i.workspace_id=old.workspace_id and i.organizer_id=old.user_id and i.connection_id=old.id
      and not exists(select 1 from public.crm_secretariat_booking_microsoft_attestation_revocations r where r.attestation_id=a.id)
   on conflict(attestation_id) do nothing;
  if tg_op='DELETE' then identity_changed:=true;
  else identity_changed:=row(old.id,old.workspace_id,old.user_id,old.provider,old.account_id,old.write_calendar_id)
    is distinct from row(new.id,new.workspace_id,new.user_id,new.provider,new.account_id,new.write_calendar_id);end if;
  if identity_changed then
   insert into public.crm_secretariat_booking_microsoft_identity_revocations(identity_id)
    select i.id from public.crm_secretariat_booking_microsoft_identities i
     where i.workspace_id=old.workspace_id and i.organizer_id=old.user_id and i.connection_id=old.id
       and not exists(select 1 from public.crm_secretariat_booking_microsoft_identity_revocations r where r.identity_id=i.id)
    on conflict(identity_id) do nothing;
  end if;
 end if;
 return null;
end $fn$;
revoke all on function public.crm_booking_reconnect_invalidate_connection() from public,novalure_app,novalure_tenant_app,crm_booking_reconnect_writer_owner;
do $acl$
declare target oid:='public.crm_booking_reconnect_invalidate_connection()'::regprocedure; table_owner oid:=session_user::regrole;
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_reconnect_invalidate_connection() from novalure_secretariat_booking_executor';
 end if;
 execute format('grant execute on function public.crm_booking_reconnect_invalidate_connection() to %I',session_user);
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid=target and a.grantee not in(f.proowner,table_owner))
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,table_owner) and not r.rolsuper
   and has_function_privilege(r.oid,target,'EXECUTE')) then
  raise exception 'BOOKING_RECONNECT_INVALIDATOR_ACL_DENIED' using errcode='42501';end if;
end $acl$;

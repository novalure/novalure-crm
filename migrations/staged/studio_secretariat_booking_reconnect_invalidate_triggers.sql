-- DRAFT ONLY. Original Connection-table-owner phase. Receipt tombstones are
-- not a full log of all changes. FK/delete/purge compatibility is unproved;
-- this stage and its dependencies remain deliberately un-installable.
do $guard$
declare own oid:=current_user::regrole; identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
 target oid:=to_regprocedure('public.crm_booking_reconnect_invalidate_connection()');
begin
 if current_user<>session_user or identity_owner is null or target is null
  or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass
   and relowner=own and relrowsecurity and relforcerowsecurity)
  or exists(select 1 from pg_roles r where r.oid not in(own,identity_owner) and not r.rolsuper
   and (pg_has_role(r.oid,own,'MEMBER') or pg_has_role(r.oid,identity_owner,'MEMBER')))
  or not exists(select 1 from pg_proc f join pg_language l on l.oid=f.prolang where f.oid=target
   and f.proowner=identity_owner and f.prosecdef and not f.proisstrict and f.provolatile='v' and f.proparallel='u'
   and f.prorettype='trigger'::regtype and f.pronargs=0 and f.pronargdefaults=0 and f.provariadic=0
   and l.lanname='plpgsql' and f.proconfig=array['search_path=pg_catalog, public']::text[]
   and has_function_privilege(own,f.oid,'EXECUTE')
   and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')
    ='0f0f872024f950b0741d42c0522fbd9875d96751e91daa9d58c6c033d9fbdd1a')
  or exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
   where f.oid=target and a.grantee not in(f.proowner,own))
  or exists(select 1 from pg_roles r where r.oid not in(own,identity_owner) and not r.rolsuper
   and has_function_privilege(r.oid,target,'EXECUTE'))
  or exists(select 1 from pg_trigger where tgrelid='public.booking_calendar_connections'::regclass
   and tgname in('booking_reconnect_invalidate_update','booking_reconnect_invalidate_delete')) then
  raise exception 'BOOKING_RECONNECT_INVALIDATOR_TRIGGER_PROFILE_DENIED' using errcode='42501';end if;
 -- Existing trigger effects, role/DDL privileges and administrative purge
 -- paths must be independently qualified before target installation.
 raise exception 'BOOKING_RECONNECT_INVALIDATOR_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create trigger booking_reconnect_invalidate_update after update on public.booking_calendar_connections
 for each row when (old.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and
  row(old.id,old.workspace_id,old.user_id,old.provider,old.status,old.account_id,old.account_label,old.encrypted_tokens,
   old.expires_at,old.scopes,old.calendars,old.write_calendar_id,old.conflict_calendar_ids,old.error_code,old.revision)
  is distinct from
  row(new.id,new.workspace_id,new.user_id,new.provider,new.status,new.account_id,new.account_label,new.encrypted_tokens,
   new.expires_at,new.scopes,new.calendars,new.write_calendar_id,new.conflict_calendar_ids,new.error_code,new.revision))
 execute function public.crm_booking_reconnect_invalidate_connection();
create trigger booking_reconnect_invalidate_delete after delete on public.booking_calendar_connections
 for each row when (old.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid)
 execute function public.crm_booking_reconnect_invalidate_connection();
alter table public.booking_calendar_connections enable always trigger booking_reconnect_invalidate_update;
alter table public.booking_calendar_connections enable always trigger booking_reconnect_invalidate_delete;

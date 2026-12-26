-- DRAFT ONLY. The original workspace_users owner returns only an exact-name
-- comparison after validating the personal Owner and scoped grant. The gate
-- fails if table RLS is enabled, and holds the exact Organizer row locked.
do $guard$
declare owner_id oid:=current_user::regrole; meta oid:=to_regrole('crm_website_sales_metadata_owner');
begin
 if current_user<>session_user or meta is null or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_catalog.pg_class where oid='public.workspace_users'::regclass and relowner=owner_id and not relrowsecurity and not relforcerowsecurity)
   or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(owner_id,meta) and not r.rolsuper and pg_has_role(r.oid,owner_id,'MEMBER'))
   or not exists(select 1 from pg_catalog.pg_proc f where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text)')
     and f.proowner=meta and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
     and f.prorettype='boolean'::regtype and f.pronargs=6 and f.proconfig=ARRAY['search_path=pg_catalog, public']
     and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql') and has_function_privilege(owner_id,f.oid,'EXECUTE')
     and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='aec5e80fb3e51addc93cb0685f324664c72e43c5bc537b50e3902363997e8904'
     and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,owner_id))) then
  raise exception 'SECRETARIAT_OWNER_ORGANIZER_GATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_organizer_gate(p_grant uuid,p_owner uuid,p_identity uuid,p_session uuid,p_organizer uuid,p_name text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare scope oid:=to_regprocedure('public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text)');
begin
 if session_user<>'novalure_app' or scope is null or not exists(select 1 from pg_catalog.pg_proc f where f.oid=scope
   and f.proowner=to_regrole('crm_website_sales_metadata_owner') and f.prosecdef and not f.proleakproof
   and f.provolatile='v' and f.proparallel='u' and f.prorettype='boolean'::regtype and f.pronargs=6
   and f.proconfig=ARRAY['search_path=pg_catalog, public'] and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
   and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='aec5e80fb3e51addc93cb0685f324664c72e43c5bc537b50e3902363997e8904'
   and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole)))
   or public.crm_secretariat_booking_owner_organizer_scope(p_grant,p_owner,p_identity,p_session,p_organizer,p_name) is not true then return false;end if;
 lock table public.workspace_users in access share mode;
 if not exists(select 1 from pg_catalog.pg_class where oid='public.workspace_users'::regclass and relowner=current_user::regrole
   and not relrowsecurity and not relforcerowsecurity) then return false;end if;
 perform 1 from public.workspace_users where workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and id=p_organizer and name=p_name and status='active' for share;
 if not found or public.crm_secretariat_booking_owner_organizer_scope(p_grant,p_owner,p_identity,p_session,p_organizer,p_name) is not true then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text) to crm_website_sales_metadata_owner;
 if exists(select 1 from pg_catalog.pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure
    and a.grantee not in(f.proowner,to_regrole('crm_website_sales_metadata_owner')))
  or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(current_user::regrole,to_regrole('crm_website_sales_metadata_owner'))
    and not r.rolsuper and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_ORGANIZER_GATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

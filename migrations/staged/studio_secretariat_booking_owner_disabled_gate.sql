-- DRAFT ONLY. The original owner can bypass RLS; this Boolean gate refuses
-- to run if RLS is enabled and reads only the authenticated Owner identity.
do $guard$
declare owner_id oid:=current_user::regrole; identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
begin
 if current_user<>session_user or identity_owner is null or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_catalog.pg_class where oid='public.auth_identities'::regclass and relowner=owner_id and not relrowsecurity and not relforcerowsecurity)
   or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(owner_id,identity_owner) and not r.rolsuper and pg_has_role(r.oid,owner_id,'MEMBER'))
   or not exists(select 1 from pg_catalog.pg_proc f where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_identity_scope(uuid,uuid,uuid,uuid)')
     and f.proowner=identity_owner and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
     and f.prorettype='boolean'::regtype and f.pronargs=4 and f.proconfig=ARRAY['search_path=pg_catalog, public']
     and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql') and has_function_privilege(owner_id,f.oid,'EXECUTE')
     and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='43d7c683ca74ef515d88e1523dab383d41b506eb175d80cda6cc77b1a2a1875a'
     and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,owner_id))) then
  raise exception 'SECRETARIAT_OWNER_DISABLED_GATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_disabled_gate(p_workspace uuid,p_owner uuid,p_identity uuid,p_session uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare scope oid:=to_regprocedure('public.crm_secretariat_booking_owner_identity_scope(uuid,uuid,uuid,uuid)');
begin
 if session_user<>'novalure_app' or scope is null or not exists(select 1 from pg_catalog.pg_proc f where f.oid=scope
   and f.proowner=to_regrole('crm_website_sales_service_identity_owner') and f.prosecdef and not f.proleakproof
   and f.provolatile='v' and f.proparallel='u' and f.prorettype='boolean'::regtype and f.pronargs=4
   and f.proconfig=ARRAY['search_path=pg_catalog, public'] and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
   and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='43d7c683ca74ef515d88e1523dab383d41b506eb175d80cda6cc77b1a2a1875a'
   and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole)))
   or public.crm_secretariat_booking_owner_identity_scope(p_workspace,p_owner,p_identity,p_session) is not true then return false;end if;
 lock table public.auth_identities in access share mode;
 if not exists(select 1 from pg_catalog.pg_class where oid='public.auth_identities'::regclass and relowner=current_user::regrole
   and not relrowsecurity and not relforcerowsecurity) then return false;end if;
 perform 1 from public.auth_identities where id=p_identity and disabled_at is null for share;
 if not found or public.crm_secretariat_booking_owner_identity_scope(p_workspace,p_owner,p_identity,p_session) is not true then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid) to crm_website_sales_service_identity_owner;
 if exists(select 1 from pg_catalog.pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid)'::regprocedure
    and a.grantee not in(f.proowner,to_regrole('crm_website_sales_service_identity_owner')))
  or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(current_user::regrole,to_regrole('crm_website_sales_service_identity_owner'))
    and not r.rolsuper and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_DISABLED_GATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

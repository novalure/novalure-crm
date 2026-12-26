-- DRAFT ONLY. Protected metadata wrapper for the new original-owner gate.
-- No direct runtime EXECUTE, role/owner mutation or booking effect. Function
-- provenance checks rely on the operator/DDL boundary, not on immutable code.
do $guard$
declare meta oid:=to_regrole(current_user); gate oid:=to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)');
  scope oid:=to_regprocedure('public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)'); own oid;
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE') or gate is null or scope is null
 then raise exception 'SECRETARIAT_ORGANIZER_INSTALLER_REQUIRED' using errcode='42501';end if;
 select relowner into own from pg_class where oid='public.workspace_users'::regclass;
 if own is null or exists(select 1 from pg_class where oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
    'public.workspace_module_settings'::regclass) and (relowner<>own or relrowsecurity or relforcerowsecurity))
   or not exists(select 1 from pg_proc p where p.oid=gate and p.proowner=own and p.prosecdef and not p.proretset
     and p.prorettype='boolean'::regtype and p.proconfig=array['search_path=pg_catalog, public'] and p.prolang=(select oid from pg_language where lanname='plpgsql')
     and p.prokind='f' and p.provolatile='v' and p.proparallel='u' and not p.proleakproof and not p.proisstrict
     and encode(public.digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='4ddb1224b35cedef33eb5fe3ac9d64d5a5ef1a37f0e81c75c831eb917bdc3217'
     and has_function_privilege(meta,p.oid,'EXECUTE'))
   or not exists(select 1 from pg_proc p where p.oid=scope and p.proowner=meta and p.prosecdef and not p.proretset
     and p.prorettype='boolean'::regtype and p.proconfig=array['search_path=pg_catalog, public'] and p.prolang=(select oid from pg_language where lanname='plpgsql')
     and p.prokind='f' and p.provolatile='v' and p.proparallel='u' and not p.proleakproof and not p.proisstrict
     and encode(public.digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='f51bb15727bb28008492d0f2b432411dcc9782fdda0d2830935655ed3c2d955e')
 then raise exception 'SECRETARIAT_ORGANIZER_GATE_PROFILE_DENIED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_organizer(p_principal uuid,p_grant uuid,p_hash text) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; own oid; meta oid:=to_regrole(current_user);
  gate oid:=to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)');
  scope oid:=to_regprocedure('public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)');
begin
 if session_user<>'novalure_secretariat_booking_executor' or gate is null or scope is null
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return false;end if;
 select relowner into own from pg_catalog.pg_class where oid='public.workspace_users'::regclass;
 if own is null or to_regrole('novalure_secretariat_booking_executor') is null
   or pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,own,'MEMBER')
   or pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER')
   or exists(select 1 from pg_catalog.pg_class where oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
     'public.workspace_module_settings'::regclass) and (relowner<>own or relrowsecurity or relforcerowsecurity))
   or not exists(select 1 from pg_catalog.pg_proc p where p.oid=gate and p.proowner=own and p.prosecdef and not p.proretset
     and p.prorettype='boolean'::regtype and p.proconfig=array['search_path=pg_catalog, public'] and p.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
     and p.prokind='f' and p.provolatile='v' and p.proparallel='u' and not p.proleakproof and not p.proisstrict
     and encode(public.digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='4ddb1224b35cedef33eb5fe3ac9d64d5a5ef1a37f0e81c75c831eb917bdc3217'
     and has_function_privilege(meta,p.oid,'EXECUTE'))
   or exists(select 1 from pg_catalog.pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     where p.oid=gate and a.privilege_type='EXECUTE' and a.grantee not in (own,meta))
   or not exists(select 1 from pg_catalog.pg_proc p where p.oid=scope and p.proowner=meta and p.prosecdef and not p.proretset
     and p.prorettype='boolean'::regtype and p.proconfig=array['search_path=pg_catalog, public'] and p.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
     and p.prokind='f' and p.provolatile='v' and p.proparallel='u' and not p.proleakproof and not p.proisstrict
     and encode(public.digest(convert_to(btrim(regexp_replace(p.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='f51bb15727bb28008492d0f2b432411dcc9782fdda0d2830935655ed3c2d955e')
   or exists(select 1 from pg_catalog.pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     where p.oid=scope and a.privilege_type='EXECUTE' and a.grantee not in (own,meta)) then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant and principal_id=p_principal for share;
 if not found or public.crm_secretariat_booking_organizer_gate(p_principal,p_grant,p_hash,g.organizer_id) is not true
   or g.expires_at<=clock_timestamp() or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or g.expires_at<=clock_timestamp() then return false;end if;
 return true;
exception when insufficient_privilege then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_organizer(uuid,uuid,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_organizer(uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner) then
   raise exception 'SECRETARIAT_ORGANIZER_WRAPPER_ACL_DENIED' using errcode='42501';end if;
end $acl$;

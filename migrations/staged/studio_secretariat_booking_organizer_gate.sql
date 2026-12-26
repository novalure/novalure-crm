-- DRAFT ONLY. Original table-owner phase. The owner may have BYPASSRLS; this
-- function does not claim otherwise. It is safe only with the exact protected
-- scope function, locked target rows, verified new-function ACL and reviewed
-- original owner. No existing function/owner/ACL is altered by this file.
do $guard$
declare rel text; own oid:=to_regrole(current_user); meta oid:=to_regrole('crm_website_sales_metadata_owner');
  scope oid:=to_regprocedure('public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)');
begin
 if current_user<>session_user or meta is null or scope is null or current_user='crm_website_sales_metadata_owner'
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or pg_has_role(to_regrole('novalure_app')::oid,own,'MEMBER')
   or pg_has_role(to_regrole('novalure_tenant_app')::oid,own,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,own,'MEMBER'),false)
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER')
   or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or pg_has_role(meta,own,'MEMBER')
   or not exists(select 1 from pg_catalog.pg_proc p where p.oid=scope and p.proowner=meta and p.prosecdef
     and p.proconfig=array['search_path=pg_catalog, public'] and has_function_privilege(own,p.oid,'EXECUTE'))
 then raise exception 'SECRETARIAT_ORGANIZER_GATE_INSTALLER_REQUIRED' using errcode='42501';end if;
 foreach rel in array array['workspace_users','auth_identities','workspace_module_settings'] loop
   if not exists(select 1 from pg_catalog.pg_class where oid=to_regclass('public.'||rel) and relowner=own
     and not relrowsecurity and not relforcerowsecurity) then
     raise exception 'SECRETARIAT_ORGANIZER_TABLE_OWNER_REQUIRED' using errcode='42501';end if;
 end loop;
end $guard$;
create function public.crm_secretariat_booking_organizer_gate(p_principal uuid,p_grant uuid,p_hash text,p_organizer uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_organizer is null
   or public.crm_secretariat_booking_organizer_scope(p_principal,p_grant,p_hash,p_organizer) is not true then return false;end if;
 -- Hold relation locks before checking the live catalog. This prevents an
 -- owner/RLS DDL change between the profile check and the row locks. If the
 -- actual target has RLS at all, this BYPASS-capable owner must not be used.
 lock table public.workspace_users,public.auth_identities,public.workspace_module_settings in access share mode;
 if exists(select 1 from pg_catalog.pg_class c where c.oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
   'public.workspace_module_settings'::regclass)
   and (c.relowner<>current_user::regrole or c.relrowsecurity or c.relforcerowsecurity)) then return false;end if;
 -- Fixed workspace and exact organizer are independently bound by scope.
 -- These specific human-member and calendar-module rows are locked, never
 -- updated. Internal role allowlist is guarded by a separate TS matrix test.
 perform 1 from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
   join public.workspace_module_settings m on m.workspace_id=u.workspace_id and m.module_key='calendar'
   where u.id=p_organizer and u.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and u.status='active' and u.role in('owner','admin','agent')
     and u.product_role in('platform_admin','novalureServiceOps','novalureAdmin','novalure_sales',
       'novalure_onboarding','novalure_customer_success','novalure_operator')
     and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null and m.enabled
   for share of u,i,m;
 if not found or public.crm_secretariat_booking_organizer_scope(p_principal,p_grant,p_hash,p_organizer) is not true then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$
declare target oid:=to_regprocedure('public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid)');
  meta oid:=to_regrole('crm_website_sales_metadata_owner');
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_booking_organizer_gate(uuid,uuid,text,uuid) to crm_website_sales_metadata_owner;
 if exists(select 1 from pg_catalog.pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid=target and a.privilege_type='EXECUTE' and a.grantee not in (p.proowner,meta)) then
   raise exception 'SECRETARIAT_ORGANIZER_GATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

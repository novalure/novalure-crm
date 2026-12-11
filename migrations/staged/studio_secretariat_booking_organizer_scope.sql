-- DRAFT ONLY. Metadata-owner phase; original table owner's only new ability is
-- to call this narrow new BOOLEAN scope function. No raw metadata table grants.
-- Protected host must authenticate OIDC/Ed25519 before invoking any future path.
do $guard$
declare rel text; owner_role oid:=to_regrole(session_user); meta oid:=to_regrole(current_user);
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or pg_has_role(to_regrole('novalure_app')::oid,owner_role,'MEMBER')
   or pg_has_role(to_regrole('novalure_tenant_app')::oid,owner_role,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,owner_role,'MEMBER'),false)
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER')
   or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or pg_has_role(meta,owner_role,'MEMBER') then
   raise exception 'SECRETARIAT_ORGANIZER_SCOPE_INSTALLER_REQUIRED' using errcode='42501';end if;
 foreach rel in array array['workspace_users','auth_identities','workspace_module_settings'] loop
   if not exists(select 1 from pg_class where oid=to_regclass('public.'||rel) and relowner=owner_role) then
     raise exception 'SECRETARIAT_ORGANIZER_TABLE_OWNER_REQUIRED' using errcode='42501';end if;
 end loop;
end $guard$;
create function public.crm_secretariat_booking_organizer_scope(p_principal uuid,p_grant uuid,p_hash text,p_organizer uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_organizer is null
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants a
   where a.id=p_grant and a.principal_id=p_principal and a.organizer_id=p_organizer
     and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
     and a.workspace_id::text=current_setting('app.tenant_id',true) and a.actor_user_id::text=current_setting('app.actor_id',true)
     and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share;
 if not found or g.expires_at<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or g.expires_at<=clock_timestamp() then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$
declare target oid:=to_regprocedure('public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid)');
  owner_role oid:=to_regrole(session_user); meta oid:=to_regrole(current_user);
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid) from novalure_secretariat_booking_executor';
 end if;
 execute format('grant execute on function public.crm_secretariat_booking_organizer_scope(uuid,uuid,text,uuid) to %I',session_user);
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid=target and a.privilege_type='EXECUTE' and a.grantee not in (p.proowner,owner_role)) then
   raise exception 'SECRETARIAT_ORGANIZER_SCOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- Exact new-function ACL and all effective/default/inherited grants remain
-- subject to independent review. This stage never changes a pre-existing ACL.

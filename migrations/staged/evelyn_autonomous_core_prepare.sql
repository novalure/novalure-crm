-- Task-first Core profile, ORIGINAL-owner phase of ONE externally owned transaction.
-- Then lease schema CREATE/SET to the new metadata owner, install access,
-- personal_source, modules, business_authority, nonexecution (and, only on
-- LongFog, preview_qa), return here as the original owner for core_finalize.
-- No COMMIT, endpoint action, runtime membership or original-owner transfer.
set local lock_timeout='5s';
set local statement_timeout='2min';
do $guard$ declare r pg_roles; t text; begin
 select * into strict r from pg_roles where rolname=current_user;
 if current_user<>session_user or not(r.rolsuper or r.rolcreaterole)
  or to_regrole('crm_autonomous_metadata_owner') is not null
  or to_regclass('public.crm_autonomous_workloads') is not null
  or to_regprocedure('public.crm_autonomous_core_installation()') is not null
  or not has_function_privilege(current_user,'public.crm_reject_immutable_mutation()','EXECUTE WITH GRANT OPTION')
  or not has_function_privilege(current_user,'public.crm_set_sales_classification()','EXECUTE')
  or not exists(select 1 from pg_roles where rolname='crm_workspace_setup_owner'
    and not rolcanlogin and not rolinherit and not rolsuper and not rolbypassrls
    and not rolcreatedb and not rolcreaterole and not rolreplication)
  or (select count(*) from pg_proc where oid in(to_regprocedure('public.crm_lock_workspace_setup(uuid,uuid)'),
    to_regprocedure('public.crm_update_workspace_setup(uuid,uuid,jsonb,jsonb)'))
    and proowner='crm_workspace_setup_owner'::regrole and prosecdef)<>2
 then raise exception 'AUTONOMOUS_CORE_PREPARE_BOUNDARY' using errcode='42501';end if;
 foreach t in array array['workspaces','workspace_users','project_pipeline_permissions','projects',
  'auth_sessions','auth_identities','crm_offer_revisions','crm_command_receipts'] loop
  if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relkind='r' and relowner=r.oid)
  then raise exception 'AUTONOMOUS_CORE_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
 end loop;
end $guard$;
create role crm_autonomous_metadata_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
grant usage on schema public to crm_autonomous_metadata_owner;
grant select(id,operating_model),update(updated_at) on public.workspaces to crm_autonomous_metadata_owner;
grant select(id,workspace_id,status,role,product_role),update(updated_at) on public.workspace_users to crm_autonomous_metadata_owner;
grant select(workspace_id,project_id,user_id,can_read,can_edit_deals),update(updated_at)
 on public.project_pipeline_permissions to crm_autonomous_metadata_owner;
grant select(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,request_hash,
 audit_reference,correlation_id,data_classification,data_purpose) on public.crm_command_receipts to crm_autonomous_metadata_owner;
grant references(workspace_id,id) on public.workspace_users,public.projects to crm_autonomous_metadata_owner;
grant references(id) on public.auth_sessions,public.auth_identities to crm_autonomous_metadata_owner;
grant references(workspace_id,project_id,offer_id,revision) on public.crm_offer_revisions to crm_autonomous_metadata_owner;
grant execute on function public.crm_reject_immutable_mutation() to crm_autonomous_metadata_owner;
-- Temporary installer-only discriminator, not a runtime authority or SQL proxy.
-- Its invoker must be the real new role under the same original-owner session.
create function public.crm_autonomous_core_installation() returns boolean
language sql stable set search_path=pg_catalog,public as $f$
 select current_user='crm_autonomous_metadata_owner' and current_user<>session_user
  and exists(select 1 from pg_roles r where r.rolname=current_user and not r.rolcanlogin and not r.rolinherit
   and not r.rolsuper and not r.rolbypassrls and not r.rolcreatedb and not r.rolcreaterole and not r.rolreplication
   and not pg_has_role('novalure_app',r.oid,'MEMBER') and not pg_has_role('novalure_tenant_app',r.oid,'MEMBER')
   and not exists(select 1 from pg_auth_members m where m.member=r.oid))
  and not exists(select 1 from unnest(array['workspaces','workspace_users','project_pipeline_permissions','projects',
   'auth_sessions','auth_identities','crm_offer_revisions','crm_command_receipts']) t
   left join pg_class c on c.oid=to_regclass('public.'||t) where c.oid is null or c.relowner<>session_user::regrole)
  and (select count(*) from pg_proc where oid in(to_regprocedure('public.crm_lock_workspace_setup(uuid,uuid)'),
   to_regprocedure('public.crm_update_workspace_setup(uuid,uuid,jsonb,jsonb)'))
   and proowner='crm_workspace_setup_owner'::regrole and prosecdef)=2
$f$;
revoke all on function public.crm_autonomous_core_installation() from public,novalure_app,novalure_tenant_app;
grant execute on function public.crm_autonomous_core_installation() to crm_autonomous_metadata_owner;

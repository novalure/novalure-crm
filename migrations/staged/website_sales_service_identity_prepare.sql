-- UNAPPLIED explicit cutover. Original table owners and RLS flags are retained.
-- Protected original-owner transaction; caller supplies bounded CREATE/SET leases.
-- No data backfill, identities, members, project grants or workloads are seeded.
set local lock_timeout = '5s';
set local statement_timeout = '2min';
set local createrole_self_grant = '';
do $guard$
declare v_role pg_roles; v_relation text;
begin
 select * into strict v_role from pg_roles where rolname=current_user;
 if current_user<>session_user or not(v_role.rolsuper or v_role.rolcreaterole)
   or to_regrole('crm_website_sales_service_identity_owner') is not null
   or to_regrole('crm_website_sales_metadata_owner') is null
   or to_regprocedure('public.crm_sales_ops_owner(uuid)') is null
   or not exists(select 1 from pg_attribute where attrelid='public.auth_identities'::regclass and attname='identity_purpose' and not attisdropped)
 then raise exception 'SERVICE_IDENTITY_PREPARE_BOUNDARY' using errcode='42501'; end if;
 foreach v_relation in array array['auth_identities','auth_sessions','workspace_users','workspaces','projects','project_pipeline_permissions'] loop
  if not exists(select 1 from pg_class c where c.oid=to_regclass('public.'||v_relation) and c.relkind='r' and c.relowner=v_role.oid)
  then raise exception 'SERVICE_IDENTITY_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
 end loop;
end $guard$;

create role crm_website_sales_service_identity_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
grant usage on schema public to crm_website_sales_service_identity_owner;


grant select(id,normalized_email,display_email,credential_state,identity_purpose,service_actor_user_id,service_workspace_id,service_authority_reference),
 insert(id,normalized_email,display_email,password_hash,password_changed_at,credential_state,disabled_at,identity_purpose,service_actor_user_id,service_workspace_id,service_authority_reference),
 update(display_email,updated_at) on public.auth_identities to crm_website_sales_service_identity_owner;
grant select(id,workspace_id,auth_identity_id,name,email,status,role,product_role),
 insert(id,workspace_id,auth_identity_id,name,email,status,role,product_role),update(updated_at)
 on public.workspace_users to crm_website_sales_service_identity_owner;
grant select(id,operating_model),update(updated_at) on public.workspaces to crm_website_sales_service_identity_owner;
grant select(id,workspace_id,division,data_classification,data_purpose),update(updated_at)
 on public.projects to crm_website_sales_service_identity_owner;
grant select(id,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,revoked_at,expires_at),update(last_seen_at)
 on public.auth_sessions to crm_website_sales_service_identity_owner;
grant insert(id,workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata)
 on public.project_pipeline_permissions to crm_website_sales_service_identity_owner;
-- Purpose guards execute with the real DML role, including the normal auth role.
grant select(identity_purpose,service_actor_user_id,service_workspace_id,service_authority_reference)
 on public.auth_identities to novalure_app,novalure_tenant_app;
-- Only for creation of the two fixed guards in the following stage. Revoke in finalize.
grant trigger on public.auth_identities,public.workspace_users to crm_website_sales_service_identity_owner;
create policy service_identity_project_read on public.projects for select to crm_website_sales_service_identity_owner
 using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and division='WEB_DESIGN'
  and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
-- FOR SHARE needs the same UPDATE-USING visibility; WITH CHECK(false) denies
-- every actual UPDATE, including the benign row-lock column capability.
create policy service_identity_project_lock on public.projects for update to crm_website_sales_service_identity_owner
 using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and division='WEB_DESIGN'
  and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales') with check(false);
create policy service_identity_project_insert on public.project_pipeline_permissions for insert to crm_website_sales_service_identity_owner
 with check(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and can_read
  and not can_edit_deals and not can_move_deals and not can_close_deals and not can_reopen_deals
  and exists(select 1 from public.auth_identities i where i.service_workspace_id=workspace_id
   and i.service_actor_user_id=user_id and i.identity_purpose='website_sales_service'));

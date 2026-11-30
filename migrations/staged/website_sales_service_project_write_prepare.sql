-- UNAPPLIED. Original table owner, inside the one reviewed outer transaction.
-- Requires the installed six service-identity stages. No row or grant is changed.
set local lock_timeout='5s';
set local statement_timeout='2min';
do $guard$ declare r pg_roles; begin
 select * into strict r from pg_roles where rolname=current_user;
 if current_user<>session_user
  or not exists(select 1 from pg_class where oid='public.project_pipeline_permissions'::regclass and relowner=r.oid)
  or to_regrole('crm_website_sales_service_identity_owner') is null
  or to_regrole('crm_website_sales_metadata_owner') is null
  or to_regprocedure('public.crm_provision_website_sales_service_actor(uuid,uuid,text,text,text)') is null
  or to_regprocedure('public.crm_service_project_permission_snapshot(uuid,uuid,uuid,boolean)') is not null
 then raise exception 'SERVICE_PROJECT_WRITE_ORIGINAL_PROFILE_REQUIRED' using errcode='42501';end if;
end $guard$;
grant select(id,workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata),
 update(can_edit_deals,metadata) on public.project_pipeline_permissions to crm_website_sales_service_identity_owner;
create policy service_identity_permission_read on public.project_pipeline_permissions
 for select to crm_website_sales_service_identity_owner
 using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and can_read
  and not can_move_deals and not can_close_deals and not can_reopen_deals
  and exists(select 1 from public.auth_identities i where i.identity_purpose='website_sales_service'
   and i.service_workspace_id=project_pipeline_permissions.workspace_id and i.service_actor_user_id=project_pipeline_permissions.user_id)
  and exists(select 1 from public.projects p where p.workspace_id=project_pipeline_permissions.workspace_id and p.id=project_pipeline_permissions.project_id
   and p.division='WEB_DESIGN' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'));
create policy service_identity_permission_write on public.project_pipeline_permissions
 for update to crm_website_sales_service_identity_owner
 using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and can_read
  and not can_move_deals and not can_close_deals and not can_reopen_deals
  and exists(select 1 from public.auth_identities i where i.identity_purpose='website_sales_service'
   and i.service_workspace_id=project_pipeline_permissions.workspace_id and i.service_actor_user_id=project_pipeline_permissions.user_id)
  and exists(select 1 from public.projects p where p.workspace_id=project_pipeline_permissions.workspace_id and p.id=project_pipeline_permissions.project_id
   and p.division='WEB_DESIGN' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'))
 with check(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid and can_read
  and not can_move_deals and not can_close_deals and not can_reopen_deals
  and exists(select 1 from public.auth_identities i where i.identity_purpose='website_sales_service'
   and i.service_workspace_id=project_pipeline_permissions.workspace_id and i.service_actor_user_id=project_pipeline_permissions.user_id)
  and exists(select 1 from public.projects p where p.workspace_id=project_pipeline_permissions.workspace_id and p.id=project_pipeline_permissions.project_id
   and p.division='WEB_DESIGN' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'));
-- No table-wide DML, new role, auth capability, runtime membership, owner or SET change.

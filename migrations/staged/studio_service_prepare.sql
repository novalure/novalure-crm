-- UNAPPLIED. Original-owner phase of one externally owned transaction.
-- Existing Purpose/Sales owners only; no role, account, registry or authority seed.
set local lock_timeout='5s';
set local statement_timeout='2min';
do $guard$ declare t text; r pg_roles; begin
  select * into strict r from pg_roles where rolname=current_user;
  if current_user<>session_user or not(r.rolsuper or r.rolcreaterole)
    or to_regprocedure('public.crm_provision_website_sales_service_actor(uuid,uuid,text,text,text)') is null
    or to_regclass('public.crm_studio_source_grants') is null
    or exists(select 1 from pg_attribute where attrelid='public.auth_identities'::regclass and attname='service_project_id' and not attisdropped)
  then raise exception 'STUDIO_SERVICE_PREPARE_BOUNDARY' using errcode='42501';end if;
  foreach t in array array['auth_identities','auth_sessions','workspace_users','workspaces','projects','project_pipeline_permissions','forms'] loop
    if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=r.oid)
    then raise exception 'STUDIO_SERVICE_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
  end loop;
  if (select count(*) from pg_roles where rolname in('crm_website_sales_metadata_owner','crm_website_sales_service_identity_owner')
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))<>2
    or pg_has_role('novalure_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('novalure_tenant_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('novalure_app','crm_website_sales_service_identity_owner','MEMBER')
    or pg_has_role('novalure_tenant_app','crm_website_sales_service_identity_owner','MEMBER')
  then raise exception 'STUDIO_SERVICE_EXISTING_ROLE_PROFILE_REQUIRED' using errcode='42501';end if;
end $guard$;
alter table public.auth_identities add column service_project_id uuid;
alter table public.auth_identities add constraint studio_service_project_binding check(service_project_id is null or(
  identity_purpose='website_sales_service' and service_workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and service_project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid));
alter table public.auth_identities add constraint studio_service_project_fk foreign key(service_workspace_id,service_project_id)
  references public.projects(workspace_id,id);
grant select(service_project_id),insert(service_project_id) on public.auth_identities to crm_website_sales_service_identity_owner;
grant select(service_project_id) on public.auth_identities to novalure_app,novalure_tenant_app;
grant references(workspace_id,id) on public.workspace_users to crm_website_sales_metadata_owner;
grant select(status) on public.projects to crm_website_sales_service_identity_owner;
grant select(id,workspace_id,project_id,status),update(updated_at) on public.forms to crm_website_sales_service_identity_owner;
grant select(workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals),update(updated_at)
  on public.project_pipeline_permissions to crm_website_sales_service_identity_owner;
grant trigger on public.project_pipeline_permissions to crm_website_sales_service_identity_owner;
create policy studio_service_project_read on public.projects for select to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and status='Aktiv' and division='REAL_ESTATE_GROWTH' and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_service_project_lock on public.projects for update to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and status='Aktiv' and division='REAL_ESTATE_GROWTH' and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales') with check(false);
create policy studio_service_permission_read on public.project_pipeline_permissions for select to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid);
create policy studio_service_permission_lock on public.project_pipeline_permissions for update to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid) with check(false);
create policy studio_service_form_read on public.forms for select to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and id='0f98b9fd-d300-4a34-a14c-54a1a61b2415'::uuid and status='aktiv');
create policy studio_service_form_lock on public.forms for update to crm_website_sales_service_identity_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and id='0f98b9fd-d300-4a34-a14c-54a1a61b2415'::uuid and status='aktiv') with check(false);

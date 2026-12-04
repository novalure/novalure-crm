-- UNAPPLIED. Original-table-owner stage in the same finite operator transaction.
-- No original owner transfer, runtime role change, seed or business write.
set local lock_timeout='5s';
do $guard$
declare t text;
begin
  if current_user<>session_user or not pg_has_role(current_user,'crm_website_sales_metadata_owner','SET')
    or pg_has_role('novalure_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('novalure_tenant_app','crm_website_sales_metadata_owner','MEMBER')
    or not exists(select 1 from pg_roles where rolname='crm_website_sales_metadata_owner'
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  then raise exception 'STUDIO_FOLLOWUP_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
  foreach t in array array['leads','tasks','form_submissions','studio_enquiry_transfers','crm_command_receipts','crm_domain_events','audit_logs','projects','workspaces'] loop
    if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole
      and(t='workspaces' or(relrowsecurity and relforcerowsecurity)))
    then raise exception 'STUDIO_FOLLOWUP_ORIGINAL_TABLE_PROFILE' using errcode='42501';end if;
  end loop;
end $guard$;
grant select(id,workspace_id,project_id,contact_id,assigned_to_user_id,metadata,version,data_classification,data_purpose),
  update(metadata,version,updated_at) on public.leads to crm_website_sales_metadata_owner;
grant select(id,workspace_id,project_id,contact_id,lead_id,owner_user_id,metadata,version,data_classification,data_purpose),
  insert(id,workspace_id,project_id,contact_id,lead_id,owner_user_id,title,metadata,data_classification,data_purpose),update(id)
  on public.tasks to crm_website_sales_metadata_owner;
-- UPDATE(id) is lock-only: WITH CHECK(false) below disallows any actual UPDATE.
grant select(id,workspace_id,project_id,form_id,lead_id,contact_id,task_id,mode),update(id)
  on public.form_submissions to crm_website_sales_metadata_owner;
grant select(workspace_id,operation_id,revision,payload_hash,snapshot_text,state,lead_id,submission_id,accepted_at)
  on public.studio_enquiry_transfers to crm_website_sales_metadata_owner;
grant select(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,request_hash,response,audit_reference,correlation_id),
  insert on public.crm_command_receipts to crm_website_sales_metadata_owner;
grant insert on public.crm_domain_events,public.audit_logs to crm_website_sales_metadata_owner;
grant usage on sequence public.crm_domain_events_sequence_seq to crm_website_sales_metadata_owner;
-- Existing classification/onboarding triggers derive their unchanged context.
grant select(id,workspace_id,setup_defaults) on public.projects to crm_website_sales_metadata_owner;
grant select(id,operating_model) on public.workspaces to crm_website_sales_metadata_owner;
create policy studio_followup_lead on public.leads to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales')
  with check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_followup_task_read on public.tasks for select to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_followup_task_insert on public.tasks for insert to crm_website_sales_metadata_owner
  with check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_followup_task_lock on public.tasks for update to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales') with check(false);
create policy studio_followup_submission_read on public.form_submissions for select to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and form_id='0f98b9fd-d300-4a34-a14c-54a1a61b2415');
create policy studio_followup_submission_lock on public.form_submissions for update to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and form_id='0f98b9fd-d300-4a34-a14c-54a1a61b2415') with check(false);
create policy studio_followup_original_read on public.studio_enquiry_transfers for select to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and state='accepted');
create policy studio_followup_receipt on public.crm_command_receipts to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and operation='studio.followup.confirm')
  with check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and operation='studio.followup.confirm' and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_followup_domain on public.crm_domain_events for insert to crm_website_sales_metadata_owner
  with check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and event_type='studio.followup.confirmed' and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales');
create policy studio_followup_audit on public.audit_logs for insert to crm_website_sales_metadata_owner
  with check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and action='studio.followup.confirm');
create policy studio_followup_project_read on public.projects for select to crm_website_sales_metadata_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2');
create policy studio_followup_workspace_read on public.workspaces for select to crm_website_sales_metadata_owner
  using(id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101');

-- ORIGINAL-owner final phase in the SAME externally owned transaction as prepare
-- and the five metadata stages. The external SET lease must still be available;
-- it, schema CREATE and the genuine creator edge are restored by Root before COMMIT.
set local lock_timeout='5s';
set local statement_timeout='2min';
do $guard$ declare t text;begin
 if current_user<>session_user or not pg_has_role(session_user,'crm_autonomous_metadata_owner','SET')
  or to_regprocedure('public.crm_autonomous_core_installation()') is null
  or to_regprocedure('public.crm_close_autonomous_nonexecution(uuid,uuid,jsonb,jsonb,text,uuid,text)') is null
 then raise exception 'AUTONOMOUS_CORE_FINALIZE_BOUNDARY' using errcode='42501';end if;
 foreach t in array array['workspaces','workspace_users','project_pipeline_permissions','crm_command_receipts'] loop
  if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole)
  then raise exception 'AUTONOMOUS_CORE_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
 end loop;
end $guard$;
-- Only the newly created private trigger function needs this temporary original-
-- owner EXECUTE for CREATE TRIGGER. No runtime privilege is changed.
set local role crm_autonomous_metadata_owner;
do $guard$ begin
 if not public.crm_autonomous_core_installation() then raise exception 'AUTONOMOUS_CORE_FINALIZE_BOUNDARY' using errcode='42501';end if;
end $guard$;
grant execute on function public.crm_receipt_nonexecution_guard() to session_user;
reset role;
create policy autonomous_owner_internal_workspace on public.workspaces for select to crm_autonomous_metadata_owner
 using(id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid);
create policy autonomous_owner_internal_member on public.workspace_users for select to crm_autonomous_metadata_owner
 using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid);
create policy autonomous_owner_internal_project_grant on public.project_pipeline_permissions for select to crm_autonomous_metadata_owner
 using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid);
create policy autonomous_owner_workspace_lock on public.workspaces for update to crm_autonomous_metadata_owner
 using(id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid) with check(false);
create policy autonomous_owner_member_lock on public.workspace_users for update to crm_autonomous_metadata_owner
 using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid) with check(false);
create policy autonomous_owner_project_grant_lock on public.project_pipeline_permissions for update to crm_autonomous_metadata_owner
 using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid) with check(false);
create policy nonexecution_receipt_owner on public.crm_command_receipts for select to crm_autonomous_metadata_owner
 using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
create trigger crm_receipt_nonexecution_guard before insert on public.crm_command_receipts
 for each row execute function public.crm_receipt_nonexecution_guard();
set local role crm_autonomous_metadata_owner;
revoke execute on function public.crm_receipt_nonexecution_guard() from session_user;
reset role;
drop function public.crm_autonomous_core_installation();
-- No contact/communication/business-target rights or policies are added. Their
-- preserved function definitions cannot confer broad access on this Task profile.

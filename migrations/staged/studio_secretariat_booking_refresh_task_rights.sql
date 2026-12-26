-- DRAFT ONLY. Narrow insertion/read for a neutral, projectless internal task
-- owned by the affected Organizer. The future caller must authenticate its
-- separately authorized recovery operation and lock the actual attempt;
-- these GUCs are not authority. No runtime EXECUTE is granted by this stage.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER')
  or not exists(select 1 from pg_class where oid='public.tasks'::regclass
    and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or has_table_privilege(writer,'public.tasks','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(writer,'public.tasks','SELECT,INSERT,UPDATE,REFERENCES')
  or exists(select 1 from pg_policy p where p.polrelid='public.tasks'::regclass
    and p.polcmd in ('*','r','a') and (0=any(p.polroles) or writer=any(p.polroles))) then
  raise exception 'BOOKING_REFRESH_TASK_PROFILE_DENIED' using errcode='42501';end if;
 -- Caller identity, owner eligibility, review/audit transaction, task-reader
 -- visibility and existing trigger effects need independent qualification.
 raise exception 'BOOKING_REFRESH_TASK_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create policy booking_refresh_task_read on public.tasks for select to crm_booking_reconnect_writer_owner using (
 session_user in ('novalure_app','novalure_secretariat_booking_executor') and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_review_task_id',true)
 and project_id is null and contact_id is null and lead_id is null
 and metadata=jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)))
 and data_classification='NOVALURE_INTERNAL' and data_purpose='secretariat_booking_refresh_review');
create policy booking_refresh_task_insert on public.tasks for insert to crm_booking_reconnect_writer_owner with check (
 session_user='novalure_secretariat_booking_executor' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_review_task_id',true)
 and project_id is null and contact_id is null and lead_id is null
 and title='Kalenderverbindung prüfen' and status='open' and priority='Normal'
 and metadata=jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)))
 and data_classification='NOVALURE_INTERNAL' and data_purpose='secretariat_booking_refresh_review');
-- Protect this role even if a separate permissive PUBLIC policy is added.
create policy booking_refresh_task_read_fence on public.tasks as restrictive for select to crm_booking_reconnect_writer_owner using (
 session_user in ('novalure_app','novalure_secretariat_booking_executor') and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_review_task_id',true)
 and project_id is null and contact_id is null and lead_id is null
 and metadata=jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)))
 and data_classification='NOVALURE_INTERNAL' and data_purpose='secretariat_booking_refresh_review');
create policy booking_refresh_task_insert_fence on public.tasks as restrictive for insert to crm_booking_reconnect_writer_owner with check (
 session_user='novalure_secretariat_booking_executor' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_review_task_id',true)
 and project_id is null and contact_id is null and lead_id is null
 and title='Kalenderverbindung prüfen' and status='open' and priority='Normal'
 and metadata=jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)))
 and data_classification='NOVALURE_INTERNAL' and data_purpose='secretariat_booking_refresh_review');
grant select(id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose,status,created_at),
 insert(id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose)
 on public.tasks to crm_booking_reconnect_writer_owner;
-- This creates no task, review authority, notification or runtime endpoint.
-- Existing CRM policies/UI do not expose this purpose. A separate bounded
-- personal owner read and UI are required before the task is visible.

-- DRAFT ONLY. Adds the neutral review audit shape to the private writer's
-- existing, already-scoped reconnect audit access. No runtime EXECUTE.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null
  or not exists(select 1 from pg_class where oid='public.audit_logs'::regclass and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or not exists(select 1 from pg_policy where polrelid='public.audit_logs'::regclass and polname='booking_reconnect_audit_insert'
    and polcmd='a' and polpermissive and polroles=array[writer]::oid[])
  or not has_column_privilege(writer,'public.audit_logs','workspace_id','INSERT')
  or not has_column_privilege(writer,'public.audit_logs','actor_user_id','INSERT')
  or not has_column_privilege(writer,'public.audit_logs','action','INSERT')
  or not has_column_privilege(writer,'public.audit_logs','entity_type','INSERT')
  or not has_column_privilege(writer,'public.audit_logs','entity_id','INSERT')
  or not has_column_privilege(writer,'public.audit_logs','after','INSERT')
  or exists(select 1 from pg_policy p where p.polrelid='public.audit_logs'::regclass and p.polcmd in('*','a')
    and (0=any(p.polroles) or writer=any(p.polroles)) and p.polname<>'booking_reconnect_audit_insert') then
  raise exception 'BOOKING_REFRESH_AUDIT_PROFILE_DENIED' using errcode='42501';end if;
 -- Existing policy expression/ACL, role members, triggers, source authority,
 -- and task transaction require independent qualification.
 raise exception 'BOOKING_REFRESH_AUDIT_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create policy booking_refresh_audit_insert on public.audit_logs for insert to crm_booking_reconnect_writer_owner with check (
 session_user='novalure_secretariat_booking_executor' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and actor_user_id::text=current_setting('app.actor_id',true)
 and action='booking.calendar.refresh.review' and entity_type='task'
 and entity_id::text=current_setting('app.booking_refresh_review_task_id',true) and before is null
 and after=jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)));
-- Protect both intentionally permitted shapes even against another permissive
-- policy. Existing tenant policies and privileges remain unchanged.
create policy booking_refresh_audit_fence on public.audit_logs as restrictive for insert to crm_booking_reconnect_writer_owner with check (
 workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and workspace_id::text=current_setting('app.tenant_id',true)
 and actor_user_id::text=current_setting('app.actor_id',true) and before is null and (
  (session_user='novalure_app' and action='booking.calendar.connected' and entity_type='booking_calendar_connection'
   and entity_id::text=current_setting('app.booking_reconnect_connection_id',true) and after='{"provider":"microsoft"}'::jsonb)
  or (session_user='novalure_secretariat_booking_executor' and action='booking.calendar.refresh.review' and entity_type='task'
   and entity_id::text=current_setting('app.booking_refresh_review_task_id',true)
   and after=jsonb_build_object('attemptId',current_setting('app.booking_refresh_attempt_id',true)))
 ));

-- DRAFT ONLY. Lets the private recovery writer lock exactly the actual
-- Organizer/Connection named by a separately verified refresh grant. Context
-- values are not authentication and no runtime EXECUTE is granted here.
do $guard$
declare own oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null
  or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass
    and relowner=own and relrowsecurity and relforcerowsecurity)
  or not exists(select 1 from pg_policy where polrelid='public.booking_calendar_connections'::regclass
    and polname='booking_reconnect_connection_read' and polcmd='r' and polpermissive and polroles=array[writer]::oid[])
  or not exists(select 1 from pg_policy where polrelid='public.booking_calendar_connections'::regclass
    and polname='booking_reconnect_connection_write' and polcmd='w' and polpermissive and polroles=array[writer]::oid[])
  or not has_column_privilege(writer,'public.booking_calendar_connections','id','SELECT')
  or not has_column_privilege(writer,'public.booking_calendar_connections','workspace_id','SELECT')
  or not has_column_privilege(writer,'public.booking_calendar_connections','user_id','SELECT')
  or not has_column_privilege(writer,'public.booking_calendar_connections','revision','UPDATE') then
  raise exception 'BOOKING_REFRESH_CONNECTION_PROFILE_DENIED' using errcode='42501';end if;
 -- Pin both existing policies and complete ACL/membership/trigger profile and
 -- independently qualify actual connection-/principal-binding before install.
 if has_table_privilege(writer,'public.booking_calendar_connections','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or exists(select 1 from pg_policy p where p.polrelid='public.booking_calendar_connections'::regclass
    and (0=any(p.polroles) or writer=any(p.polroles))
    and p.polname not in ('booking_reconnect_connection_read','booking_reconnect_connection_write'))
  or exists(select 1 from pg_attribute a where a.attrelid='public.booking_calendar_connections'::regclass
    and a.attnum>0 and not a.attisdropped and (
      has_column_privilege(writer,a.attrelid,a.attnum,'INSERT,REFERENCES')
      or (has_column_privilege(writer,a.attrelid,a.attnum,'UPDATE') and a.attname not in
       ('status','account_id','account_label','encrypted_tokens','expires_at','scopes','calendars','write_calendar_id',
        'conflict_calendar_ids','error_code','revision','updated_at')))) then
  raise exception 'BOOKING_REFRESH_CONNECTION_NOT_QUALIFIED' using errcode='42501';
 end if;
end $guard$;
create policy booking_refresh_connection_read on public.booking_calendar_connections for select to crm_booking_reconnect_writer_owner using (
 session_user in ('novalure_app','novalure_secretariat_booking_executor')
 and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_connection_id',true) and provider='microsoft'
 and (session_user<>'novalure_app' or user_id::text=current_setting('app.actor_id',true)));
create policy booking_refresh_connection_lock on public.booking_calendar_connections for update to crm_booking_reconnect_writer_owner using (
 session_user in ('novalure_app','novalure_secretariat_booking_executor')
 and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.booking_refresh_owner_id',true)
 and id::text=current_setting('app.booking_refresh_connection_id',true) and provider='microsoft'
 and (session_user<>'novalure_app' or user_id::text=current_setting('app.actor_id',true))) with check(false);
-- Restrictive fences protect against an additional permissive PUBLIC policy.
-- UPDATE checks allow only the pre-existing scoped reconnect write, never an
-- executor write; the executor policy exists solely to permit FOR SHARE.
create policy booking_refresh_connection_read_fence on public.booking_calendar_connections as restrictive for select to crm_booking_reconnect_writer_owner using (
 workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and workspace_id::text=current_setting('app.tenant_id',true)
 and provider='microsoft' and (
  (session_user='novalure_app' and user_id::text=current_setting('app.actor_id',true) and id::text=current_setting('app.booking_reconnect_connection_id',true))
  or (session_user='novalure_app' and user_id::text=current_setting('app.actor_id',true)
    and user_id::text=current_setting('app.booking_refresh_owner_id',true) and id::text=current_setting('app.booking_refresh_connection_id',true))
  or (session_user='novalure_secretariat_booking_executor' and user_id::text=current_setting('app.booking_refresh_owner_id',true)
    and id::text=current_setting('app.booking_refresh_connection_id',true))));
create policy booking_refresh_connection_update_fence on public.booking_calendar_connections as restrictive for update to crm_booking_reconnect_writer_owner using (
 workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and workspace_id::text=current_setting('app.tenant_id',true)
 and provider='microsoft' and (
  (session_user='novalure_app' and user_id::text=current_setting('app.actor_id',true) and id::text=current_setting('app.booking_reconnect_connection_id',true)
    and revision::text=current_setting('app.booking_reconnect_expected_revision',true))
  or (session_user='novalure_app' and user_id::text=current_setting('app.actor_id',true)
    and user_id::text=current_setting('app.booking_refresh_owner_id',true) and id::text=current_setting('app.booking_refresh_connection_id',true))
  or (session_user='novalure_secretariat_booking_executor' and user_id::text=current_setting('app.booking_refresh_owner_id',true)
    and id::text=current_setting('app.booking_refresh_connection_id',true))))
 with check (session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.actor_id',true)
  and id::text=current_setting('app.booking_reconnect_connection_id',true) and provider='microsoft' and status='connected'
  and account_id=current_setting('app.booking_reconnect_account_id',true)
  and revision::text=current_setting('app.booking_reconnect_new_revision',true));

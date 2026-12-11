-- DRAFT ONLY. Preserve the existing booking.calendar.connected audit shape
-- for the private reconnect writer, with no read/update/delete privileges.
-- GUCs are scope only; signer, personal host and transaction remain required.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER')
  or not exists(select 1 from pg_class where oid='public.audit_logs'::regclass
    and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or has_table_privilege(writer,'public.audit_logs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(writer,'public.audit_logs','SELECT,INSERT,UPDATE,REFERENCES')
  or exists(select 1 from pg_policy p where p.polrelid='public.audit_logs'::regclass
    and p.polcmd in ('*','a') and (0=any(p.polroles) or writer=any(p.polroles))) then
  raise exception 'BOOKING_RECONNECT_AUDIT_PROFILE_DENIED' using errcode='42501';end if;
end $guard$;
create policy booking_reconnect_audit_insert on public.audit_logs for insert to crm_booking_reconnect_writer_owner
 with check (session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and actor_user_id::text=current_setting('app.actor_id',true)
  and action='booking.calendar.connected' and entity_type='booking_calendar_connection'
  and entity_id::text=current_setting('app.booking_reconnect_connection_id',true)
  and before is null and after='{"provider":"microsoft"}'::jsonb);
grant insert(workspace_id,actor_user_id,action,entity_type,entity_id,after) on public.audit_logs
 to crm_booking_reconnect_writer_owner;
-- No broader audit operation, app grant, or executable runtime path is added.

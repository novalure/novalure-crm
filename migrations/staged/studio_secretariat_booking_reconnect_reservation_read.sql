-- DRAFT ONLY. Narrow reservation visibility for the private reconnect writer.
-- It is not a no-active-bookings proof: the caller must authenticate the
-- personal session/attestation and hold the existing shared workspace then
-- exclusive Organizer advisory locks. Direct DB mutation outside that lock
-- protocol, table-profile qualification, and the actual writer remain open.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER')
  or not exists(select 1 from pg_class where oid='public.booking_reservations'::regclass
    and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or has_table_privilege(writer,'public.booking_reservations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(writer,'public.booking_reservations','SELECT,INSERT,UPDATE,REFERENCES')
  or exists(select 1 from pg_policy p where p.polrelid='public.booking_reservations'::regclass
    and p.polcmd in ('*','r') and (0=any(p.polroles) or writer=any(p.polroles))) then
  raise exception 'BOOKING_RECONNECT_RESERVATION_PROFILE_DENIED' using errcode='42501';end if;
end $guard$;
-- This policy applies only to the non-login writer owner and does not change
-- the pre-existing app/tenant policies or grant them any additional access.
create policy booking_reconnect_reservation_read on public.booking_reservations
 for select to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app'
  and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true)
  and organizer_id::text=current_setting('app.actor_id',true)
 );
grant select(workspace_id,organizer_id,connection_id,state,expires_at,blocked_ends_at,provider_event_id)
 on public.booking_reservations to crm_booking_reconnect_writer_owner;
-- No write privilege, table-wide SELECT, executable runtime function or
-- permission to act on another workspace/organizer is granted by this stage.

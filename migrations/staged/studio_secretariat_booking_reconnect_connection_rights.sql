-- DRAFT ONLY. Connection access for one authenticated, privately selected
-- reconnect. The transaction-local values here are not authentication: the
-- future writer must validate its signed attestation and personal host first,
-- take the Booking locks, verify the current revision/account and exact final
-- row digest, and ensure the commit cannot be followed by an unchecked write.
-- No runtime function, signer or Connection write is created by this stage.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER')
  or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass
    and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or has_table_privilege(writer,'public.booking_calendar_connections','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(writer,'public.booking_calendar_connections','SELECT,INSERT,UPDATE,REFERENCES')
  or exists(select 1 from pg_policy p where p.polrelid='public.booking_calendar_connections'::regclass
    and p.polcmd in ('*','r','w') and (0=any(p.polroles) or writer=any(p.polroles))) then
  raise exception 'BOOKING_RECONNECT_CONNECTION_PROFILE_DENIED' using errcode='42501';end if;
end $guard$;
create policy booking_reconnect_connection_read on public.booking_calendar_connections
 for select to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.actor_id',true)
  and id::text=current_setting('app.booking_reconnect_connection_id',true) and provider='microsoft'
 );
create policy booking_reconnect_connection_write on public.booking_calendar_connections
 for update to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.actor_id',true)
  and id::text=current_setting('app.booking_reconnect_connection_id',true) and provider='microsoft'
  and revision::text=current_setting('app.booking_reconnect_expected_revision',true)
 ) with check (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and user_id::text=current_setting('app.actor_id',true)
  and id::text=current_setting('app.booking_reconnect_connection_id',true) and provider='microsoft' and status='connected'
  and account_id=current_setting('app.booking_reconnect_account_id',true)
  and revision::text=current_setting('app.booking_reconnect_new_revision',true)
 );
grant select(id,workspace_id,user_id,provider,status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,
 write_calendar_id,conflict_calendar_ids,error_code,revision),
 update(status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,write_calendar_id,
 conflict_calendar_ids,error_code,revision,updated_at)
 on public.booking_calendar_connections to crm_booking_reconnect_writer_owner;
-- The existing tenant role retains its prior rights; safe activation must
-- independently prove host isolation and all post-write/trigger boundaries.

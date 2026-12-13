-- DRAFT ONLY. Narrow one-way State access for the private reconnect writer.
-- The GUC and State row do not authenticate a caller: the future writer must
-- first validate the signed, session-bound attestation and personal cookie
-- host, set the exact State hash privately and consume the row in the same
-- transaction as Connection/identity/receipt changes. No runtime EXECUTE is
-- granted. Existing app access and policies are not changed by this stage.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or writer is null or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER')
  or not exists(select 1 from pg_class where oid='public.booking_oauth_authorization_states'::regclass
    and relowner=owner_id and relrowsecurity and relforcerowsecurity)
  or has_table_privilege(writer,'public.booking_oauth_authorization_states','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(writer,'public.booking_oauth_authorization_states','SELECT,INSERT,UPDATE,REFERENCES')
  or exists(select 1 from pg_policy p where p.polrelid='public.booking_oauth_authorization_states'::regclass
    and p.polcmd in ('*','r','w') and (0=any(p.polroles) or writer=any(p.polroles))) then
  raise exception 'BOOKING_RECONNECT_STATE_PROFILE_DENIED' using errcode='42501';end if;
end $guard$;
create policy booking_reconnect_state_read on public.booking_oauth_authorization_states
 for select to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true)
  and user_id::text=current_setting('app.actor_id',true)
  and state_hash=current_setting('app.booking_reconnect_state_hash',true)
 );
create policy booking_reconnect_state_consume on public.booking_oauth_authorization_states
 for update to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true)
  and user_id::text=current_setting('app.actor_id',true)
  and state_hash=current_setting('app.booking_reconnect_state_hash',true) and consumed_at is null
 ) with check (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true)
  and user_id::text=current_setting('app.actor_id',true)
  and state_hash=current_setting('app.booking_reconnect_state_hash',true) and consumed_at is not null
 );
grant select(state_hash,nonce_hash,workspace_id,user_id,provider,return_to,expires_at,consumed_at),update(consumed_at)
 on public.booking_oauth_authorization_states to crm_booking_reconnect_writer_owner;
-- The existing tenant role may already modify its own states. The one-way
-- property above is solely for this new role; it is not a global invariant.

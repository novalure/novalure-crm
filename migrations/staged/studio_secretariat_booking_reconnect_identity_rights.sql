-- DRAFT ONLY. Separate, scoped registry rights for the NOLOGIN writer owner.
-- No caller is authenticated here: every app.* value must be derived by the
-- future writer from a verified attestation and an authenticated personal
-- session, with actual Connection/State locked in the same transaction.
-- The append-only triggers continue to protect the three registry tables.
do $guard$
declare owner_id oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner'); rel text;
begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user or writer is null
  or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member in(owner_id,writer))
  or exists(select 1 from pg_roles r where r.oid not in(owner_id,writer,session_user::regrole) and not r.rolsuper
    and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,owner_id,'MEMBER')))
  or pg_has_role(writer,owner_id,'MEMBER') or pg_has_role(owner_id,writer,'MEMBER') then
  raise exception 'BOOKING_RECONNECT_IDENTITY_PROFILE_DENIED' using errcode='42501';end if;
 foreach rel in array array['crm_secretariat_booking_microsoft_identities','crm_secretariat_booking_microsoft_identity_revocations',
   'crm_secretariat_booking_microsoft_attestations'] loop
  if not exists(select 1 from pg_class where oid=to_regclass('public.'||rel) and relowner=owner_id and relrowsecurity and relforcerowsecurity)
    or has_table_privilege(writer,'public.'||rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(writer,'public.'||rel,'SELECT,INSERT,UPDATE,REFERENCES')
    or exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||rel)
      and p.polcmd in ('*','r','a') and (0=any(p.polroles) or writer=any(p.polroles))) then
   raise exception 'BOOKING_RECONNECT_IDENTITY_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
end $guard$;
create policy booking_reconnect_identity_read on public.crm_secretariat_booking_microsoft_identities
 for select to crm_booking_reconnect_writer_owner using (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and organizer_id::text=current_setting('app.actor_id',true)
  and connection_id::text=current_setting('app.booking_reconnect_connection_id',true)
 );
create policy booking_reconnect_identity_insert on public.crm_secretariat_booking_microsoft_identities
 for insert to crm_booking_reconnect_writer_owner with check (
  session_user='novalure_app' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and organizer_id::text=current_setting('app.actor_id',true)
  and connection_id::text=current_setting('app.booking_reconnect_connection_id',true)
  and connection_revision::text=current_setting('app.booking_reconnect_new_revision',true)
  and tenant_id::text=current_setting('app.booking_reconnect_tenant_id',true)
  and object_id::text=current_setting('app.booking_reconnect_account_id',true)
  and identity_version='booking-microsoft-oidc-v1'
 );
create policy booking_reconnect_identity_revocation_read on public.crm_secretariat_booking_microsoft_identity_revocations
 for select to crm_booking_reconnect_writer_owner using (exists(select 1 from public.crm_secretariat_booking_microsoft_identities i
  where i.id=identity_id));
create policy booking_reconnect_identity_revocation_insert on public.crm_secretariat_booking_microsoft_identity_revocations
 for insert to crm_booking_reconnect_writer_owner with check (exists(select 1 from public.crm_secretariat_booking_microsoft_identities i
  where i.id=identity_id and i.connection_revision < nullif(current_setting('app.booking_reconnect_new_revision',true),'')::bigint));
create policy booking_reconnect_attestation_read on public.crm_secretariat_booking_microsoft_attestations
 for select to crm_booking_reconnect_writer_owner using (
  state_hash=current_setting('app.booking_reconnect_state_hash',true)
  and exists(select 1 from public.crm_secretariat_booking_microsoft_identities i where i.id=identity_id)
 );
create policy booking_reconnect_attestation_insert on public.crm_secretariat_booking_microsoft_attestations
 for insert to crm_booking_reconnect_writer_owner with check (
  state_hash=current_setting('app.booking_reconnect_state_hash',true)
  and nonce_hash=current_setting('app.booking_reconnect_nonce_hash',true)
  and attestation_key_id::text=current_setting('app.booking_reconnect_key_id',true)
  and exists(select 1 from public.crm_secretariat_booking_microsoft_identities i where i.id=identity_id)
 );
grant select(id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject),
 insert(id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
 on public.crm_secretariat_booking_microsoft_identities to crm_booking_reconnect_writer_owner;
grant select(identity_id,revoked_at),insert(identity_id) on public.crm_secretariat_booking_microsoft_identity_revocations to crm_booking_reconnect_writer_owner;
grant select(id,identity_id,attestation_key_id,state_hash,nonce_hash,attestation_hash,ciphertext_hash,write_payload_hash,
 target_project,target_branch,issued_at,expires_at),
 insert(id,identity_id,attestation_key_id,state_hash,nonce_hash,attestation_hash,ciphertext_hash,write_payload_hash,
 target_project,target_branch,issued_at,expires_at)
 on public.crm_secretariat_booking_microsoft_attestations to crm_booking_reconnect_writer_owner;
-- All keys, OIDC/nonce validation, exact values and post-wait checks still
-- belong to the separately qualified writer; this file supplies no EXECUTE.

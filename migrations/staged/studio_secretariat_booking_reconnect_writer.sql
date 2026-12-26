-- DRAFT ONLY. Concrete restricted reconnect transaction, deliberately not
-- installable or executable until all ACL/RLS/trigger/host boundaries are
-- qualified. Test harnesses may remove the stop only in a rollback fixture.
-- Does not call Microsoft or validate the browser cookie/ID token itself.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
    (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE') then
  raise exception 'BOOKING_RECONNECT_WRITER_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_RECONNECT_WRITER_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_reconnect_write(p_payload bytea,p_mac bytea,p_write jsonb)
returns text language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare j jsonb; w uuid; actor uuid; conn uuid; session_id uuid; state_record record;
 before_row record; actual_row record;
 projected jsonb; new_identity uuid:=gen_random_uuid(); new_receipt uuid:=gen_random_uuid();
begin
 if public.crm_booking_reconnect_check_attestation(p_payload,p_mac) is not true then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 j:=convert_from(p_payload,'UTF8')::jsonb;
 w:=(j->>'workspaceId')::uuid;actor:=(j->>'userId')::uuid;conn:=(j->>'connectionId')::uuid;
 session_id:=(j->>'authSessionId')::uuid;
 if j->>'targetProject' is distinct from current_setting('neon.project_id',true)
   or j->>'targetBranch' is distinct from current_setting('neon.branch_id',true)
   or public.crm_booking_reconnect_personal_gate(w,actor,session_id) is not true
   or public.crm_booking_reconnect_write_digest(p_write) is distinct from j->>'writePayloadHash'
   or p_write->>'workspaceId' is distinct from w::text or p_write->>'userId' is distinct from actor::text
   or p_write->>'connectionId' is distinct from conn::text
   or p_write->>'accountId' is distinct from j->>'accountId'
   or p_write->>'revision' is distinct from j->>'newRevision' then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 -- Same order as bookingResourceLock. Non-cooperating direct writes and the
 -- exact existing RLS/trigger profile remain activation blockers.
 perform pg_advisory_xact_lock_shared(hashtextextended('booking-workspace:'||w::text,0));
 perform pg_advisory_xact_lock(hashtextextended('booking:'||w::text||':'||actor::text,0));
 perform set_config('app.booking_reconnect_state_hash',j->>'stateHash',true);
 perform set_config('app.booking_reconnect_nonce_hash',j->>'nonceHash',true);
 perform set_config('app.booking_reconnect_connection_id',conn::text,true);
 perform set_config('app.booking_reconnect_expected_revision',j->>'expectedRevision',true);
 perform set_config('app.booking_reconnect_new_revision',j->>'newRevision',true);
 perform set_config('app.booking_reconnect_account_id',j->>'accountId',true);
 perform set_config('app.booking_reconnect_tenant_id',j->>'tenantId',true);
 perform set_config('app.booking_reconnect_key_id',j->>'keyId',true);
 select state_hash,nonce_hash,expires_at,consumed_at into state_record from public.booking_oauth_authorization_states
  where state_hash=j->>'stateHash' and nonce_hash=j->>'nonceHash' and workspace_id=w and user_id=actor
   and provider='microsoft' and return_to='/booking' for update;
 if not found or state_record.consumed_at is not null or state_record.expires_at<=clock_timestamp() then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 select id,workspace_id,user_id,provider,status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,
   write_calendar_id,conflict_calendar_ids,error_code,revision into before_row from public.booking_calendar_connections
  where id=conn and workspace_id=w and user_id=actor and provider='microsoft' for update;
 if not found or before_row.revision::text is distinct from j->>'expectedRevision'
   or exists(select 1 from public.booking_reservations r where r.workspace_id=w and r.organizer_id=actor
      and r.connection_id=conn and (r.state in('processing','uncertain') or (r.state='held' and r.expires_at>clock_timestamp())
        or (r.blocked_ends_at>clock_timestamp() and (r.state='confirmed' or (r.state='conflict' and r.provider_event_id is not null))))) then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 if public.crm_booking_reconnect_check_attestation(p_payload,p_mac) is not true
   or public.crm_booking_reconnect_personal_gate(w,actor,session_id) is not true
   or state_record.expires_at<=clock_timestamp() then raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 -- Previous identities are immutable. Never accept a revision at or behind a
 -- recorded identity, even if an old Tenant path has reset the Connection.
 if exists(select 1 from public.crm_secretariat_booking_microsoft_identities i
  where i.workspace_id=w and i.organizer_id=actor and i.connection_id=conn
    and i.connection_revision >= (j->>'newRevision')::bigint) then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_microsoft_identity_revocations(identity_id)
  select i.id from public.crm_secretariat_booking_microsoft_identities i
   where i.workspace_id=w and i.organizer_id=actor and i.connection_id=conn
     and i.connection_revision < (j->>'newRevision')::bigint
     and not exists(select 1 from public.crm_secretariat_booking_microsoft_identity_revocations r where r.identity_id=i.id)
  on conflict(identity_id) do nothing;
 update public.booking_calendar_connections set status='connected',account_id=p_write->>'accountId',
  account_label=p_write->>'accountLabel',encrypted_tokens=p_write->>'encryptedTokens',expires_at=(p_write->>'expiresAt')::timestamptz,
  scopes=array(select value#>>'{}' from jsonb_array_elements(p_write->'scopes') with ordinality as x(value,ord) order by ord),
  calendars=p_write->'calendars',write_calendar_id=p_write->>'writeCalendarId',
  conflict_calendar_ids=array(select value#>>'{}' from jsonb_array_elements(p_write->'conflictCalendarIds') with ordinality as x(value,ord) order by ord),
  error_code=p_write->>'errorCode',revision=(j->>'newRevision')::bigint,updated_at=clock_timestamp()
  where id=conn and workspace_id=w and user_id=actor and revision=(j->>'expectedRevision')::bigint
  returning id,workspace_id,user_id,provider,status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,
   write_calendar_id,conflict_calendar_ids,error_code,revision into actual_row;
 if not found then raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 -- Read after ordinary UPDATE triggers, not merely UPDATE ... RETURNING.
 select id,workspace_id,user_id,provider,status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,
   write_calendar_id,conflict_calendar_ids,error_code,revision into actual_row from public.booking_calendar_connections
  where id=conn and workspace_id=w and user_id=actor;
 if not found or actual_row.expires_at is null or date_trunc('milliseconds',actual_row.expires_at)<>actual_row.expires_at then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 projected:=jsonb_build_object('workspaceId',actual_row.workspace_id::text,'userId',actual_row.user_id::text,
  'connectionId',actual_row.id::text,'provider',actual_row.provider,'status',actual_row.status,'accountId',actual_row.account_id,
  'accountLabel',actual_row.account_label,'encryptedTokens',actual_row.encrypted_tokens,
  'expiresAt',to_char(actual_row.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'scopes',to_jsonb(actual_row.scopes),'calendars',actual_row.calendars,'writeCalendarId',actual_row.write_calendar_id,
  'conflictCalendarIds',to_jsonb(actual_row.conflict_calendar_ids),'errorCode',actual_row.error_code,'revision',actual_row.revision);
 if public.crm_booking_reconnect_write_digest(projected) is distinct from j->>'writePayloadHash' then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 update public.booking_oauth_authorization_states set consumed_at=clock_timestamp()
  where state_hash=j->>'stateHash' and nonce_hash=j->>'nonceHash' and consumed_at is null and expires_at>clock_timestamp();
 if not found then raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_microsoft_identities
  (id,workspace_id,organizer_id,connection_id,connection_revision,identity_version,tenant_id,object_id,subject)
  values(new_identity,w,actor,conn,(j->>'newRevision')::bigint,'booking-microsoft-oidc-v1',
   (j->>'tenantId')::uuid,(j->>'objectId')::uuid,j->>'subject');
 insert into public.crm_secretariat_booking_microsoft_attestations
  (id,identity_id,attestation_key_id,state_hash,nonce_hash,attestation_hash,ciphertext_hash,write_payload_hash,target_project,target_branch,issued_at,expires_at)
  values(new_receipt,new_identity,(j->>'keyId')::uuid,j->>'stateHash',j->>'nonceHash',
   encode(public.digest(p_payload,'sha256'),'hex'),encode(public.digest(convert_to(actual_row.encrypted_tokens,'UTF8'),'sha256'),'hex'),
   j->>'writePayloadHash',j->>'targetProject',j->>'targetBranch',to_timestamp((j->>'issuedAt')::double precision),to_timestamp((j->>'expiresAt')::double precision));
 insert into public.audit_logs(workspace_id,actor_user_id,action,entity_type,entity_id,after)
  values(w,actor,'booking.calendar.connected','booking_calendar_connection',conn,jsonb_build_object('provider','microsoft'));
 -- Check the actually visible State after ordinary State/receipt triggers.
 select state_hash,nonce_hash,expires_at,consumed_at into state_record from public.booking_oauth_authorization_states
  where state_hash=j->>'stateHash' and nonce_hash=j->>'nonceHash' and workspace_id=w and user_id=actor
   and provider='microsoft' and return_to='/booking';
 if not found or state_record.consumed_at is null or state_record.consumed_at>clock_timestamp()
   or state_record.expires_at<=clock_timestamp() then raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 -- Recheck after potentially waiting INSERTs. A successful return is not a
 -- commit acknowledgement; unknown commit must never trigger blind reissue.
 if public.crm_booking_reconnect_check_attestation(p_payload,p_mac) is not true
   or public.crm_booking_reconnect_personal_gate(w,actor,session_id) is not true
   or state_record.expires_at<=clock_timestamp() then raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 -- Receipt/State triggers may also write the row; compare again after them.
 select id,workspace_id,user_id,provider,status,account_id,account_label,encrypted_tokens,expires_at,scopes,calendars,
   write_calendar_id,conflict_calendar_ids,error_code,revision into actual_row from public.booking_calendar_connections
  where id=conn and workspace_id=w and user_id=actor;
 if not found or actual_row.expires_at is null or date_trunc('milliseconds',actual_row.expires_at)<>actual_row.expires_at then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 projected:=jsonb_build_object('workspaceId',actual_row.workspace_id::text,'userId',actual_row.user_id::text,
  'connectionId',actual_row.id::text,'provider',actual_row.provider,'status',actual_row.status,'accountId',actual_row.account_id,
  'accountLabel',actual_row.account_label,'encryptedTokens',actual_row.encrypted_tokens,
  'expiresAt',to_char(actual_row.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'scopes',to_jsonb(actual_row.scopes),'calendars',actual_row.calendars,'writeCalendarId',actual_row.write_calendar_id,
  'conflictCalendarIds',to_jsonb(actual_row.conflict_calendar_ids),'errorCode',actual_row.error_code,'revision',actual_row.revision);
 if public.crm_booking_reconnect_write_digest(projected) is distinct from j->>'writePayloadHash' then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 if exists(select 1 from public.crm_secretariat_booking_microsoft_identity_revocations r where r.identity_id=new_identity)
  or exists(select 1 from public.crm_secretariat_booking_microsoft_identities i
  where i.workspace_id=w and i.organizer_id=actor and i.connection_id=conn
   and i.connection_revision < (j->>'newRevision')::bigint
   and not exists(select 1 from public.crm_secretariat_booking_microsoft_identity_revocations r where r.identity_id=i.id)) then
  raise exception 'BOOKING_RECONNECT_DENIED' using errcode='42501';end if;
 return 'CREATED';
end $fn$;
revoke all on function public.crm_booking_reconnect_write(bytea,bytea,jsonb) from public,novalure_app,novalure_tenant_app;
-- No runtime EXECUTE. Unique State/nonce receipts reject repeats; a qualified
-- read-only recovery RPC for an uncertain commit is still required.

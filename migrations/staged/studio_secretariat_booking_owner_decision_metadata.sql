-- DRAFT ONLY. Separate metadata-owner phase; no runtime GRANT or route.
-- Requires the reviewed pilot tables and a separately verified installation
-- profile. The Owner UI must show and explicitly confirm these exact bytes.
do $guard$
begin
 if current_user <> 'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or to_regclass('public.crm_secretariat_booking_pilot_grants') is null
   or not has_schema_privilege(current_user,'public','CREATE')
 then raise exception 'SECRETARIAT_DECISION_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create table public.crm_secretariat_booking_owner_decisions (
 grant_id uuid primary key references public.crm_secretariat_booking_pilot_grants(id),
 decision_id uuid not null unique, decision_hash text not null check(decision_hash~'^[a-f0-9]{64}$'),
 owner_user_id uuid not null, owner_identity_id uuid not null, owner_session_id uuid not null,
 owner_prepared_at timestamptz not null, valid_until timestamptz not null check(isfinite(valid_until)),
 followup_receipt_id uuid not null, followup_command_digest text not null check(followup_command_digest~'^[a-f0-9]{64}$'),
 recorded_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_booking_owner_decisions enable row level security;
alter table public.crm_secretariat_booking_owner_decisions force row level security;
create policy secretariat_decision_metadata on public.crm_secretariat_booking_owner_decisions to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_owner_decisions from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on public.crm_secretariat_booking_owner_decisions from novalure_secretariat_booking_executor';
 end if;
end $acl$;
create trigger secretariat_decision_immutable before update or delete on public.crm_secretariat_booking_owner_decisions
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_decision_no_truncate before truncate on public.crm_secretariat_booking_owner_decisions
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();

-- Callable only by the separately installed human-Owner gate. It compares all
-- actual grant fields with the approved document and hashes its exact UTF-8
-- bytes, not a caller-supplied digest. No contact address is stored or emitted.
create function public.crm_secretariat_booking_record_owner_decision(p_grant uuid,p_bytes text,
 p_owner uuid,p_identity uuid,p_session uuid,p_auth_deadline timestamptz) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; d jsonb; expected jsonb; decided timestamptz; digest_hex text; publication_title text; recipient_email text;
 target_deadline timestamptz; source_deadline timestamptz; valid_until timestamptz; stored_deadline timestamptz; followup record;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_grant is null or p_owner is null or p_identity is null or p_session is null
   or p_auth_deadline is null or not isfinite(p_auth_deadline) or p_auth_deadline<=clock_timestamp()
   or p_bytes is null or octet_length(p_bytes)>20000 then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 d:=p_bytes::jsonb;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
   and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and appointment_kind='teams'
   and workspace_id::text=current_setting('app.tenant_id',true) and revoked_at is null
   and original_accepted_at=date_trunc('milliseconds',original_accepted_at)
   and selected_start=date_trunc('milliseconds',selected_start) and selected_end=date_trunc('milliseconds',selected_end)
   and not_before=date_trunc('milliseconds',not_before) and expires_at=date_trunc('milliseconds',expires_at)
   and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or p_owner::text is distinct from current_setting('app.actor_id',true) then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 -- Use the separately qualified personal-Owner RLS policy, never a service
 -- actor substitution or a title taken from the caller's decision body.
 if to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)') is null
   or (nullif(current_setting('app.secretariat_owner_grant',true),'') is not null and current_setting('app.secretariat_owner_grant',true) is distinct from g.id::text)
   or (nullif(current_setting('app.secretariat_owner_identity',true),'') is not null and current_setting('app.secretariat_owner_identity',true) is distinct from p_identity::text)
   or (nullif(current_setting('app.secretariat_owner_session',true),'') is not null and current_setting('app.secretariat_owner_session',true) is distinct from p_session::text) then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 perform set_config('app.secretariat_owner_grant',g.id::text,true);
 perform set_config('app.secretariat_owner_identity',p_identity::text,true);
 perform set_config('app.secretariat_owner_session',p_session::text,true);
 select config->>'title' into publication_title from public.booking_publications
   where id=g.publication_id and workspace_id=g.workspace_id and revision=g.publication_revision and enabled
     and jsonb_typeof(config->'title')='string' for share;
 if not found or publication_title is distinct from g.event_title
   or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true
   or g.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 if to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 select lower(c.email collate "C"),t.expires_at into recipient_email,target_deadline from public.crm_secretariat_booking_test_targets t
   join public.contacts c on c.id=t.target_contact_id and c.workspace_id=g.workspace_id
   where t.grant_id=g.id and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
     and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
     and c.email is not null and length(c.email) between 1 and 254 and c.email~'^[!-~]+$'
     and c.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$' for share of t,c;
 if not found or encode(public.digest(convert_to(recipient_email,'UTF8'),'sha256'),'hex') is distinct from g.test_recipient_digest
   or g.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 if not exists(select 1 from pg_catalog.pg_proc f join pg_catalog.pg_class t on t.oid='public.workspace_users'::regclass
    where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text)')
      and f.proowner=t.relowner and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
      and f.prorettype='boolean'::regtype and f.pronargs=6 and f.proconfig=ARRAY['search_path=pg_catalog, public']
      and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql') and has_function_privilege(current_user,f.oid,'EXECUTE')
      and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='b6fb3a9d4d931f3aa747e06d1038c1d7e0123d48713a7b7ce8f9ca5e1852a689'
      and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) acl where acl.grantee not in(f.proowner,current_user::regrole)))
   or public.crm_secretariat_booking_owner_organizer_gate(g.id,p_owner,p_identity,p_session,g.organizer_id,g.organizer_name) is not true
   or g.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 decided:=(d->>'ownerPreparedAt')::timestamptz;
 if decided is null or decided>clock_timestamp() or decided<clock_timestamp()-interval '5 minutes'
   or d->>'ownerPreparedAt' is distinct from to_char(decided at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 expected:=jsonb_build_object(
  'contractVersion','crm-secretariat-booking-test-decision-v2','mode','test','grantId',g.id,'decisionId',g.decision_id,
  'principalId',g.principal_id,'delegationKeyDigest',encode(public.digest(decode(translate(g.delegation_public_key,'-_','+/')||'=','base64'),'sha256'),'hex'),
  'ownerUserId',p_owner,'ownerIdentityId',p_identity,'ownerSessionId',p_session,'ownerPreparedAt',d->>'ownerPreparedAt',
  'workspaceId',g.workspace_id,'projectId',g.project_id,'actorUserId',g.actor_user_id,'sourceGrantId',g.source_grant_id,
  'originalOperationId',g.original_operation_id,'originalRevision',g.original_revision,'originalPayloadHash',g.original_payload_hash,
  'originalLeadId',g.original_lead_id,'originalSubmissionId',g.original_submission_id,'originalContactId',g.original_contact_id,
  'originalAcceptedAt',to_char(g.original_accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'targetContactId',g.target_contact_id,'testRecipientDigest',g.test_recipient_digest,'testConsent',true,'organizerId',g.organizer_id,'organizerName',g.organizer_name,'publicationId',g.publication_id,'publicationRevision',g.publication_revision,'appointmentTypeId',g.appointment_type_id,
  'connectionId',g.connection_id,'connectionRevision',g.connection_revision,'calendarId',g.calendar_id,'appointmentKind',g.appointment_kind,'eventTitle',g.event_title,
  'selectedStart',to_char(g.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'selectedEnd',to_char(g.selected_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'availabilityDate',to_char(g.availability_date,'YYYY-MM-DD'),'timeZone',g.time_zone,'consentReference',g.consent_reference,
  'summaryDigest',g.summary_digest,'holdKey',g.hold_key,'receiverDeploymentId',g.receiver_deployment_id,'receiverRevision',g.receiver_revision,
  'notBefore',to_char(g.not_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'expiresAt',to_char(g.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
 if d is distinct from expected or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,
   g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,
   g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
   g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 -- Source proof may have waited on a lock. A lock cannot stop wall-clock expiry.
 if g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp()
   or decided>clock_timestamp() or decided<clock_timestamp()-interval '5 minutes'
   or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,
     g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,
     g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
     g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 if g.expires_at<=clock_timestamp() or decided<clock_timestamp()-interval '5 minutes'
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp()) then
   raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 select least(s.expires_at,s.owner_test_expires_at,sd.expires_at,sp.expires_at) into source_deadline
  from public.crm_studio_source_grants s join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
  join public.crm_studio_service_principals sp on sp.id=sd.workload_id where s.id=g.source_grant_id and s.workload_id=g.principal_id;
 if not found or source_deadline is null then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 valid_until:=date_trunc('milliseconds',least(g.expires_at,target_deadline,source_deadline,p_auth_deadline,decided+interval '5 minutes'));
 if valid_until<=clock_timestamp() then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 digest_hex:=encode(public.digest(convert_to(p_bytes,'UTF8'),'sha256'),'hex');
 -- Preserve the historical Sales outcome. This decision applies only to its
 -- synthetic original and cannot turn the lead into a qualified customer.
 select r.id,r.request_hash into followup from public.crm_command_receipts r
 join public.leads l on l.id=r.resource_id and l.project_id=r.project_id and l.workspace_id=r.workspace_id
 join public.form_submissions fs on fs.id=g.original_submission_id and fs.workspace_id=r.workspace_id
   and fs.project_id=r.project_id and fs.lead_id=l.id and fs.contact_id=g.original_contact_id and fs.mode='test'
 where r.workspace_id=g.workspace_id and r.project_id=g.project_id and r.resource_id=g.original_lead_id
   and r.operation='studio.followup.confirm'
   and r.idempotency_key=public.crm_studio_followup_uuid('crm-studio-followup-v1:effect',g.original_operation_id)::text
   and r.response->>'status'='COMMITTED' and r.response->'persisted'='true'::jsonb
   and r.response#>>'{receipt,receiptId}'=r.id::text and r.response#>>'{receipt,commandDigest}'=r.request_hash
   and r.response#>>'{receipt,leadVersion}'=l.version::text and l.contact_id=g.original_contact_id
   and l.metadata#>>'{studioFollowup,qualification,outcome}'='needs_information'
   and l.metadata#>>'{studioFollowup,commandDigest}'=r.request_hash
   and l.metadata#>'{studioFollowup,original}'=r.response#>'{receipt,original}'
   and r.response#>'{receipt,original}'=jsonb_build_object('operationId',g.original_operation_id,'revision',g.original_revision,
     'payloadHash',g.original_payload_hash,'leadId',g.original_lead_id,'submissionId',g.original_submission_id,
     'acceptedAt',expected->>'originalAcceptedAt') for share of l,fs;
 if not found then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_owner_decisions(grant_id,decision_id,decision_hash,owner_user_id,owner_identity_id,owner_session_id,owner_prepared_at,valid_until,followup_receipt_id,followup_command_digest)
 values(g.id,g.decision_id,digest_hex,p_owner,p_identity,p_session,decided,valid_until,followup.id,followup.request_hash)
 on conflict (grant_id) do nothing;
 if not found then
   -- A replay can observe only its own immutable decision and receipt.
   -- Keep the original deadline even if the session has since been extended.
   select d.valid_until into stored_deadline
     from public.crm_secretariat_booking_owner_decisions d
     join public.crm_secretariat_booking_owner_test_consents c using(grant_id)
     where d.grant_id=g.id and d.decision_id=g.decision_id and d.decision_hash=digest_hex
       and d.followup_receipt_id=followup.id and d.followup_command_digest=followup.request_hash
       and d.owner_user_id=p_owner and d.owner_identity_id=p_identity and d.owner_session_id=p_session
       and d.owner_prepared_at=decided and c.decision_hash=digest_hex and c.consent_reference=g.consent_reference
       and c.owner_user_id=p_owner and c.owner_identity_id=p_identity and c.owner_session_id=p_session
       and c.target_contact_id=g.target_contact_id and c.recipient_digest=g.test_recipient_digest
       and c.purpose='SYNTHETIC_INTERNAL_TEST';
   if not found then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
   valid_until:=least(valid_until,stored_deadline);
 else
 insert into public.crm_secretariat_booking_owner_test_consents(grant_id,consent_reference,decision_hash,target_contact_id,recipient_digest,
   owner_user_id,owner_identity_id,owner_session_id)
 values(g.id,g.consent_reference,digest_hex,g.target_contact_id,g.test_recipient_digest,p_owner,p_identity,p_session);
 end if;
 -- Target authorization and the personal session can expire while a source
 -- or uniqueness lock waits; roll back both records on any late failure.
 if valid_until<=clock_timestamp() or g.expires_at<=clock_timestamp() or decided<clock_timestamp()-interval '5 minutes'
   or not exists(select 1 from public.crm_secretariat_booking_test_targets t where t.grant_id=g.id
      and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
      and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp())
   or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true
   or g.expires_at<=clock_timestamp()
   or not exists(select 1 from public.crm_secretariat_booking_test_targets t where t.grant_id=g.id
      and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
      and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp())
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp())
 then raise exception 'SECRETARIAT_DECISION_DENIED' using errcode='42501';end if;
 return jsonb_build_object('decisionHash',digest_hex,'validUntil',to_char(valid_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $fn$;
revoke all on function public.crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid,timestamptz) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid,timestamptz) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- Deliberately no EXECUTE grant yet. A separately reviewed owner installer must
-- grant only the non-login identity-owner role, never the runtime role.

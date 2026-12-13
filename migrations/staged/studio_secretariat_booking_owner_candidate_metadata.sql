-- DRAFT ONLY. Private Owner candidate and exact protected test-recipient read.
-- This returns a proposed decision, not a confirmation or authority. No
-- runtime EXECUTE; the real host must authenticate the personal session, send
-- this only to that Owner with no-store, and never log the address or digest.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)') is null then
  raise exception 'SECRETARIAT_OWNER_CANDIDATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_candidate_metadata(p_grant uuid,p_owner uuid,p_identity uuid,p_session uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; prepared timestamptz; recipient_email text; publication_title text; target_deadline timestamptz; valid_until timestamptz; candidate jsonb;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_grant is null or p_owner is null or p_identity is null or p_session is null then return null;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
  and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and p_owner::text=current_setting('app.actor_id',true)
  and appointment_kind='teams' and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true then return null;end if;
 if (nullif(current_setting('app.secretariat_owner_grant',true),'') is not null and current_setting('app.secretariat_owner_grant',true) is distinct from g.id::text)
   or (nullif(current_setting('app.secretariat_owner_identity',true),'') is not null and current_setting('app.secretariat_owner_identity',true) is distinct from p_identity::text)
   or (nullif(current_setting('app.secretariat_owner_session',true),'') is not null and current_setting('app.secretariat_owner_session',true) is distinct from p_session::text) then return null;end if;
 perform set_config('app.secretariat_owner_grant',g.id::text,true);
 perform set_config('app.secretariat_owner_identity',p_identity::text,true);
 perform set_config('app.secretariat_owner_session',p_session::text,true);
 select config->>'title' into publication_title from public.booking_publications where id=g.publication_id and workspace_id=g.workspace_id
  and revision=g.publication_revision and enabled and jsonb_typeof(config->'title')='string' for share;
 if not found or publication_title is distinct from g.event_title then return null;end if;
 select lower(c.email collate "C"),t.expires_at into recipient_email,target_deadline from public.crm_secretariat_booking_test_targets t
  join public.contacts c on c.id=t.target_contact_id and c.workspace_id=g.workspace_id
  where t.grant_id=g.id and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
    and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
    and c.email is not null and length(c.email) between 1 and 254 and c.email~'^[!-~]+$' and c.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$' for share of t,c;
 if not found or encode(public.digest(convert_to(recipient_email,'UTF8'),'sha256'),'hex') is distinct from g.test_recipient_digest then return null;end if;
 if not exists(select 1 from pg_catalog.pg_proc f join pg_catalog.pg_class t on t.oid='public.workspace_users'::regclass
    where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text)')
      and f.proowner=t.relowner and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
      and f.prorettype='boolean'::regtype and f.pronargs=6 and f.proconfig=ARRAY['search_path=pg_catalog, public']
      and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql') and has_function_privilege(current_user,f.oid,'EXECUTE')
      and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='b6fb3a9d4d931f3aa747e06d1038c1d7e0123d48713a7b7ce8f9ca5e1852a689'
      and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) acl where acl.grantee not in(f.proowner,current_user::regrole)))
   or public.crm_secretariat_booking_owner_organizer_gate(g.id,p_owner,p_identity,p_session,g.organizer_id,g.organizer_name) is not true
   or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.original_operation_id,
     g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true
   or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true
   or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp()
   or g.original_accepted_at<>date_trunc('milliseconds',g.original_accepted_at)
   or g.selected_start<>date_trunc('milliseconds',g.selected_start) or g.selected_end<>date_trunc('milliseconds',g.selected_end)
   or g.not_before<>date_trunc('milliseconds',g.not_before) or g.expires_at<>date_trunc('milliseconds',g.expires_at)
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp()) then return null;end if;
 select least(g.expires_at,target_deadline,s.expires_at,s.owner_test_expires_at,sd.expires_at,sp.expires_at) into valid_until
  from public.crm_studio_source_grants s join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
  join public.crm_studio_service_principals sp on sp.id=sd.workload_id
  where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
    and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
    and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
    and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp();
 if not found or valid_until<=clock_timestamp() then return null;end if;
 prepared:=date_trunc('milliseconds',clock_timestamp());
 valid_until:=least(valid_until,prepared+interval '5 minutes');
 candidate:=jsonb_build_object(
  'contractVersion','crm-secretariat-booking-test-decision-v2','mode','test','grantId',g.id,'decisionId',g.decision_id,
  'principalId',g.principal_id,'delegationKeyDigest',encode(public.digest(decode(translate(g.delegation_public_key,'-_','+/')||'=','base64'),'sha256'),'hex'),
  'ownerUserId',p_owner,'ownerIdentityId',p_identity,'ownerSessionId',p_session,'ownerPreparedAt',to_char(prepared at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'workspaceId',g.workspace_id,'projectId',g.project_id,'actorUserId',g.actor_user_id,'sourceGrantId',g.source_grant_id,
  'originalOperationId',g.original_operation_id,'originalRevision',g.original_revision,'originalPayloadHash',g.original_payload_hash,
  'originalLeadId',g.original_lead_id,'originalSubmissionId',g.original_submission_id,'originalContactId',g.original_contact_id,
  'originalAcceptedAt',to_char(g.original_accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'targetContactId',g.target_contact_id,'testRecipientDigest',g.test_recipient_digest,'testConsent',true,'organizerId',g.organizer_id,'organizerName',g.organizer_name,
  'publicationId',g.publication_id,'publicationRevision',g.publication_revision,'appointmentTypeId',g.appointment_type_id,
  'connectionId',g.connection_id,'connectionRevision',g.connection_revision,'calendarId',g.calendar_id,'appointmentKind',g.appointment_kind,'eventTitle',g.event_title,
  'selectedStart',to_char(g.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'selectedEnd',to_char(g.selected_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'availabilityDate',to_char(g.availability_date,'YYYY-MM-DD'),'timeZone',g.time_zone,'consentReference',g.consent_reference,
  'summaryDigest',g.summary_digest,'holdKey',g.hold_key,'receiverDeploymentId',g.receiver_deployment_id,'receiverRevision',g.receiver_revision,
  'notBefore',to_char(g.not_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'expiresAt',to_char(g.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
 return jsonb_build_object('candidate',candidate,'recipientEmail',recipient_email,'validUntil',valid_until);
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$
declare identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
begin
 if identity_owner is null then raise exception 'SECRETARIAT_OWNER_CANDIDATE_ACL_DENIED' using errcode='42501';end if;
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid) to crm_website_sales_service_identity_owner;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid)'::regprocedure
    and a.grantee not in(f.proowner,identity_owner))
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,identity_owner)
    and not r.rolsuper and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_CANDIDATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

-- DRAFT ONLY: no runtime EXECUTE, role creation, or change to an existing
-- function. This narrow source check uses the real dedicated session identity;
-- it neither authenticates a workload token nor authorizes a booking effect.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_owner_decisions') is null
   or not exists(select 1 from pg_attribute where attrelid=to_regclass('public.crm_secretariat_booking_owner_decisions')
        and attname='valid_until' and atttypid='timestamptz'::regtype and attnotnull and not attisdropped)
   or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null
   or to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regclass('public.crm_studio_source_receipts') is null
   or to_regclass('public.crm_studio_service_delegations') is null
 then raise exception 'SECRETARIAT_SOURCE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create function public.crm_secretariat_booking_executor_source(p_grant uuid,p_hash text,p_principal uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; src public.crm_studio_source_grants;
 dep public.crm_studio_service_delegations; principal public.crm_studio_service_principals;
 r public.crm_studio_source_receipts; boundary bigint; verified bigint; target_deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_grant is null or p_principal is null or p_hash is null or p_hash!~'^[a-f0-9]{64}$' then return false;end if;
 select a.* into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id
   where a.id=p_grant and a.principal_id=p_principal and d.decision_hash=p_hash and d.valid_until>clock_timestamp()
     and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and a.appointment_kind='teams'
     and a.workspace_id::text=current_setting('app.tenant_id',true) and a.actor_user_id::text=current_setting('app.actor_id',true)
     and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,d;
 if not found then return false;end if;
 if to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null then return false;end if;
 select t.expires_at into target_deadline from public.crm_secretariat_booking_test_targets t
  join public.crm_secretariat_booking_owner_test_consents consent on consent.grant_id=t.grant_id
  join public.crm_secretariat_booking_owner_decisions decision on decision.grant_id=t.grant_id
  join public.contacts target on target.id=t.target_contact_id and target.workspace_id=g.workspace_id
  where t.grant_id=g.id and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
    and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
    and consent.consent_reference=g.consent_reference and consent.target_contact_id=g.target_contact_id
    and consent.recipient_digest=g.test_recipient_digest and consent.decision_hash=p_hash
    and consent.purpose='SYNTHETIC_INTERNAL_TEST' and decision.decision_hash=p_hash and decision.valid_until>clock_timestamp()
    and consent.owner_user_id=decision.owner_user_id and consent.owner_identity_id=decision.owner_identity_id
    and consent.owner_session_id=decision.owner_session_id and target.email is not null
    and length(target.email) between 1 and 254 and target.email~'^[!-~]+$' and target.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$'
    and encode(public.digest(convert_to(lower(target.email collate "C"),'UTF8'),'sha256'),'hex')=g.test_recipient_digest
    for share of t,consent,decision,target;
 if not found or target_deadline<=clock_timestamp() then return false;end if;
 -- Lock the same principal/delegation/source chain used by Studio, without
 -- calling helpers that require session_user='novalure_app'.
 select * into principal from public.crm_studio_service_principals where id=g.principal_id for share;
 if not found then return false;end if;
 select * into src from public.crm_studio_source_grants where id=g.source_grant_id and workload_id=principal.id;
 if not found or src.studio_delegation_id is null then return false;end if;
 select * into dep from public.crm_studio_service_delegations where id=src.studio_delegation_id and workload_id=principal.id for share;
 if not found then return false;end if;
 select * into src from public.crm_studio_source_grants where id=g.source_grant_id and workload_id=principal.id
   and studio_delegation_id=dep.id for share;
 if not found then return false;end if;
 select starts_after into boundary from public.crm_studio_source_activation where profile='production'
   and database_project=current_setting('neon.project_id',true) and database_branch=current_setting('neon.branch_id',true) for share;
 if not found then return false;end if;
 select * into r from public.crm_studio_source_receipts where workspace_id=g.workspace_id and operation_id=g.original_operation_id
   and revision=g.original_revision and payload_hash=g.original_payload_hash and lead_id=g.original_lead_id
   and submission_id=g.original_submission_id and source_seq>boundary and synthetic_test
   and date_trunc('milliseconds',accepted_at)=g.original_accepted_at for share;
 if not found or r.owner_test_verification is null or (r.owner_test_verification->>'verifiedAtMs') is null
   or (r.owner_test_verification->>'verifiedAtMs') !~ '^[0-9]{1,16}$' then return false;end if;
 verified:=(r.owner_test_verification->>'verifiedAtMs')::bigint;
 if verified<floor(extract(epoch from r.accepted_at)*1000)::bigint or verified>floor(extract(epoch from clock_timestamp())*1000)::bigint then return false;end if;
 if public.crm_studio_service_actor_matches(g.workspace_id,g.actor_user_id,g.project_id,true) is not true then return false;end if;
 -- Recheck every time-limited authority after all potentially blocking locks.
 if g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp()
   or not exists(select 1 from public.crm_secretariat_booking_owner_decisions d where d.grant_id=g.id and d.decision_id=g.decision_id
     and d.decision_hash=p_hash and d.valid_until>clock_timestamp())
   or principal.workspace_id is distinct from g.workspace_id or principal.actor_user_id is distinct from g.actor_user_id
   or principal.revoked_at is not null or principal.disabled or principal.kill_switch_active
   or principal.not_before>clock_timestamp() or principal.expires_at<=clock_timestamp()
   or dep.workspace_id is distinct from g.workspace_id or dep.actor_user_id is distinct from g.actor_user_id
   or dep.project_id is distinct from g.project_id or dep.effect_authority_class is distinct from 'STUDIO_READ'
   or not('crm.studio.source.read'=any(dep.scopes)) or dep.revoked_at is not null or dep.disabled
   or dep.not_before>clock_timestamp() or dep.expires_at<=clock_timestamp()
   or dep.receiver_deployment_id is distinct from g.receiver_deployment_id or dep.receiver_revision is distinct from g.receiver_revision
   or src.principal_kind is distinct from 'STUDIO_SERVICE' or src.workspace_id is distinct from g.workspace_id
   or src.crm_project_id is distinct from g.project_id or src.receiver_project is distinct from dep.receiver_project
   or src.deployment_id is distinct from g.receiver_deployment_id or src.revision is distinct from g.receiver_revision
   or src.revoked_at is not null or src.expires_at<=clock_timestamp() or src.owner_test_expires_at is null
   or src.owner_test_expires_at<=clock_timestamp() or src.owner_test_operation_id is distinct from g.original_operation_id
   or src.owner_test_revision is distinct from g.original_revision or src.owner_test_payload_hash is distinct from g.original_payload_hash
 then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_source(uuid,text,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_source(uuid,text,uuid) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- A future separately reviewed migration may grant this one function to the
-- dedicated executor only after its membership/ACL profile and trust boundary
-- are independently proven. The function itself has no booking side effect.

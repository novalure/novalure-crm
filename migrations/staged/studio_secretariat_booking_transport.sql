-- DRAFT ONLY: no runtime EXECUTE, no session issuer and no booking effect.
-- The protected host must authenticate workload, lock/read the dedicated key,
-- verify the actual decision and Ed25519 signature, then consume the nonce in
-- the same transaction. These SQL functions do not verify a signature.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_owner_decisions') is null
 then raise exception 'SECRETARIAT_TRANSPORT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create table public.crm_secretariat_booking_transport_nonces (
 grant_id uuid not null references public.crm_secretariat_booking_pilot_grants(id),
 nonce uuid not null,decision_hash text not null check(decision_hash~'^[a-f0-9]{64}$'),
 request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
 transaction_id xid8 not null default pg_current_xact_id(),
 expires_at timestamptz not null,recorded_at timestamptz not null default clock_timestamp(),
 primary key(grant_id,nonce)
);
alter table public.crm_secretariat_booking_transport_nonces enable row level security;
alter table public.crm_secretariat_booking_transport_nonces force row level security;
create policy secretariat_transport_metadata on public.crm_secretariat_booking_transport_nonces to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_transport_nonces from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on public.crm_secretariat_booking_transport_nonces from novalure_secretariat_booking_executor';
 end if;
end $acl$;
create trigger secretariat_transport_immutable before update or delete on public.crm_secretariat_booking_transport_nonces
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_transport_no_truncate before truncate on public.crm_secretariat_booking_transport_nonces
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();

create function public.crm_secretariat_booking_lock_transport(p_grant uuid,p_hash text) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; target_deadline timestamptz;
begin
 if session_user<>'novalure_app' or p_grant is null or p_hash is null or p_hash!~'^[a-f0-9]{64}$' then return null;end if;
 select a.* into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id
   where a.id=p_grant and d.decision_hash=p_hash and d.valid_until>clock_timestamp() and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and a.appointment_kind='teams'
     and a.workspace_id::text=current_setting('app.tenant_id',true) and a.actor_user_id::text=current_setting('app.actor_id',true)
     and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,d;
 if not found then return null;end if;
 if to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null then return null;end if;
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
 if not found or target_deadline<=clock_timestamp() then return null;end if;
 perform 1 from public.crm_studio_service_principals p where p.id=g.principal_id and p.workspace_id=g.workspace_id
   and p.actor_user_id=g.actor_user_id and p.revoked_at is null and not p.disabled and not p.kill_switch_active
   and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp() for share;
 if not found or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,
   g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,
   g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
   g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true then return null;end if;
 -- Revalidate after the source matcher, which may have waited for locks.
 perform 1 from public.crm_studio_service_principals p where p.id=g.principal_id and p.workspace_id=g.workspace_id
   and p.actor_user_id=g.actor_user_id and p.revoked_at is null and not p.disabled and not p.kill_switch_active
   and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp();
 if not found or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp()
   or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,
     g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,
     g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
     g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true then return null;end if;
 perform 1 from public.crm_studio_service_principals p where p.id=g.principal_id and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp();
 if not found or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp()
   or not exists(select 1 from public.crm_secretariat_booking_owner_decisions d where d.grant_id=g.id and d.decision_id=g.decision_id
     and d.decision_hash=p_hash and d.valid_until>clock_timestamp())
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp()) then return null;end if;
 return g.delegation_public_key;
end $fn$;

create function public.crm_secretariat_booking_consume_nonce(p_grant uuid,p_hash text,p_request_hash text,p_nonce uuid,p_expires bigint)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare key_value text; inserted boolean; grant_expiry timestamptz; checked_at timestamptz:=clock_timestamp();
begin
 if p_nonce is null or p_request_hash is null or p_request_hash!~'^[a-f0-9]{64}$' or p_expires is null or p_expires<=floor(extract(epoch from checked_at))
   or p_expires>floor(extract(epoch from checked_at))+300 then return false;end if;
 key_value:=public.crm_secretariat_booking_lock_transport(p_grant,p_hash);
 if key_value is null then return false;end if;
 select expires_at into grant_expiry from public.crm_secretariat_booking_pilot_grants where id=p_grant;
 if grant_expiry is null or to_timestamp(p_expires::double precision)>grant_expiry or to_timestamp(p_expires::double precision)<=clock_timestamp() then return false;end if;
 insert into public.crm_secretariat_booking_transport_nonces(grant_id,nonce,decision_hash,request_hash,expires_at)
   values(p_grant,p_nonce,p_hash,p_request_hash,to_timestamp(p_expires::double precision)) on conflict(grant_id,nonce) do nothing returning true into inserted;
 if coalesce(inserted,false) and (to_timestamp(p_expires::double precision)<=clock_timestamp()
   or public.crm_secretariat_booking_lock_transport(p_grant,p_hash) is distinct from key_value
   or to_timestamp(p_expires::double precision)<=clock_timestamp()) then
   -- A late failure must roll back this statement, including nonce insertion.
   raise exception 'SECRETARIAT_TRANSPORT_EXPIRED' using errcode='42501';end if;
 return coalesce(inserted,false);
end $fn$;
revoke all on function public.crm_secretariat_booking_lock_transport(uuid,text),
 public.crm_secretariat_booking_consume_nonce(uuid,text,text,uuid,bigint) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_lock_transport(uuid,text), public.crm_secretariat_booking_consume_nonce(uuid,text,text,uuid,bigint) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

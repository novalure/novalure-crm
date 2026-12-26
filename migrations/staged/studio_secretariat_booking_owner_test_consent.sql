-- DRAFT ONLY. Evidence of an Owner-confirmed INTERNAL SYNTHETIC TEST, not
-- consent from the recipient or permission for customer/business contacts.
-- No address, runtime grant, issuer or provider operation is created here.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_owner_decisions') is null
   or to_regprocedure('public.crm_secretariat_booking_pilot_keep_binding()') is null then
  raise exception 'SECRETARIAT_TEST_CONSENT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
-- Separately administered, revocable internal-test target authorization. A
-- future protected operator issuance process must prove its origin; merely
-- inserting a row is not evidence that a real address was authorized.
create table public.crm_secretariat_booking_test_targets (
 grant_id uuid primary key references public.crm_secretariat_booking_pilot_grants(id),
 target_contact_id uuid not null, recipient_digest text not null check(recipient_digest~'^[a-f0-9]{64}$'),
 operator_reference uuid not null, not_before timestamptz not null check(isfinite(not_before)),
 expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before), revoked_at timestamptz,
 purpose text not null default 'SYNTHETIC_INTERNAL_TEST' check(purpose='SYNTHETIC_INTERNAL_TEST')
);
alter table public.crm_secretariat_booking_test_targets enable row level security;
alter table public.crm_secretariat_booking_test_targets force row level security;
create policy secretariat_test_target_metadata on public.crm_secretariat_booking_test_targets to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_test_targets from public,novalure_app,novalure_tenant_app;
create table public.crm_secretariat_booking_owner_test_consents (
 grant_id uuid primary key references public.crm_secretariat_booking_owner_decisions(grant_id),
 consent_reference uuid not null unique, decision_hash text not null check(decision_hash~'^[a-f0-9]{64}$'),
 target_contact_id uuid not null, recipient_digest text not null check(recipient_digest~'^[a-f0-9]{64}$'),
 owner_user_id uuid not null, owner_identity_id uuid not null, owner_session_id uuid not null,
 purpose text not null default 'SYNTHETIC_INTERNAL_TEST' check(purpose='SYNTHETIC_INTERNAL_TEST'),
 recorded_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_booking_owner_test_consents enable row level security;
alter table public.crm_secretariat_booking_owner_test_consents force row level security;
create policy secretariat_owner_test_consent_metadata on public.crm_secretariat_booking_owner_test_consents to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_owner_test_consents from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_owner_test_consents from novalure_secretariat_booking_executor';
  execute 'revoke all on public.crm_secretariat_booking_test_targets from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (pg_has_role(r.oid,current_user::regrole,'MEMBER')
     or (r.rolname not in('pg_read_all_data','pg_write_all_data')
       and (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
     or has_table_privilege(r.oid,'public.crm_secretariat_booking_owner_test_consents','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_owner_test_consents','SELECT,INSERT,UPDATE,REFERENCES')
     or has_table_privilege(r.oid,'public.crm_secretariat_booking_test_targets','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_test_targets','SELECT,INSERT,UPDATE,REFERENCES')))))
   or exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
     where c.oid in('public.crm_secretariat_booking_owner_test_consents'::regclass,'public.crm_secretariat_booking_test_targets'::regclass) and a.grantee<>c.relowner) then
  raise exception 'SECRETARIAT_TEST_CONSENT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_owner_test_consent_immutable before update or delete on public.crm_secretariat_booking_owner_test_consents
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_owner_test_consent_no_truncate before truncate on public.crm_secretariat_booking_owner_test_consents
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
create function public.crm_secretariat_booking_test_consent_guard() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; target_deadline timestamptz; decision_deadline timestamptz;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or new.purpose<>'SYNTHETIC_INTERNAL_TEST' or new.owner_user_id::text is distinct from current_setting('app.actor_id',true) then
  raise exception 'SECRETARIAT_TEST_CONSENT_DENIED' using errcode='42501';end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=new.grant_id for share;
 if not found then raise exception 'SECRETARIAT_TEST_CONSENT_DENIED' using errcode='42501';end if;
 select t.expires_at,d.valid_until into target_deadline,decision_deadline from public.crm_secretariat_booking_pilot_grants a
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id
  join public.crm_secretariat_booking_test_targets t on t.grant_id=a.id
  join public.contacts c on c.id=a.target_contact_id and c.workspace_id=a.workspace_id
  where a.id=new.grant_id and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and a.appointment_kind='teams'
   and a.workspace_id::text=current_setting('app.tenant_id',true) and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp()
   and d.decision_hash=new.decision_hash and d.owner_user_id=new.owner_user_id and d.owner_identity_id=new.owner_identity_id
   and d.owner_session_id=new.owner_session_id and d.valid_until>clock_timestamp()
   and t.target_contact_id=a.target_contact_id and t.recipient_digest=a.test_recipient_digest and t.purpose='SYNTHETIC_INTERNAL_TEST'
   and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
   and new.target_contact_id=a.target_contact_id and new.recipient_digest=a.test_recipient_digest and new.consent_reference=a.consent_reference
   and c.email is not null and length(c.email) between 1 and 254 and c.email~'^[!-~]+$' and c.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$'
   and encode(public.digest(convert_to(lower(c.email collate "C"),'UTF8'),'sha256'),'hex')=a.test_recipient_digest
  for share of a,d,t,c;
 if not found or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp() or decision_deadline<=clock_timestamp()
   or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.original_operation_id,
     g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true
   or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,new.owner_user_id,new.owner_identity_id,new.owner_session_id) is not true
   or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp() or decision_deadline<=clock_timestamp()
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp()) then
  raise exception 'SECRETARIAT_TEST_CONSENT_DENIED' using errcode='42501';end if;
 return new;
end $fn$;
revoke all on function public.crm_secretariat_booking_test_consent_guard() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_test_consent_guard() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_test_consent_guard()'::regprocedure and a.grantee<>f.proowner) then
  raise exception 'SECRETARIAT_TEST_CONSENT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_owner_test_consent_guard before insert on public.crm_secretariat_booking_owner_test_consents
 for each row execute function public.crm_secretariat_booking_test_consent_guard();
create function public.crm_secretariat_booking_test_target_revoke_only() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
   or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at') then
  raise exception 'SECRETARIAT_TEST_TARGET_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
revoke all on function public.crm_secretariat_booking_test_target_revoke_only() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_test_target_revoke_only() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_test_target_revoke_only()'::regprocedure and a.grantee<>f.proowner) then
  raise exception 'SECRETARIAT_TEST_TARGET_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_test_target_revoke_only before update or delete on public.crm_secretariat_booking_test_targets
 for each row execute function public.crm_secretariat_booking_test_target_revoke_only();
create trigger secretariat_test_target_no_truncate before truncate on public.crm_secretariat_booking_test_targets
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
-- A receipt row alone is not proof the Owner saw or confirmed an address.
-- No issuance path is supplied by this stage; protected display, personal MFA,
-- current source/grant and an explicit Owner action must be linked atomically.

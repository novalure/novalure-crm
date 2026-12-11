-- DRAFT ONLY. Purpose-specific, append-only Microsoft identity evidence.
-- No runtime write/EXECUTE grant or issuer is supplied. Rows cannot prove
-- OIDC validation, nonce use or /me token binding merely by existing.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or not has_column_privilege(current_user,'public.booking_calendar_connections','workspace_id','REFERENCES')
   or not has_column_privilege(current_user,'public.booking_calendar_connections','user_id','REFERENCES')
   or not has_column_privilege(current_user,'public.booking_calendar_connections','id','REFERENCES') then
  raise exception 'SECRETARIAT_MS_IDENTITY_INSTALLER_REQUIRED' using errcode='42501';end if;
 -- The immutable Connection FK can block administrative or privacy deletion.
 -- Do not install this registry on a target until those lifecycle paths have
 -- been independently qualified; fixture-only tests may remove this stop.
 raise exception 'SECRETARIAT_MS_IDENTITY_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create table public.crm_secretariat_booking_microsoft_identities (
 id uuid primary key,workspace_id uuid not null,organizer_id uuid not null,connection_id uuid not null,
 connection_revision bigint not null check(connection_revision between 1 and 9007199254740991),
 identity_version text not null check(identity_version='booking-microsoft-oidc-v1'),
 tenant_id uuid not null,object_id uuid not null,subject text not null check(length(subject) between 1 and 255 and subject !~ '[[:cntrl:]]'),
 verified_at timestamptz not null default clock_timestamp(),
 unique(connection_id,connection_revision),
 foreign key(workspace_id,organizer_id,connection_id) references public.booking_calendar_connections(workspace_id,user_id,id)
);
create table public.crm_secretariat_booking_microsoft_identity_revocations (
 identity_id uuid primary key references public.crm_secretariat_booking_microsoft_identities(id),
 revoked_at timestamptz not null default clock_timestamp()
);
-- Separate immutable receipts permit a fresh, independently verified token
-- rotation without overwriting the identity bound to a Connection revision.
create table public.crm_secretariat_booking_microsoft_attestations (
 id uuid primary key,identity_id uuid not null references public.crm_secretariat_booking_microsoft_identities(id),
 attestation_key_id uuid not null,state_hash text not null unique check(state_hash~'^[a-f0-9]{64}$'),
 nonce_hash text not null unique check(nonce_hash~'^[a-f0-9]{64}$'),
 attestation_hash text not null check(attestation_hash~'^[a-f0-9]{64}$'),
 ciphertext_hash text not null check(ciphertext_hash~'^[a-f0-9]{64}$'),
 write_payload_hash text not null check(write_payload_hash~'^[a-f0-9]{64}$'),
 target_project text not null check(target_project~'^[A-Za-z0-9_-]{1,128}$'),
 target_branch text not null check(target_branch~'^[A-Za-z0-9_-]{1,128}$'),
 issued_at timestamptz not null check(isfinite(issued_at)),expires_at timestamptz not null check(isfinite(expires_at) and expires_at>issued_at and expires_at<=issued_at+interval '60 seconds'),
 verified_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_booking_microsoft_identities enable row level security;
alter table public.crm_secretariat_booking_microsoft_identities force row level security;
alter table public.crm_secretariat_booking_microsoft_identity_revocations enable row level security;
alter table public.crm_secretariat_booking_microsoft_identity_revocations force row level security;
alter table public.crm_secretariat_booking_microsoft_attestations enable row level security;
alter table public.crm_secretariat_booking_microsoft_attestations force row level security;
create policy secretariat_ms_identity_owner on public.crm_secretariat_booking_microsoft_identities to current_user using(true) with check(true);
create policy secretariat_ms_identity_revocation_owner on public.crm_secretariat_booking_microsoft_identity_revocations to current_user using(true) with check(true);
create policy secretariat_ms_attestation_owner on public.crm_secretariat_booking_microsoft_attestations to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_microsoft_identities,public.crm_secretariat_booking_microsoft_identity_revocations,public.crm_secretariat_booking_microsoft_attestations from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_microsoft_identities,public.crm_secretariat_booking_microsoft_identity_revocations,public.crm_secretariat_booking_microsoft_attestations from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or (r.rolname not in('pg_read_all_data','pg_write_all_data')
    and (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
      or has_table_privilege(r.oid,'public.crm_secretariat_booking_microsoft_identities','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_microsoft_identities','SELECT,INSERT,UPDATE,REFERENCES')
      or has_table_privilege(r.oid,'public.crm_secretariat_booking_microsoft_identity_revocations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_microsoft_identity_revocations','SELECT,INSERT,UPDATE,REFERENCES')
      or has_table_privilege(r.oid,'public.crm_secretariat_booking_microsoft_attestations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_microsoft_attestations','SELECT,INSERT,UPDATE,REFERENCES')))))
  or exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   where c.oid in('public.crm_secretariat_booking_microsoft_identities'::regclass,'public.crm_secretariat_booking_microsoft_identity_revocations'::regclass,'public.crm_secretariat_booking_microsoft_attestations'::regclass) and a.grantee<>c.relowner) then
  raise exception 'SECRETARIAT_MS_IDENTITY_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create function public.crm_secretariat_booking_ms_identity_immutable() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'SECRETARIAT_MS_IDENTITY_IMMUTABLE' using errcode='42501';end $fn$;
revoke all on function public.crm_secretariat_booking_ms_identity_immutable() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_ms_identity_immutable() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_ms_identity_immutable()'::regprocedure and a.grantee<>f.proowner) then
  raise exception 'SECRETARIAT_MS_IDENTITY_TRIGGER_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_ms_identity_immutable before update or delete on public.crm_secretariat_booking_microsoft_identities
 for each row execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger secretariat_ms_identity_no_truncate before truncate on public.crm_secretariat_booking_microsoft_identities
 for each statement execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger secretariat_ms_revocation_immutable before update or delete on public.crm_secretariat_booking_microsoft_identity_revocations
 for each row execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger secretariat_ms_revocation_no_truncate before truncate on public.crm_secretariat_booking_microsoft_identity_revocations
 for each statement execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger secretariat_ms_attestation_immutable before update or delete on public.crm_secretariat_booking_microsoft_attestations
 for each row execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger secretariat_ms_attestation_no_truncate before truncate on public.crm_secretariat_booking_microsoft_attestations
 for each statement execute function public.crm_secretariat_booking_ms_identity_immutable();
-- Neither binding nor revocation can be issued by runtime from this stage.
-- A future separately reviewed owner/MFA/OIDC/nonce host and atomic Connection
-- revision/active-booking checks are mandatory; no legacy row is backfilled.

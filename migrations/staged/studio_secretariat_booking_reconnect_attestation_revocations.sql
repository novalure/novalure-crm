-- DRAFT ONLY. Append-only tombstones for individual Connection attestations.
-- Token/discovery changes do not irrevocably revoke an unchanged identity.
-- No runtime access or new attestation issuer is granted by this stage.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or not exists(select 1 from pg_class where oid='public.crm_secretariat_booking_microsoft_attestations'::regclass
   and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_RECONNECT_RECEIPT_REVOKE_INSTALLER_DENIED' using errcode='42501';end if;
 -- Additional ACL/default-ACL/trigger and runtime-role qualification is
 -- required before any target installation.
 raise exception 'BOOKING_RECONNECT_RECEIPT_REVOKE_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create table public.crm_secretariat_booking_microsoft_attestation_revocations (
 attestation_id uuid primary key references public.crm_secretariat_booking_microsoft_attestations(id),
 revoked_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_booking_microsoft_attestation_revocations enable row level security;
alter table public.crm_secretariat_booking_microsoft_attestation_revocations force row level security;
create policy booking_reconnect_receipt_revoke_owner on public.crm_secretariat_booking_microsoft_attestation_revocations
 to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_microsoft_attestation_revocations
 from public,novalure_app,novalure_tenant_app,crm_booking_reconnect_writer_owner;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_microsoft_attestation_revocations from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
  where c.oid='public.crm_secretariat_booking_microsoft_attestation_revocations'::regclass and a.grantee<>c.relowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_microsoft_attestation_revocations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_microsoft_attestation_revocations','SELECT,INSERT,UPDATE,REFERENCES'))
   and r.rolname not in('pg_read_all_data','pg_write_all_data')) then
  raise exception 'BOOKING_RECONNECT_RECEIPT_REVOKE_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger booking_reconnect_receipt_revocation_immutable before update or delete
 on public.crm_secretariat_booking_microsoft_attestation_revocations for each row
 execute function public.crm_secretariat_booking_ms_identity_immutable();
create trigger booking_reconnect_receipt_revocation_no_truncate before truncate
 on public.crm_secretariat_booking_microsoft_attestation_revocations for each statement
 execute function public.crm_secretariat_booking_ms_identity_immutable();

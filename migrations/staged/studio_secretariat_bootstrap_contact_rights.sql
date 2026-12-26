-- STAGED, DEFAULT DENY: temporary test rights must never be treated as an
-- independently qualified production ACL, RLS or policy-source profile.
do $guard$ begin
 if current_user<>session_user or to_regrole('crm_secretariat_progress_owner') is null
   or not exists(select 1 from pg_roles where rolname='crm_secretariat_progress_owner' and not
    (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not exists(select 1 from pg_class where oid='public.contacts'::regclass and relowner=current_user::regrole
    and relrowsecurity and relforcerowsecurity)
   or to_regclass('public.crm_secretariat_bootstrap_test_policies') is null then
  raise exception 'SECRETARIAT_BOOTSTRAP_CONTACT_INSTALLER_REQUIRED' using errcode='42501';end if;
 raise exception 'SECRETARIAT_BOOTSTRAP_CONTACT_NOT_QUALIFIED' using errcode='42501';
end $guard$;
do $policy$
declare scoped text:=$scope$(exists(select 1 from public.crm_secretariat_bootstrap_test_policies p
  where p.id::text=current_setting('app.secretariat_bootstrap_policy',true) and p.workspace_id=contacts.workspace_id
    and p.workspace_id::text=current_setting('app.tenant_id',true) and p.contact_id=contacts.id
    and p.purpose='SYNTHETIC_INTERNAL_TEST' and p.revoked_at is null and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp()))$scope$;
begin
 execute format('create policy secretariat_bootstrap_contact_read on public.contacts for select to crm_secretariat_progress_owner using(%s)',scoped);
 execute format('create policy secretariat_bootstrap_contact_lock on public.contacts for update to crm_secretariat_progress_owner using(%s) with check(false)',scoped);
 execute format('create policy secretariat_bootstrap_contact_read_fence on public.contacts as restrictive for select to crm_secretariat_progress_owner using(%s)',scoped);
 execute format('create policy secretariat_bootstrap_contact_lock_fence on public.contacts as restrictive for update to crm_secretariat_progress_owner using(%s) with check(false)',scoped);
end $policy$;
grant select(id,workspace_id,email),update(id) on public.contacts to crm_secretariat_progress_owner;

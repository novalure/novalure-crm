-- STAGED, DEFAULT DENY. Intended new NOLOGIN contact-gate role only; do not
-- grant any existing role. FORCE-RLS and effective ACL/helper profiles must be
-- independently qualified before this installer can be considered.
do $guard$ begin
 if current_user<>session_user or to_regrole('crm_secretariat_test_target_owner') is null
   or not exists(select 1 from pg_roles where rolname='crm_secretariat_test_target_owner' and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not exists(select 1 from pg_class where oid='public.contacts'::regclass and relowner=current_user::regrole
     and relrowsecurity and relforcerowsecurity)
   or to_regprocedure('public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)') is null
 then raise exception 'SECRETARIAT_TEST_CONTACT_RIGHTS_INSTALLER_REQUIRED' using errcode='42501';end if;
 -- Existing/inherited/PUBLIC privileges, policy definitions and function body
 -- must be independently pinned; this stop is never removed for deployment.
 raise exception 'SECRETARIAT_TEST_CONTACT_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;
do $policies$
declare scoped text:=$scope$(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true)
 and id::text=current_setting('app.secretariat_test_contact_id',true)
 and public.crm_secretariat_test_target_scope(
   nullif(current_setting('app.secretariat_test_contact_grant',true),'')::uuid,
   nullif(current_setting('app.secretariat_test_contact_owner',true),'')::uuid,
   nullif(current_setting('app.secretariat_test_contact_identity',true),'')::uuid,
   nullif(current_setting('app.secretariat_test_contact_session',true),'')::uuid,
   nullif(current_setting('app.secretariat_test_contact_id',true),'')::uuid,
   nullif(current_setting('app.secretariat_test_contact_digest',true),''),
   nullif(current_setting('app.secretariat_test_contact_start',true),'')::timestamptz,
   nullif(current_setting('app.secretariat_test_contact_end',true),'')::timestamptz))$scope$;
begin
 execute format('create policy secretariat_test_contact_read on public.contacts for select to crm_secretariat_test_target_owner using(%s)',scoped);
 execute format('create policy secretariat_test_contact_lock on public.contacts for update to crm_secretariat_test_target_owner using(%s) with check(false)',scoped);
 execute format('create policy secretariat_test_contact_read_fence on public.contacts as restrictive for select to crm_secretariat_test_target_owner using(%s)',scoped);
 execute format('create policy secretariat_test_contact_lock_fence on public.contacts as restrictive for update to crm_secretariat_test_target_owner using(%s) with check(false)',scoped);
end $policies$;
grant select(id,workspace_id,email),update(id) on public.contacts to crm_secretariat_test_target_owner;

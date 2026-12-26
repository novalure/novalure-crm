-- DRAFT ONLY. Personal owner visibility for the neutral, projectless refresh
-- review purpose. This is not a session authenticator or a UI/route. Existing
-- tenant permissions and all other task purposes remain unchanged.
do $guard$ begin
 if current_user<>(select pg_get_userbyid(relowner) from pg_class where oid='public.tasks'::regclass)
  or not exists(select 1 from pg_class where oid='public.tasks'::regclass and relrowsecurity and relforcerowsecurity)
  or to_regrole('novalure_tenant_app') is null then
  raise exception 'BOOKING_REFRESH_OWNER_READ_INSTALLER_DENIED' using errcode='42501';end if;
 -- Effective RLS/ACL/trigger profile and the actual authenticated UI source
 -- require qualification before installation.
 raise exception 'BOOKING_REFRESH_OWNER_READ_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create policy booking_refresh_owner_read on public.tasks for select to novalure_tenant_app using (
 workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.actor_id',true)
 and project_id is null and contact_id is null and lead_id is null and data_classification='NOVALURE_INTERNAL'
 and data_purpose='secretariat_booking_refresh_review'
);
-- Restrictive policies apply to every tenant-app policy, including future
-- permissive policies. They constrain only this new purpose.
create policy booking_refresh_owner_read_fence on public.tasks as restrictive for select to novalure_tenant_app using (
 data_purpose is distinct from 'secretariat_booking_refresh_review' or (
  workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and owner_user_id::text=current_setting('app.actor_id',true)
  and project_id is null and contact_id is null and lead_id is null and data_classification='NOVALURE_INTERNAL')
);
create policy booking_refresh_owner_insert_fence on public.tasks as restrictive for insert to novalure_tenant_app
 with check(data_purpose is distinct from 'secretariat_booking_refresh_review');
create policy booking_refresh_owner_update_fence on public.tasks as restrictive for update to novalure_tenant_app
 using(data_purpose is distinct from 'secretariat_booking_refresh_review')
 with check(data_purpose is distinct from 'secretariat_booking_refresh_review');
create policy booking_refresh_owner_delete_fence on public.tasks as restrictive for delete to novalure_tenant_app
 using(data_purpose is distinct from 'secretariat_booking_refresh_review');

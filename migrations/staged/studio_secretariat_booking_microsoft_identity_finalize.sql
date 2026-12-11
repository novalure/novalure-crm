-- DRAFT ONLY. Original-owner final phase, in the same transaction as prepare
-- and registry creation. Restores only leases proven absent by prepare.
do $guard$
declare identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner'); t text;
begin
 if current_user<>session_user or identity_owner is null
   or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
   or exists(select 1 from pg_auth_members where member=identity_owner)
   or not has_schema_privilege(identity_owner,'public','CREATE')
   or not has_column_privilege(identity_owner,'public.booking_calendar_connections','workspace_id','REFERENCES')
   or not has_column_privilege(identity_owner,'public.booking_calendar_connections','user_id','REFERENCES')
   or not has_column_privilege(identity_owner,'public.booking_calendar_connections','id','REFERENCES') then
  raise exception 'SECRETARIAT_MS_IDENTITY_FINALIZE_DENIED' using errcode='42501';end if;
 foreach t in array array['crm_secretariat_booking_microsoft_identities','crm_secretariat_booking_microsoft_identity_revocations','crm_secretariat_booking_microsoft_attestations'] loop
  if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=identity_owner and relrowsecurity and relforcerowsecurity) then
   raise exception 'SECRETARIAT_MS_IDENTITY_FINALIZE_DENIED' using errcode='42501';end if;
 end loop;
end $guard$;
revoke references(workspace_id,user_id,id) on public.booking_calendar_connections from crm_website_sales_service_identity_owner;
revoke create on schema public from crm_website_sales_service_identity_owner;
do $verify$
declare identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
begin
 if has_schema_privilege(identity_owner,'public','CREATE')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','workspace_id','REFERENCES')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','user_id','REFERENCES')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','id','REFERENCES') then
  raise exception 'SECRETARIAT_MS_IDENTITY_LEASE_REMAINS' using errcode='42501';end if;
end $verify$;

-- DRAFT ONLY. Original-owner phase of a three-part, single-transaction
-- installation. No runtime grant, role creation, or live migration.
-- The pre-existing application role has TABLE-wide Booking UPDATE, so proof
-- data must not be added as automatically writable Connection columns.
do $guard$
declare owner_id oid:=current_user::regrole; identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
begin
 if current_user<>session_user or identity_owner is null
   or not exists(select 1 from pg_roles where oid=identity_owner and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not exists(select 1 from pg_class where oid='public.booking_calendar_connections'::regclass and relowner=owner_id and relrowsecurity and relforcerowsecurity)
   or not has_schema_privilege(current_user,'public','CREATE')
   or has_schema_privilege(identity_owner,'public','CREATE')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','workspace_id','REFERENCES')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','user_id','REFERENCES')
   or has_column_privilege(identity_owner,'public.booking_calendar_connections','id','REFERENCES')
   or exists(select 1 from pg_auth_members where member=identity_owner)
   or exists(select 1 from pg_roles r where r.oid not in(owner_id,identity_owner) and not r.rolsuper and pg_has_role(r.oid,identity_owner,'MEMBER'))
   or to_regclass('public.crm_secretariat_booking_microsoft_identities') is not null then
  raise exception 'SECRETARIAT_MS_IDENTITY_PREPARE_DENIED' using errcode='42501';end if;
end $guard$;
grant create on schema public to crm_website_sales_service_identity_owner;
grant references(workspace_id,user_id,id) on public.booking_calendar_connections to crm_website_sales_service_identity_owner;

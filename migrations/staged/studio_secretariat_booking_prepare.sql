-- STAGED, UNAPPLIED. Original-owner phase, inside one finite operator transaction.
-- No row, booking grant, runtime permission, provider effect or owner transfer.
set local lock_timeout='5s';
do $guard$
declare t text; v record;
begin
  if current_user<>session_user or not pg_has_role(current_user,'crm_website_sales_metadata_owner','SET')
    or pg_has_role('novalure_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('novalure_tenant_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('crm_website_sales_metadata_owner','novalure_tenant_app','MEMBER')
    or not exists(select 1 from pg_roles where rolname='crm_website_sales_metadata_owner'
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or not exists(select 1 from pg_namespace n where n.nspname='public' and
      (n.nspowner=current_user::regrole or (n.nspowner='pg_database_owner'::regrole and
        exists(select 1 from pg_database d where d.datname=current_database() and d.datdba=current_user::regrole))))
    or has_schema_privilege('crm_website_sales_metadata_owner','public','CREATE')
  then raise exception 'SECRETARIAT_BOOKING_PREPARE_OWNER_REQUIRED' using errcode='42501';end if;
  foreach t in array array['booking_calendar_connections','booking_publication_assignments','booking_channel_sessions',
    'booking_channel_operations','booking_reservations','contacts'] loop
    if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole
      and relrowsecurity and relforcerowsecurity)
    then raise exception 'SECRETARIAT_BOOKING_PREPARE_TABLE_PROFILE' using errcode='42501';end if;
    if exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||t) and a.attnum>0 and not a.attisdropped
      and (has_column_privilege('crm_website_sales_metadata_owner',a.attrelid,a.attnum,'SELECT')
        or has_column_privilege('crm_website_sales_metadata_owner',a.attrelid,a.attnum,'UPDATE')))
    then raise exception 'SECRETARIAT_BOOKING_PREEXISTING_ACL' using errcode='42501';end if;
  end loop;
  for v in select * from (values
    ('booking_calendar_connections','workspace_id'),('booking_calendar_connections','user_id'),('booking_calendar_connections','id'),
    ('booking_publication_assignments','workspace_id'),('booking_publication_assignments','organizer_id'),('booking_publication_assignments','id'),
    ('booking_channel_sessions','id')) as required(tab,col) loop
    if has_column_privilege('crm_website_sales_metadata_owner','public.'||v.tab,v.col,'REFERENCES')
    then raise exception 'SECRETARIAT_BOOKING_PREEXISTING_REFERENCES' using errcode='42501';end if;
  end loop;
end $guard$;
-- Leases are valid only inside the surrounding operator transaction; the
-- matching finalize phase revokes exactly these previously absent privileges.
grant create on schema public to crm_website_sales_metadata_owner;
grant references(workspace_id,user_id,id) on public.booking_calendar_connections to crm_website_sales_metadata_owner;
grant references(workspace_id,organizer_id,id) on public.booking_publication_assignments to crm_website_sales_metadata_owner;
grant references(id) on public.booking_channel_sessions to crm_website_sales_metadata_owner;

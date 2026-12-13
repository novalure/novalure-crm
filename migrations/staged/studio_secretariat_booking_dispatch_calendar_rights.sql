-- After both the scoped bridge and the private rotation owner exist.
do $guard$
begin
 if current_user <> 'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_catalog.pg_roles where rolname='crm_booking_reconnect_writer_owner'
     and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
 then raise exception 'SECRETARIAT_DISPATCH_CALENDAR_RIGHTS_DENIED' using errcode='42501';end if;
end $guard$;
grant execute on function public.crm_secretariat_dispatch_calendar(uuid,uuid,uuid,text,text) to crm_booking_reconnect_writer_owner;

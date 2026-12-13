-- Install only after the existing refresh owner has qualified its private open-attempt gate.
-- Booking callers receive no EXECUTE on the unscoped refresh helper.
do $guard$
begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
   or to_regprocedure('public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint)') is null
   or to_regprocedure('public.crm_secretariat_confirmed_calendar(uuid,uuid,text,uuid,uuid,uuid,bigint)') is null
   or not has_function_privilege(current_user,'public.crm_secretariat_confirmed_calendar(uuid,uuid,text,uuid,uuid,uuid,bigint)','EXECUTE')
   or not pg_catalog.has_function_privilege(current_user,'public.crm_secretariat_dispatch_calendar(uuid,uuid,uuid,text,text)','EXECUTE')
 then raise exception 'SECRETARIAT_CONFIRM_REFRESH_DEPENDENCY_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_confirm_refresh_open(p_session uuid,p_booking uuid,p_digest text,p_workspace uuid,p_actor uuid,p_connection uuid,p_revision bigint)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $bound$
begin
 if session_user<>'novalure_app' or public.crm_secretariat_confirmed_calendar(p_session,p_booking,p_digest,p_workspace,p_actor,p_connection,p_revision) is not true then return false;end if;
 return public.crm_booking_refresh_open_gate(p_workspace,p_actor,p_connection,p_revision) is false;
end $bound$;
revoke all on function public.crm_secretariat_confirm_refresh_open(uuid,uuid,text,uuid,uuid,uuid,bigint) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_confirm_refresh_open(uuid,uuid,text,uuid,uuid,uuid,bigint) to novalure_app;

create function public.crm_secretariat_dispatch_refresh_open(p_session uuid,p_booking uuid,p_operation uuid,p_digest text,p_graph text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $bound$
 select session_user='novalure_app' and exists(
   select 1 from public.crm_secretariat_dispatch_calendar(p_session,p_booking,p_operation,p_digest,p_graph) d
   where public.crm_booking_refresh_open_gate(d.workspace,d.actor,d.connection,d.revision) is false)
$bound$;
revoke all on function public.crm_secretariat_dispatch_refresh_open(uuid,uuid,uuid,text,text) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_dispatch_refresh_open(uuid,uuid,uuid,text,text) to novalure_app;

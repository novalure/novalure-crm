-- STAGED, UNAPPLIED. Only the owner of the NEW narrow deadline function may
-- grant it, and only after the personal-session/role profile is qualified.
do $guard$
declare r oid:=to_regrole('crm_secretariat_progress_owner');
begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user or r is null
   or not exists(select 1 from pg_roles where oid=r and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or to_regprocedure('public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid)') is null
 then raise exception 'SECRETARIAT_PROGRESS_SESSION_RIGHTS_PROFILE_DENIED' using errcode='42501';end if;
 raise exception 'SECRETARIAT_PROGRESS_SESSION_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;
grant execute on function public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid) to crm_secretariat_progress_owner;

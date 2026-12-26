-- STAGED, DEFAULT DENY: no grant to the separated owner until reviewed.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or to_regrole('crm_secretariat_progress_owner') is null
   or to_regprocedure('public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)') is null
 then raise exception 'SECRETARIAT_BOOTSTRAP_GRANT_RIGHTS_INSTALLER_REQUIRED' using errcode='42501';end if;
 raise exception 'SECRETARIAT_BOOTSTRAP_GRANT_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;
grant execute on function public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
 to crm_secretariat_progress_owner;

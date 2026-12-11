-- STAGED, DEFAULT DENY: this installer intentionally cannot grant anything
-- until its complete target-role/function/profile review is completed.
-- The only intended future grant is EXECUTE on the new scope function to the
-- new NOLOGIN contact-gate owner; existing function ACLs are unchanged.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or to_regrole('crm_secretariat_test_target_owner') is null
   or to_regprocedure('public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)') is null
 then raise exception 'SECRETARIAT_TEST_TARGET_SCOPE_RIGHTS_INSTALLER_REQUIRED' using errcode='42501';end if;
 raise exception 'SECRETARIAT_TEST_TARGET_SCOPE_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;
grant execute on function public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
 to crm_secretariat_test_target_owner;

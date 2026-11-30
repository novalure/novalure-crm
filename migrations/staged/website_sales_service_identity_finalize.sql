-- UNAPPLIED original-owner finalize; same outer atomic transaction.
revoke trigger on public.auth_identities,public.workspace_users from crm_website_sales_service_identity_owner;
do $guard$ declare v_role pg_roles; begin
 select * into strict v_role from pg_roles where rolname='crm_website_sales_service_identity_owner';
 if v_role.rolcanlogin or v_role.rolinherit or v_role.rolsuper or v_role.rolbypassrls or v_role.rolcreatedb or v_role.rolcreaterole or v_role.rolreplication
  or (select count(*) from pg_proc where proowner=v_role.oid and prokind='f')<>5
 then raise exception 'SERVICE_IDENTITY_FINAL_PROFILE' using errcode='42501';end if;
end $guard$;
-- External existing installer restores the exact original creator/member edges,
-- revokes the temporary schema CREATE/SET leases and verifies no runtime membership.
-- No permanent role membership or original table/function owner is changed here.

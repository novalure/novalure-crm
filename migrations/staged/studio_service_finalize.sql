-- UNAPPLIED. Original owner; same external transaction. Caller removes its SET/CREATE leases.
do $guard$ begin
  if current_user<>session_user
    or not exists(select 1 from pg_class where oid='public.auth_identities'::regclass and relowner=current_user::regrole)
    or not exists(select 1 from pg_class where oid='public.project_pipeline_permissions'::regclass and relowner=current_user::regrole)
    or (select count(*) from pg_roles where rolname in('crm_website_sales_metadata_owner','crm_website_sales_service_identity_owner')
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))<>2
  then raise exception 'STUDIO_SERVICE_FINALIZE_BOUNDARY' using errcode='42501';end if;
end $guard$;
revoke trigger on public.project_pipeline_permissions from crm_website_sales_service_identity_owner;
-- No original table/function ownership, Core registry, generic principal CHECK,
-- original Studio stage or runtime role membership is changed by this package.

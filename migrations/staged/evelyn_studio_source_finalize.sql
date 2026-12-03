-- UNAPPLIED. Back under the unchanged ORIGINAL table owner in the SAME operator
-- transaction. Its temporary SET/CREATE edge is removed by the existing caller.
do $guard$
begin
  if current_user<>session_user or not exists(select 1 from pg_class where
    oid='public.studio_enquiry_transfers'::regclass and relowner=current_user::regrole)
    or(select proowner from pg_proc where oid='public.crm_studio_source_sequence()'::regprocedure)
      is distinct from 'crm_website_sales_metadata_owner'::regrole::oid
  then raise exception 'STUDIO_SOURCE_FINALIZE_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create trigger studio_enquiry_source_sequence before insert or update on public.studio_enquiry_transfers
  for each row execute function public.crm_studio_source_sequence();
do $revoke$
begin
  execute format('revoke execute on function public.crm_studio_source_sequence() from %I',current_user);
end $revoke$;

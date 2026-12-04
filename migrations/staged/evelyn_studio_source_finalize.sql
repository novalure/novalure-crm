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
declare original_owner name := current_user;
begin
  -- The function owner issued this lease. SET permission alone does not let the
  -- original table owner revoke that grant after RESET ROLE with INHERIT false.
  set local role crm_website_sales_metadata_owner;
  if current_user<>'crm_website_sales_metadata_owner' then
    raise exception 'STUDIO_SOURCE_REVOKE_FUNCTION_OWNER_REQUIRED' using errcode='42501';
  end if;
  execute format('revoke execute on function public.crm_studio_source_sequence() from %I',original_owner);
  if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid='public.crm_studio_source_sequence()'::regprocedure and a.grantee=original_owner::regrole::oid)
  then raise exception 'STUDIO_SOURCE_TEMP_EXECUTE_REMAINS' using errcode='42501';end if;
  execute format('set local role %I',original_owner);
  if current_user<>original_owner or current_user<>session_user then
    raise exception 'STUDIO_SOURCE_ORIGINAL_OWNER_NOT_RESTORED' using errcode='42501';
  end if;
end $revoke$;

-- UNAPPLIED. Original-table-owner stage, inside the existing finite operator
-- transaction. No ownership transfer, role creation, activation or backfill.
set local lock_timeout='5s';
do $guard$
begin
  if current_user<>session_user or not exists(select 1 from pg_class where
    oid='public.studio_enquiry_transfers'::regclass and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
    or not exists(select 1 from pg_roles where rolname='crm_website_sales_metadata_owner'
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or not pg_has_role(current_user,'crm_website_sales_metadata_owner','SET')
    or pg_has_role('novalure_app','crm_website_sales_metadata_owner','MEMBER')
    or pg_has_role('novalure_tenant_app','crm_website_sales_metadata_owner','MEMBER')
  then raise exception 'STUDIO_SOURCE_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
alter table public.studio_enquiry_transfers add column source_seq bigint
  check(source_seq is null or(source_seq>0 and state='accepted'));
create unique index crm_studio_source_sequence on public.studio_enquiry_transfers(workspace_id,source_seq)
  where state='accepted' and source_seq is not null;
-- No new SELECT privilege or policy on the legacy transfer table. The narrow
-- trigger copies only accepted receipt metadata into its own protected SOURCE
-- projection; the metadata owner does not acquire general legacy-table access.

-- UNAPPLIED metadata-owner cutover after the service-purpose stages, before
-- their original-owner finalize. Same bounded outer transaction; no data rewrite.
do $guard$
declare v_identity_column smallint;
begin
 if current_user<>'crm_website_sales_metadata_owner'
  or to_regclass('public.crm_website_sales_one_unrevoked_identity') is not null
 then raise exception 'SALES_REPLACEMENT_METADATA_OWNER_REQUIRED' using errcode='42501';end if;
 select attnum into strict v_identity_column from pg_attribute
  where attrelid='public.crm_website_sales_machine_workloads'::regclass and attname='identity_id' and not attisdropped;
 if not exists(select 1 from pg_constraint where conrelid='public.crm_website_sales_machine_workloads'::regclass
   and conname='crm_website_sales_machine_workloads_identity_id_key' and contype='u' and conkey=array[v_identity_column])
  or exists(select 1 from pg_constraint where contype='f' and confrelid='public.crm_website_sales_machine_workloads'::regclass
   and v_identity_column=any(confkey))
 then raise exception 'SALES_REPLACEMENT_UNIQUE_OR_FK_DRIFT' using errcode='42501';end if;
end $guard$;
alter table public.crm_website_sales_machine_workloads
 drop constraint crm_website_sales_machine_workloads_identity_id_key;
-- Disabled, expired or kill-switched rows still occupy this slot. Only the
-- original permitted revoked_at transition frees it; no new actor reinterpretation.
create unique index crm_website_sales_one_unrevoked_identity
 on public.crm_website_sales_machine_workloads(identity_id) where revoked_at is null;
-- Keep the original authentication function and every workload/grant/event FK.
-- Its existing revoked_at IS NULL predicate sees at most one unrevoked identity.

-- UNAPPLIED additive auth schema; original table-owner transaction.
-- Independent of Sales tables/roles; reuse the same source in auth-only fixtures.
do $guard$ begin
 if current_user<>session_user or exists(select 1 from pg_class where oid in('public.auth_identities'::regclass,'public.workspace_users'::regclass)
  and relowner<>(select oid from pg_roles where rolname=current_user))
  or exists(select 1 from pg_attribute where attrelid='public.auth_identities'::regclass and attname='identity_purpose' and not attisdropped)
 then raise exception 'SERVICE_AUTH_SCHEMA_BOUNDARY' using errcode='42501';end if;
end $guard$;
alter table public.auth_identities
 add column identity_purpose text not null default 'human',
 add column service_actor_user_id uuid,
 add column service_workspace_id uuid,
 add column service_authority_reference text,
 add constraint auth_identity_service_purpose_check check (
  (identity_purpose='human' and service_actor_user_id is null and service_workspace_id is null and service_authority_reference is null)
  or (identity_purpose='website_sales_service' and service_actor_user_id is not null and service_workspace_id is not null
   and service_authority_reference is not null and length(btrim(service_authority_reference)) between 1 and 200
   and credential_state='disabled' and disabled_at is not null and password_hash is null
   and password_changed_at is null and mfa_secret_ciphertext is null and mfa_enabled_at is null)),
 add constraint auth_identity_service_member_fk
  foreign key(service_actor_user_id,id,service_workspace_id)
  references public.workspace_users(id,auth_identity_id,workspace_id)
  deferrable initially deferred;

-- Human authentication reads this discriminator before any Sales capability is
-- installed. Grant only that column to the existing authentication roles.
do $auth_read$ declare v_role text; begin
 foreach v_role in array array['novalure_app','novalure_tenant_app'] loop
  if to_regrole(v_role) is not null then
   execute format('grant select(identity_purpose) on public.auth_identities to %I',v_role);
  end if;
 end loop;
end $auth_read$;

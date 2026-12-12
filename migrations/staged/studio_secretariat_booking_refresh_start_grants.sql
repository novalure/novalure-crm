-- DRAFT ONLY. Separate scoped authority for a refresh attempt START. It is
-- neither a review grant nor a provider token, and does not authorize network
-- without a verified host and a confirmed PENDING commit. No runtime access.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or to_regclass('public.crm_secretariat_booking_refresh_attempts') is null
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_REFRESH_START_GRANT_INSTALLER_DENIED' using errcode='42501';end if;
 if exists (
    select 1 from unnest(array['attempts']) required(name)
    left join pg_class c on c.oid=to_regclass('public.crm_secretariat_booking_refresh_'||required.name)
    where c.oid is null or c.relkind<>'r' or c.relowner<>current_user::regrole
      or not c.relrowsecurity or not c.relforcerowsecurity
      or not exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and k.convalidated)
      or exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
      or exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attacl is not null)
      or (select count(*) from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal and t.tgenabled='A')<>2
  )
  or not exists(select 1 from pg_index i where i.indexrelid=to_regclass('public.secretariat_refresh_one_open_per_connection')
    and i.indrelid='public.crm_secretariat_booking_refresh_attempts'::regclass and i.indisvalid and i.indisunique
    and i.indisready and i.indnkeyatts=1 and pg_get_indexdef(i.indexrelid,1,true)='connection_id'
    and pg_get_expr(i.indpred,i.indrelid)='(phase = ANY (ARRAY[''PENDING''::text, ''REVIEW''::text]))') then
  raise exception 'BOOKING_REFRESH_START_GRANT_NOT_QUALIFIED' using errcode='42501';
 end if;
end $guard$;
create table public.crm_secretariat_booking_refresh_start_grants (
 id uuid primary key,workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid),
 principal_id uuid not null,actor_user_id uuid not null,organizer_id uuid not null,connection_id uuid not null,
 connection_revision bigint not null check(connection_revision between 1 and 9007199254740991),
 ciphertext_hash text not null check(ciphertext_hash~'^[a-f0-9]{64}$'),
 start_public_key text not null check(start_public_key~'^[A-Za-z0-9_-]{59}$'),
 not_before timestamptz not null check(isfinite(not_before)),expires_at timestamptz not null
  check(isfinite(expires_at) and expires_at>not_before),revoked_at timestamptz
);
create table public.crm_secretariat_booking_refresh_start_nonces (
 grant_id uuid not null references public.crm_secretariat_booking_refresh_start_grants(id),
 nonce uuid not null,request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
 expires_at timestamptz not null check(isfinite(expires_at)),primary key(grant_id,nonce)
);
alter table public.crm_secretariat_booking_refresh_start_grants enable row level security;
alter table public.crm_secretariat_booking_refresh_start_grants force row level security;
alter table public.crm_secretariat_booking_refresh_start_nonces enable row level security;
alter table public.crm_secretariat_booking_refresh_start_nonces force row level security;
create policy booking_refresh_start_grant_owner on public.crm_secretariat_booking_refresh_start_grants to current_user using(true) with check(true);
create policy booking_refresh_start_nonce_owner on public.crm_secretariat_booking_refresh_start_nonces to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_refresh_start_grants,public.crm_secretariat_booking_refresh_start_nonces from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_refresh_start_grants,public.crm_secretariat_booking_refresh_start_nonces from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
  where c.oid in('public.crm_secretariat_booking_refresh_start_grants'::regclass,'public.crm_secretariat_booking_refresh_start_nonces'::regclass) and a.grantee<>c.relowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and r.rolname not in('pg_read_all_data','pg_write_all_data') and
   (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_grants','SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_nonces','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_nonces','SELECT,INSERT,UPDATE,REFERENCES'))) then
  raise exception 'BOOKING_REFRESH_START_GRANT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create function public.crm_secretariat_booking_refresh_start_grant_guard() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op='INSERT' then if new.revoked_at is not null then raise exception 'BOOKING_REFRESH_START_GRANT_DENIED' using errcode='42501';end if;return new;end if;
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
  or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at') then
  raise exception 'BOOKING_REFRESH_START_GRANT_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
create function public.crm_secretariat_booking_refresh_start_immutable() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'BOOKING_REFRESH_START_IMMUTABLE' using errcode='42501';end $fn$;
revoke all on function public.crm_secretariat_booking_refresh_start_grant_guard(),public.crm_secretariat_booking_refresh_start_immutable() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_refresh_start_grant_guard(),public.crm_secretariat_booking_refresh_start_immutable() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid in('public.crm_secretariat_booking_refresh_start_grant_guard()'::regprocedure,'public.crm_secretariat_booking_refresh_start_immutable()'::regprocedure) and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_grant_guard()','EXECUTE')
    or has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_start_immutable()','EXECUTE'))) then
  raise exception 'BOOKING_REFRESH_START_GRANT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger booking_refresh_start_grant_guard before insert or update or delete on public.crm_secretariat_booking_refresh_start_grants for each row execute function public.crm_secretariat_booking_refresh_start_grant_guard();
create trigger booking_refresh_start_grant_no_truncate before truncate on public.crm_secretariat_booking_refresh_start_grants for each statement execute function public.crm_secretariat_booking_refresh_start_immutable();
create trigger booking_refresh_start_nonce_immutable before update or delete on public.crm_secretariat_booking_refresh_start_nonces for each row execute function public.crm_secretariat_booking_refresh_start_immutable();
create trigger booking_refresh_start_nonce_no_truncate before truncate on public.crm_secretariat_booking_refresh_start_nonces for each statement execute function public.crm_secretariat_booking_refresh_start_immutable();
alter table public.crm_secretariat_booking_refresh_start_grants enable always trigger booking_refresh_start_grant_guard;
alter table public.crm_secretariat_booking_refresh_start_grants enable always trigger booking_refresh_start_grant_no_truncate;
alter table public.crm_secretariat_booking_refresh_start_nonces enable always trigger booking_refresh_start_nonce_immutable;
alter table public.crm_secretariat_booking_refresh_start_nonces enable always trigger booking_refresh_start_nonce_no_truncate;
-- OIDC provenance, signer/key separation, secure key issuer and every legacy
-- refresh entry remain explicitly unqualified.

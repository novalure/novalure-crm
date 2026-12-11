-- DRAFT ONLY. Separate revocable authority for a neutral refresh review.
-- No issuer, signature/nonce verifier, task writer, or runtime EXECUTE.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or to_regclass('public.crm_secretariat_booking_refresh_attempts') is null
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_REFRESH_REVIEW_GRANT_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_REFRESH_REVIEW_GRANT_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create table public.crm_secretariat_booking_refresh_review_grants (
 id uuid primary key,workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid),
 principal_id uuid not null,actor_user_id uuid not null,organizer_id uuid not null,connection_id uuid not null,attempt_id uuid not null,
 review_public_key text not null check(review_public_key~'^[A-Za-z0-9_-]{59}$'),
 not_before timestamptz not null check(isfinite(not_before)),expires_at timestamptz not null
  check(isfinite(expires_at) and expires_at>not_before),revoked_at timestamptz,
 foreign key(attempt_id,workspace_id,organizer_id,connection_id)
  references public.crm_secretariat_booking_refresh_attempts(id,workspace_id,organizer_id,connection_id)
);
create table public.crm_secretariat_booking_refresh_review_nonces (
 grant_id uuid not null references public.crm_secretariat_booking_refresh_review_grants(id),
 nonce uuid not null,request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
 expires_at timestamptz not null check(isfinite(expires_at)),primary key(grant_id,nonce)
);
alter table public.crm_secretariat_booking_refresh_review_grants enable row level security;
alter table public.crm_secretariat_booking_refresh_review_grants force row level security;
alter table public.crm_secretariat_booking_refresh_review_nonces enable row level security;
alter table public.crm_secretariat_booking_refresh_review_nonces force row level security;
create policy booking_refresh_review_grant_owner on public.crm_secretariat_booking_refresh_review_grants to current_user using(true) with check(true);
create policy booking_refresh_review_nonce_owner on public.crm_secretariat_booking_refresh_review_nonces to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_refresh_review_grants,public.crm_secretariat_booking_refresh_review_nonces from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_refresh_review_grants,public.crm_secretariat_booking_refresh_review_nonces from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
  where c.oid in('public.crm_secretariat_booking_refresh_review_grants'::regclass,'public.crm_secretariat_booking_refresh_review_nonces'::regclass) and a.grantee<>c.relowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and r.rolname not in('pg_read_all_data','pg_write_all_data') and
   (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_grants','SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_nonces','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_nonces','SELECT,INSERT,UPDATE,REFERENCES'))) then
  raise exception 'BOOKING_REFRESH_REVIEW_GRANT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create function public.crm_secretariat_booking_refresh_review_grant_guard() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op='INSERT' then if new.revoked_at is not null then raise exception 'BOOKING_REFRESH_REVIEW_GRANT_DENIED' using errcode='42501';end if;return new;end if;
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
  or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at') then
  raise exception 'BOOKING_REFRESH_REVIEW_GRANT_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
create function public.crm_secretariat_booking_refresh_review_immutable() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'BOOKING_REFRESH_REVIEW_IMMUTABLE' using errcode='42501';end $fn$;
revoke all on function public.crm_secretariat_booking_refresh_review_grant_guard(),public.crm_secretariat_booking_refresh_review_immutable() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_refresh_review_grant_guard(),public.crm_secretariat_booking_refresh_review_immutable() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid in('public.crm_secretariat_booking_refresh_review_grant_guard()'::regprocedure,
   'public.crm_secretariat_booking_refresh_review_immutable()'::regprocedure) and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_grant_guard()','EXECUTE')
    or has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_review_immutable()','EXECUTE'))) then
  raise exception 'BOOKING_REFRESH_REVIEW_GRANT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger booking_refresh_review_grant_guard before insert or update or delete on public.crm_secretariat_booking_refresh_review_grants for each row execute function public.crm_secretariat_booking_refresh_review_grant_guard();
create trigger booking_refresh_review_grant_no_truncate before truncate on public.crm_secretariat_booking_refresh_review_grants for each statement execute function public.crm_secretariat_booking_refresh_review_immutable();
create trigger booking_refresh_review_nonce_immutable before update or delete on public.crm_secretariat_booking_refresh_review_nonces for each row execute function public.crm_secretariat_booking_refresh_review_immutable();
create trigger booking_refresh_review_nonce_no_truncate before truncate on public.crm_secretariat_booking_refresh_review_nonces for each statement execute function public.crm_secretariat_booking_refresh_review_immutable();
alter table public.crm_secretariat_booking_refresh_review_grants enable always trigger booking_refresh_review_grant_guard;
alter table public.crm_secretariat_booking_refresh_review_grants enable always trigger booking_refresh_review_grant_no_truncate;
alter table public.crm_secretariat_booking_refresh_review_nonces enable always trigger booking_refresh_review_nonce_immutable;
alter table public.crm_secretariat_booking_refresh_review_nonces enable always trigger booking_refresh_review_nonce_no_truncate;
-- Key provenance/separation, same-transaction nonce use, membership checks,
-- visible Owner task and actual OIDC/signature verification remain open.

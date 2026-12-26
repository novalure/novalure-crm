-- DRAFT ONLY. Separate, revocable SESSION_STATE_REVIEW authority and nonce
-- ledger. No runtime grant, issuer, task write, route or provider action.
-- Installing a row does not authenticate the host or authorize a task.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_pilot_grants') is null
   or to_regclass('public.crm_secretariat_booking_owner_decisions') is null
   or to_regclass('public.crm_secretariat_booking_session_issuances') is null
   or to_regprocedure('public.crm_secretariat_booking_pilot_keep_binding()') is null
 then raise exception 'SECRETARIAT_REVIEW_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create table public.crm_secretariat_session_review_grants (
 id uuid primary key,
 booking_grant_id uuid not null references public.crm_secretariat_booking_session_issuances(grant_id),
 principal_id uuid not null references public.crm_studio_service_principals(id),
 decision_hash text not null check(decision_hash~'^[a-f0-9]{64}$'),
 session_id uuid not null,operation_id uuid not null,
 review_public_key text not null unique check(review_public_key~'^[A-Za-z0-9_-]{59}$'),
 purpose text not null default 'SESSION_STATE_REVIEW' check(purpose='SESSION_STATE_REVIEW'),
 not_before timestamptz not null check(isfinite(not_before)),
 expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
 revoked_at timestamptz
);
create table public.crm_secretariat_session_review_nonces (
 grant_id uuid not null references public.crm_secretariat_session_review_grants(id),
 nonce uuid not null,request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
 expires_at timestamptz not null check(isfinite(expires_at)),
 primary key(grant_id,nonce)
);
alter table public.crm_secretariat_session_review_grants enable row level security;
alter table public.crm_secretariat_session_review_grants force row level security;
alter table public.crm_secretariat_session_review_nonces enable row level security;
alter table public.crm_secretariat_session_review_nonces force row level security;
create policy secretariat_review_grant_owner on public.crm_secretariat_session_review_grants to current_user using(true) with check(true);
create policy secretariat_review_nonce_owner on public.crm_secretariat_session_review_nonces to current_user using(true) with check(true);
revoke all on public.crm_secretariat_session_review_grants,public.crm_secretariat_session_review_nonces from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on public.crm_secretariat_session_review_grants, public.crm_secretariat_session_review_nonces from novalure_secretariat_booking_executor';
 end if;
end $acl$;

-- Registration must point to one already persisted issuance and the Owner
-- decision for its exact booking grant. This isn't proof of session validity,
-- key possession, OIDC, task permission or the source/original chain.
create function public.crm_secretariat_session_review_bind() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
begin
 if new.revoked_at is not null then raise exception 'SECRETARIAT_REVIEW_INVALID' using errcode='42501';end if;
 perform 1 from public.crm_secretariat_booking_pilot_grants g
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
   join public.crm_secretariat_booking_session_issuances i on i.grant_id=g.id
   where g.id=new.booking_grant_id and g.principal_id=new.principal_id and d.decision_hash=new.decision_hash
     and i.session_id=new.session_id and i.operation_id=new.operation_id
   for share of g,d,i;
 if not found or exists(select 1 from public.crm_secretariat_booking_pilot_grants b where b.delegation_public_key=new.review_public_key)
 then raise exception 'SECRETARIAT_REVIEW_INVALID' using errcode='42501';end if;
 return new;
end $fn$;
create function public.crm_secretariat_session_review_revoke_only() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
   or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at')
 then raise exception 'SECRETARIAT_REVIEW_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
create trigger secretariat_review_bind before insert on public.crm_secretariat_session_review_grants
 for each row execute function public.crm_secretariat_session_review_bind();
create trigger secretariat_review_revoke_only before update or delete on public.crm_secretariat_session_review_grants
 for each row execute function public.crm_secretariat_session_review_revoke_only();
create trigger secretariat_review_grants_no_truncate before truncate on public.crm_secretariat_session_review_grants
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_review_nonces_immutable before update or delete on public.crm_secretariat_session_review_nonces
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_review_nonces_no_truncate before truncate on public.crm_secretariat_session_review_nonces
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
revoke all on function public.crm_secretariat_session_review_bind(),public.crm_secretariat_session_review_revoke_only() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_session_review_bind(), public.crm_secretariat_session_review_revoke_only() from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- Fail the installation rather than assume unknown default ACLs or inherited
-- owner membership are safe. Superusers and the current installer inherently
-- retain administrative powers; neither is a runtime authority.
do $verify_acl$
declare bad boolean;
begin
 select exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
   and r.rolname not in('pg_read_all_data','pg_write_all_data')
   and (pg_has_role(r.oid,current_user::regrole,'MEMBER')
     or pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
     or has_table_privilege(r.oid,'public.crm_secretariat_session_review_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(r.oid,'public.crm_secretariat_session_review_grants','SELECT,INSERT,UPDATE,REFERENCES')
     or has_table_privilege(r.oid,'public.crm_secretariat_session_review_nonces','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(r.oid,'public.crm_secretariat_session_review_nonces','SELECT,INSERT,UPDATE,REFERENCES')
     or has_function_privilege(r.oid,'public.crm_secretariat_session_review_bind()','EXECUTE')
     or has_function_privilege(r.oid,'public.crm_secretariat_session_review_revoke_only()','EXECUTE'))) into bad;
 if bad or exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
     where c.oid in('public.crm_secretariat_session_review_grants'::regclass,'public.crm_secretariat_session_review_nonces'::regclass) and a.grantee<>c.relowner)
   or exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     where p.oid in('public.crm_secretariat_session_review_bind()'::regprocedure,'public.crm_secretariat_session_review_revoke_only()'::regprocedure) and a.grantee<>p.proowner)
 then raise exception 'SECRETARIAT_REVIEW_ACL_UNSAFE' using errcode='42501';end if;
end $verify_acl$;
-- No RPC or EXECUTE: cross-registry key reuse, authenticated management,
-- protected host, atomic nonce+task/receipt/audit, purpose-specific RLS and
-- independent ACL/concurrency tests are prerequisites to any activation.

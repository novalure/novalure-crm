-- DRAFT ONLY. Durable internal refresh-attempt model. This table does not
-- authorize a network call, prove that one occurred, or create a review task.
-- No token, customer address or provider response is stored here. Existing
-- refresh paths are not gated by this stage and no runtime access is granted.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_REFRESH_ATTEMPT_INSTALLER_DENIED' using errcode='42501';end if;
 -- All refresh paths, credible intent provenance, task visibility, privacy
 -- lifecycle and exact target-role/profile must be qualified first.
 if current_setting('session_replication_role')<>'origin'
  or exists(select 1 from pg_namespace n cross join lateral aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
    where n.nspname='public' and a.privilege_type='CREATE' and a.grantee=0)
  or to_regprocedure('public.digest(bytea,text)') is null then
  raise exception 'BOOKING_REFRESH_ATTEMPT_NOT_QUALIFIED' using errcode='42501';
 end if;
end $guard$;
create table public.crm_secretariat_booking_refresh_attempts (
 id uuid primary key,
 workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid),
 organizer_id uuid not null,connection_id uuid not null,connection_revision bigint not null
  check(connection_revision between 1 and 9007199254740991),
 start_grant_id uuid not null,start_principal_id uuid not null,
 source_ciphertext_hash text not null check(source_ciphertext_hash~'^[a-f0-9]{64}$'),
 started_at timestamptz not null default clock_timestamp() check(isfinite(started_at)),
 lease_until timestamptz not null check(isfinite(lease_until) and lease_until>started_at and lease_until<=started_at+interval '5 minutes'),
 phase text not null default 'PENDING' check(phase in('PENDING','RESOLVED','REVIEW')),
 finished_at timestamptz,review_task_id uuid unique,unique(id,workspace_id,organizer_id,connection_id),
 check((phase='PENDING' and finished_at is null and review_task_id is null) or
       (phase='REVIEW' and finished_at is not null and isfinite(finished_at) and review_task_id is not null) or
       (phase='RESOLVED' and finished_at is not null and isfinite(finished_at)))
);
-- A stuck or review-needed attempt blocks another attempt even after its lease.
-- An active process may still be in the provider call when the lease expires.
create unique index secretariat_refresh_one_open_per_connection
 on public.crm_secretariat_booking_refresh_attempts(connection_id) where phase in('PENDING','REVIEW');
alter table public.crm_secretariat_booking_refresh_attempts enable row level security;
alter table public.crm_secretariat_booking_refresh_attempts force row level security;
create policy secretariat_refresh_attempt_owner on public.crm_secretariat_booking_refresh_attempts
 to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_refresh_attempts from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_secretariat_booking_refresh_attempts from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
  where c.oid='public.crm_secretariat_booking_refresh_attempts'::regclass and a.grantee<>c.relowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and r.rolname not in('pg_read_all_data','pg_write_all_data') and
   (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
    or has_table_privilege(r.oid,'public.crm_secretariat_booking_refresh_attempts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_any_column_privilege(r.oid,'public.crm_secretariat_booking_refresh_attempts','SELECT,INSERT,UPDATE,REFERENCES'))) then
  raise exception 'BOOKING_REFRESH_ATTEMPT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create function public.crm_secretariat_booking_refresh_attempt_transition() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op='INSERT' then
  if new.phase is distinct from 'PENDING' or new.finished_at is not null or new.review_task_id is not null then
   raise exception 'BOOKING_REFRESH_ATTEMPT_IMMUTABLE' using errcode='42501';end if;
  new.started_at:=clock_timestamp();return new;
 end if;
 if tg_op<>'UPDATE' or not ((old.phase='PENDING' and new.phase in('RESOLVED','REVIEW'))
    or (old.phase='REVIEW' and new.phase='RESOLVED'))
  or (to_jsonb(new)-array['phase','finished_at','review_task_id']) is distinct from (to_jsonb(old)-array['phase','finished_at','review_task_id'])
  or (old.phase='PENDING' and new.phase='REVIEW' and new.review_task_id is null)
  or (old.phase='PENDING' and new.phase='RESOLVED' and new.review_task_id is not null)
  or (old.phase='REVIEW' and new.review_task_id is distinct from old.review_task_id) then
  raise exception 'BOOKING_REFRESH_ATTEMPT_IMMUTABLE' using errcode='42501';end if;
 new.finished_at:=clock_timestamp();return new;
end $fn$;
create function public.crm_secretariat_booking_refresh_attempt_no_truncate() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'BOOKING_REFRESH_ATTEMPT_IMMUTABLE' using errcode='42501';end $fn$;
revoke all on function public.crm_secretariat_booking_refresh_attempt_transition(),
 public.crm_secretariat_booking_refresh_attempt_no_truncate() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_refresh_attempt_transition(),public.crm_secretariat_booking_refresh_attempt_no_truncate() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid in('public.crm_secretariat_booking_refresh_attempt_transition()'::regprocedure,
   'public.crm_secretariat_booking_refresh_attempt_no_truncate()'::regprocedure) and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_attempt_transition()','EXECUTE')
    or has_function_privilege(r.oid,'public.crm_secretariat_booking_refresh_attempt_no_truncate()','EXECUTE'))) then
  raise exception 'BOOKING_REFRESH_ATTEMPT_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_refresh_attempt_transition before insert or update or delete
 on public.crm_secretariat_booking_refresh_attempts for each row execute function public.crm_secretariat_booking_refresh_attempt_transition();
create trigger secretariat_refresh_attempt_no_truncate before truncate
 on public.crm_secretariat_booking_refresh_attempts for each statement execute function public.crm_secretariat_booking_refresh_attempt_no_truncate();
alter table public.crm_secretariat_booking_refresh_attempts enable always trigger secretariat_refresh_attempt_transition;
alter table public.crm_secretariat_booking_refresh_attempts enable always trigger secretariat_refresh_attempt_no_truncate;
-- Either transition to RESOLVED is valid only inside a future atomically
-- verified token save, including a late provider result after REVIEW. The
-- REVIEW transition must atomically create its task. A trusted host detecting
-- UNKNOWN may do this immediately; a crash scanner must instead establish an
-- expired lease. Its task ID is retained on late resolution. No runtime gets
-- authority to perform these transitions.

-- STAGED, UNAPPLIED. No real policy or issuer activation is created here.
-- A test-policy match is not proof of operator provenance or a human click.
do $guard$ begin
 if current_user<>'crm_secretariat_progress_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
    (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_progress_scope_preflight(uuid,uuid,uuid,uuid,uuid,uuid)') is null
   or to_regprocedure('public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)') is null
 then raise exception 'SECRETARIAT_BOOTSTRAP_INSTALLER_REQUIRED' using errcode='42501';end if;
 -- Default deny pending owner/role/DDL and helper-profile qualification.
 raise exception 'SECRETARIAT_BOOTSTRAP_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create table public.crm_secretariat_bootstrap_test_policies (
 id uuid primary key,workspace_id uuid not null,project_id uuid not null,grant_id uuid not null unique,
 original_operation_id uuid not null,lead_id uuid not null,organizer_id uuid not null,contact_id uuid not null,
 recipient_digest text not null check(recipient_digest~'^[a-f0-9]{64}$'),selected_start timestamptz not null,
 selected_end timestamptz not null,not_before timestamptz not null,expires_at timestamptz not null,revoked_at timestamptz,
 purpose text not null check(purpose='SYNTHETIC_INTERNAL_TEST'),check(selected_end>selected_start),check(expires_at>not_before)
);
alter table public.crm_secretariat_bootstrap_test_policies enable row level security;
alter table public.crm_secretariat_bootstrap_test_policies force row level security;
create policy secretariat_bootstrap_policy_owner on public.crm_secretariat_bootstrap_test_policies to current_user using(true) with check(true);
revoke all on public.crm_secretariat_bootstrap_test_policies from public,novalure_app,novalure_tenant_app;
do $policy_acl$ begin
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   where c.oid='public.crm_secretariat_bootstrap_test_policies'::regclass and a.grantee<>c.relowner)
  or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
    and r.rolname not in ('pg_read_all_data','pg_write_all_data')
    and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or pg_has_role(r.oid,'pg_read_all_data','MEMBER')
      or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
      or has_table_privilege(r.oid,'public.crm_secretariat_bootstrap_test_policies','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r.oid,'public.crm_secretariat_bootstrap_test_policies','SELECT,INSERT,UPDATE,REFERENCES'))) then
  raise exception 'SECRETARIAT_BOOTSTRAP_POLICY_ACL_DENIED' using errcode='42501';end if;
end $policy_acl$;

-- Boolean consistency only. The pre-provisioned policy is not itself proof of
-- its origin; this cannot create an authorized target or a decision.
create function public.crm_secretariat_bootstrap_contact_probe(p_policy uuid,p_workspace uuid,p_project uuid,p_owner uuid,
 p_identity uuid,p_session uuid,p_grant uuid) returns boolean language plpgsql volatile security definer
set search_path=pg_catalog,public as $fn$
declare p public.crm_secretariat_bootstrap_test_policies; address text;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_policy is null or p_workspace is null or p_project is null
   or p_owner is null or p_identity is null or p_session is null or p_grant is null
   or p_owner::text is distinct from current_setting('app.actor_id',true)
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or nullif(current_setting('app.secretariat_bootstrap_policy',true),'') is not null then return false;end if;
 select * into p from public.crm_secretariat_bootstrap_test_policies where id=p_policy and workspace_id=p_workspace
   and project_id=p_project and grant_id=p_grant and purpose='SYNTHETIC_INTERNAL_TEST' and revoked_at is null
   and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_progress_scope_preflight(p_workspace,p_project,p_owner,p_identity,p_session,p_grant) is not true
   or public.crm_secretariat_bootstrap_grant_matches(p_grant,p_workspace,p_project,p.original_operation_id,p.lead_id,p.organizer_id,
      p.contact_id,p.recipient_digest,p.selected_start,p.selected_end) is not true then return false;end if;
 perform set_config('app.secretariat_bootstrap_policy',p.id::text,true);
 select lower(c.email collate "C") into address from public.contacts c where c.id=p.contact_id and c.workspace_id=p.workspace_id
   and c.email is not null and length(c.email) between 1 and 254 and c.email~'^[!-~]+$'
   and c.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$' for share;
 if not found or encode(public.digest(convert_to(address,'UTF8'),'sha256'),'hex') is distinct from p.recipient_digest then
   perform set_config('app.secretariat_bootstrap_policy','',true);return false;end if;
 if public.crm_secretariat_bootstrap_grant_matches(p_grant,p_workspace,p_project,p.original_operation_id,p.lead_id,p.organizer_id,
      p.contact_id,p.recipient_digest,p.selected_start,p.selected_end) is not true then
   perform set_config('app.secretariat_bootstrap_policy','',true);return false;end if;
 if public.crm_secretariat_progress_scope_preflight(p_workspace,p_project,p_owner,p_identity,p_session,p_grant) is not true then
   perform set_config('app.secretariat_bootstrap_policy','',true);return false;end if;
 perform set_config('app.secretariat_bootstrap_policy','',true);
 return p.expires_at>clock_timestamp() and p.not_before<=clock_timestamp();
exception when others then return false;
end $fn$;
create function public.crm_secretariat_bootstrap_issuer(p_policy uuid,p_workspace uuid,p_project uuid,p_owner uuid,
 p_identity uuid,p_session uuid,p_grant uuid) returns boolean language plpgsql volatile security definer
set search_path=pg_catalog,public as $fn$
begin
 -- Intentional hard stop: no target/selection write, no qualified UI click,
 -- no Receipt or actual calendar-availability binding has been established.
 return false;
end $fn$;
revoke all on function public.crm_secretariat_bootstrap_contact_probe(uuid,uuid,uuid,uuid,uuid,uuid,uuid),
 public.crm_secretariat_bootstrap_issuer(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_bootstrap_contact_probe(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
  execute 'revoke all on function public.crm_secretariat_bootstrap_issuer(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid in ('public.crm_secretariat_bootstrap_contact_probe(uuid,uuid,uuid,uuid,uuid,uuid,uuid)'::regprocedure,
    'public.crm_secretariat_bootstrap_issuer(uuid,uuid,uuid,uuid,uuid,uuid,uuid)'::regprocedure)
    and a.privilege_type='EXECUTE' and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'SECRETARIAT_BOOTSTRAP_ACL_DENIED' using errcode='42501';end if;
end $acl$;

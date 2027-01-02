-- DBA-only rollback of bd_sales_mandate_locks.sql, before first issuance.
-- Run only against the independently matched installation and original object
-- inventory, while issuance is off and all release sessions are drained.
-- In the installation transaction use ROLLBACK instead. Unknown COMMIT: reconcile.
-- After use: preserve receipts, quarantine the role and follow manage_pair RETURN.
begin;
set local lock_timeout='3s';
set local statement_timeout='10s';
set local search_path=pg_catalog,pg_temp;
set local row_security=off;
-- Supply bd_sales.install_digest from the independent install record before
-- this transaction, never derive the expected value from the live database.
-- The DBA must hold the independently qualified owner lease for these two
-- tables. Locks survive RESET ROLE until this same transaction ends.
set local role crm_autonomous_metadata_owner;
lock table public.crm_autonomous_workloads,public.crm_autonomous_access_grants in share row exclusive mode;
reset role;
lock table public.project_pipeline_permissions in share row exclusive mode;
lock table public.crm_command_receipts,public.projects,public.audit_logs,public.auth_sessions,
  public.auth_identities,public.workspace_users,public.workspaces,
  bd_sales_private.lock_admin_pin,bd_sales_private.lock_profile_pin,bd_sales_private.actor_mandate,bd_sales_private.identity_restore,
  bd_sales_private.actor_pair,bd_sales_private.actor_return,bd_sales_private.mandate_readback,
  bd_sales_private.claim,bd_sales_private.acceptance,bd_sales_private.audit in share mode;
do $guard$
begin
  if (select count(*) from pg_catalog.pg_locks where pid=pg_backend_pid()
        and locktype='relation' and granted and mode='ShareRowExclusiveLock'
        and relation in ('public.project_pipeline_permissions'::regclass,
          'public.crm_autonomous_workloads'::regclass,'public.crm_autonomous_access_grants'::regclass))<>3
  then raise exception 'BD_SALES_TRIGGER_LOCKS'; end if;
  if current_user<>session_user or current_user<>'neondb_owner'
    or not exists(select from bd_sales_private.lock_admin_pin p where p.dba=session_user::regrole::oid
       and p.dba=current_setting('bd_sales.dba_oid',true)::oid
       and not exists(select from pg_auth_members m where m.member=p.lock_owner or m.roleid=p.dba
         or (m.roleid=p.lock_owner and m.oid<>p.edge)))
  then raise exception 'mandate rollback administrator drift'; end if;
  if (select digest from bd_sales_private.lock_install_state) is distinct from
     current_setting('bd_sales.install_digest',true)
  then raise exception 'BD_SALES_INSTALL_DRIFT'; end if;
  if exists(select from bd_sales_private.actor_pair)
    or exists(select from bd_sales_private.actor_return)
    or exists(select from bd_sales_private.mandate_readback)
    or exists(select from bd_sales_private.claim)
    or exists(select from bd_sales_private.acceptance)
    or exists(select from bd_sales_private.audit)
    or exists(select from bd_sales_private.actor_mandate)
    or exists(select from public.crm_command_receipts
      where operation='bd_sales.pair.authorize' and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
        and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2')
  then raise exception 'BD_SALES_RECONCILE_ONLY'; end if;
end $guard$;
drop view bd_sales_private.lock_install_state restrict;
grant bd_sales_mandate_lock_owner to neondb_owner with set true, inherit false, admin false granted by neondb_owner;
set local role bd_sales_mandate_lock_owner;
drop function public.bd_sales_lock_owner_session(uuid,uuid,timestamptz) restrict;
drop function bd_sales_private.lock_original(uuid,uuid,text,text) restrict;
drop function bd_sales_private.lock_pair_session(uuid,text,uuid,text) restrict;
drop function bd_sales_private.require_lock_profile() restrict;
reset role;
revoke bd_sales_mandate_lock_owner from neondb_owner granted by neondb_owner restrict;
do $restored$
begin
  if not exists(select from bd_sales_private.lock_admin_pin p join pg_auth_members m
    on m.oid=p.edge and m.roleid=p.lock_owner and m.member=p.dba
    where m.admin_option and not m.set_option and not m.inherit_option and m.grantor=10
      and p.dba=session_user::regrole::oid and not exists(select from pg_auth_members x
        where x.roleid=m.roleid and x.oid<>m.oid))
  then raise exception 'mandate admin lease drift'; end if;
end $restored$;
do $undo$
declare rel text;
begin
  foreach rel in array array['auth_sessions','auth_identities','workspace_users','workspaces'] loop
    execute format('drop trigger bd_pair_no_update on public.%I restrict',rel);
  end loop;
  foreach rel in array array['projects','audit_logs','crm_command_receipts'] loop
    execute format('drop policy bd_pair_lock_limit on public.%I restrict',rel);
    execute format('drop policy bd_pair_lock on public.%I restrict',rel);
  end loop;
end $undo$;
drop function bd_sales_private.reject_lock_update() restrict;
revoke select(id,workspace_id,workspace_user_id,auth_identity_id,mfa_verified_at,revoked_at,expires_at),update(id)
  on public.auth_sessions from bd_sales_mandate_lock_owner restrict;
revoke select(id,identity_purpose,credential_state,disabled_at),update(id)
  on public.auth_identities from bd_sales_mandate_lock_owner restrict;
revoke select(id,workspace_id,auth_identity_id,role,status),update(id)
  on public.workspace_users from bd_sales_mandate_lock_owner restrict;
revoke select(id,workspace_id,project_id,actor_user_id,operation,response,audit_reference,correlation_id,
  data_classification,data_purpose,request_hash),update(id)
  on public.crm_command_receipts from bd_sales_mandate_lock_owner restrict;
revoke select(id,workspace_id,project_id,actor_user_id,action,entity_type,after),update(id)
  on public.audit_logs from bd_sales_mandate_lock_owner restrict;
revoke select(id,operating_model),update(id) on public.workspaces from bd_sales_mandate_lock_owner restrict;
revoke select(id,workspace_id,status,division,data_classification,data_purpose),update(id)
  on public.projects from bd_sales_mandate_lock_owner restrict;
drop table bd_sales_private.lock_profile_pin,bd_sales_private.lock_admin_pin restrict;
-- The DBA transaction host must perform each owner section under its
-- independently authorized owner and restore each temporary edge before COMMIT.
-- No CASCADE or object discovery for deletion. Missing dependencies abort.
-- Identity table administrator
drop trigger bd_sales_identity_guard on public.auth_identities restrict;
drop trigger bd_sales_session_guard on public.auth_sessions restrict;
drop trigger bd_sales_member_guard on public.workspace_users restrict;
drop trigger bd_sales_project_guard on public.project_pipeline_permissions restrict;
do $identity$
declare saved bd_sales_private.identity_restore%rowtype;
begin
  select * into strict saved from bd_sales_private.identity_restore;
  if not exists(select from pg_constraint where oid=saved.installed_oid
      and conrelid='public.auth_identities'::regclass and conname='auth_identity_service_purpose_check'
      and convalidated and pg_get_constraintdef(oid,false)=saved.installed_definition)
  then raise exception 'BD_SALES_CONSTRAINT_DRIFT'; end if;
  execute format('alter table public.auth_identities add constraint bd_restore_identity %s',saved.original_definition);
  alter table public.auth_identities drop constraint auth_identity_service_purpose_check restrict;
  alter table public.auth_identities rename constraint bd_restore_identity to auth_identity_service_purpose_check;
  execute format('comment on constraint auth_identity_service_purpose_check on public.auth_identities is %L',saved.original_comment);
  if not exists(select from pg_constraint where conrelid='public.auth_identities'::regclass
    and conname='auth_identity_service_purpose_check' and convalidated
    and pg_get_constraintdef(oid,false)=saved.original_definition
    and obj_description(oid,'pg_constraint') is not distinct from saved.original_comment)
  then raise exception 'BD_SALES_CONSTRAINT_RESTORE'; end if;
end $identity$;
drop table bd_sales_private.identity_restore restrict;
-- Autonomous metadata owner
set local role crm_autonomous_metadata_owner;
drop trigger bd_sales_workload_guard on public.crm_autonomous_workloads restrict;
drop trigger bd_sales_grant_guard on public.crm_autonomous_access_grants restrict;
reset role;
-- Provisioning function owner
drop function bd_sales_private.manage_pair(uuid,text,text,text) restrict;
-- Sales metadata owner
drop table bd_sales_private.actor_return,bd_sales_private.actor_pair,
  bd_sales_private.mandate_readback,bd_sales_private.actor_mandate,
  bd_sales_private.acceptance,bd_sales_private.audit,bd_sales_private.claim restrict;
drop function bd_sales_private.lock_return_pair(),bd_sales_private.guard_pair(),bd_sales_private.check_guard_xid(),
  bd_sales_private.guard_commit(),bd_sales_private.begin_read(uuid,text,text,uuid,text,bigint),
  bd_sales_private.accept_once(uuid,uuid),bd_sales_private.guard() restrict;
drop schema bd_sales_private restrict;
-- Host verifies restoration of the independent pre-install ACLs and role
-- memberships before issuing COMMIT. Otherwise ROLLBACK.

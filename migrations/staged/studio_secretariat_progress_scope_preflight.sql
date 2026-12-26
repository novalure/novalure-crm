-- STAGED, UNAPPLIED. Read-only profile probe; TRUE proves neither personal
-- MFA nor a progress issuer, selection, Owner decision or booking authority.
do $guard$
begin
 if current_user<>'crm_secretariat_progress_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
      and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
   or not has_function_privilege(current_user,'public.crm_secretariat_progress_source_scope(uuid)','EXECUTE')
   or not has_function_privilege(current_user,'public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid)','EXECUTE')
   or not has_function_privilege(current_user,'public.crm_lock_project_access(uuid,uuid,boolean)','EXECUTE')
   or not has_function_privilege(current_user,'public.crm_lock_active_member(uuid,uuid)','EXECUTE')
   or not has_function_privilege(current_user,'public.crm_lock_active_session(uuid,uuid)','EXECUTE')
 then raise exception 'SECRETARIAT_PROGRESS_SCOPE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_progress_scope_preflight(p_workspace uuid,p_project uuid,p_owner uuid,
 p_identity uuid,p_session uuid,p_grant uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare member record;deadline timestamptz;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_owner is null or p_identity is null or p_session is null or p_grant is null
   or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_project is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or p_owner::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 select * into member from public.crm_lock_active_member(p_workspace,p_owner);
 if not found or member.role<>'owner' or member.auth_identity_id is distinct from p_identity
   or public.crm_lock_active_session(p_session,p_identity) is not true then return false;end if;
 deadline:=public.crm_secretariat_progress_session_deadline(p_workspace,p_owner,p_identity,p_session);
 if deadline is null or deadline<=clock_timestamp()
   or public.crm_lock_project_access(p_workspace,p_project,true) is not true
   or public.crm_secretariat_progress_source_scope(p_grant) is not true then return false;end if;
 if public.crm_lock_active_session(p_session,p_identity) is not true then return false;end if;
 if public.crm_lock_project_access(p_workspace,p_project,true) is not true then return false;end if;
 if public.crm_secretariat_progress_source_scope(p_grant) is not true then return false;end if;
 -- Separate statement: no optimizer can move this clock check before a lock.
 return deadline>clock_timestamp();
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_progress_scope_preflight(uuid,uuid,uuid,uuid,uuid,uuid)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_progress_scope_preflight(uuid,uuid,uuid,uuid,uuid,uuid)'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner) then
   raise exception 'SECRETARIAT_PROGRESS_SCOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

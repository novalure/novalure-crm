-- STAGED, UNAPPLIED. Personal-session deadline only. The existing guarded
-- Owner/MFA predicate takes the real personal identity/session locks; this
-- function neither confirms a decision nor issues progress or a booking.
do $guard$
begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)') is null
 then raise exception 'SECRETARIAT_PROGRESS_SESSION_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_progress_session_deadline(p_workspace uuid,p_owner uuid,p_identity uuid,p_session uuid)
returns timestamptz language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare deadline timestamptz;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_owner is null or p_identity is null or p_session is null
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or p_owner::text is distinct from current_setting('app.actor_id',true)
   or public.crm_secretariat_booking_owner_publication_identity(p_workspace,p_owner,p_identity,p_session) is not true then return null;end if;
 select least(s.expires_at,s.mfa_verified_at+interval '15 minutes') into deadline from public.auth_sessions s
   where s.id=p_session and s.workspace_id=p_workspace and s.workspace_user_id=p_owner and s.auth_identity_id=p_identity
     and s.revoked_at is null and s.expires_at>clock_timestamp() and s.mfa_verified_at<=clock_timestamp()
     and s.mfa_verified_at>clock_timestamp()-interval '15 minutes' for share;
 if not found or deadline is null or not isfinite(deadline) or deadline<=clock_timestamp() then return null;end if;
 return deadline;
exception when others then return null;
end $fn$;
revoke all on function public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('crm_secretariat_progress_owner') is not null then
   execute 'revoke all on function public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid) from crm_secretariat_progress_owner';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_progress_session_deadline(uuid,uuid,uuid,uuid)'::regprocedure and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
   raise exception 'SECRETARIAT_PROGRESS_SESSION_ACL_DENIED' using errcode='42501';end if;
end $acl$;

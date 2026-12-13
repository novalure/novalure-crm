-- DRAFT ONLY. Narrow personal read gate for the neutral refresh-review UI.
-- Unlike a Reconnect write it does not demand fresh MFA, but the host must
-- authenticate the real cookie and enforce the existing session/MFA policy.
-- The returned expiry is private and must be checked across COMMIT by host.
do $guard$
declare own oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner'); rel text;
begin
 if current_user<>session_user or writer is null
  or not exists(select 1 from pg_roles where oid=writer and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=writer)
  or exists(select 1 from pg_roles r where r.oid not in(own,writer) and not r.rolsuper
   and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,own,'MEMBER')))
  or pg_has_role(writer,own,'MEMBER') then raise exception 'BOOKING_REFRESH_OWNER_SESSION_INSTALLER_DENIED' using errcode='42501';end if;
 foreach rel in array array['workspace_users','auth_identities','auth_sessions','workspaces'] loop
  if not exists(select 1 from pg_class where oid=to_regclass('public.'||rel) and relowner=own
   and not relrowsecurity and not relforcerowsecurity) then
   raise exception 'BOOKING_REFRESH_OWNER_SESSION_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
 raise exception 'BOOKING_REFRESH_OWNER_SESSION_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_owner_session_gate(p_workspace uuid,p_owner uuid,p_session uuid)
returns timestamptz language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare deadline timestamptz;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
  or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  or p_owner is null or p_session is null or p_workspace::text is distinct from current_setting('app.tenant_id',true)
  or p_owner::text is distinct from current_setting('app.actor_id',true) then return null;end if;
 lock table public.workspace_users,public.auth_identities,public.auth_sessions,public.workspaces in access share mode;
 if exists(select 1 from pg_catalog.pg_class where oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
   'public.auth_sessions'::regclass,'public.workspaces'::regclass)
   and (relowner<>current_user::regrole or relrowsecurity or relforcerowsecurity)) then return null;end if;
 select s.expires_at into deadline from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
  join public.auth_sessions s on s.workspace_id=u.workspace_id and s.workspace_user_id=u.id and s.auth_identity_id=i.id
  join public.workspaces w on w.id=u.workspace_id and w.operating_model='novalure_internal'
  where u.workspace_id=p_workspace and u.id=p_owner and u.status='active' and u.role in('owner','admin','agent')
   and u.product_role in('platform_admin','novalureServiceOps','novalureAdmin','novalure_sales',
     'novalure_onboarding','novalure_customer_success','novalure_operator')
   and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null
   and s.id=p_session and s.revoked_at is null and s.expires_at>clock_timestamp() for share of u,i,s,w;
 if not found or deadline<=clock_timestamp() then return null;end if;
 return deadline;
end $fn$;
revoke all on function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$
declare target oid:='public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)'::regprocedure;
 writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid) to crm_booking_reconnect_writer_owner;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid=target and a.grantee not in(f.proowner,writer))
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,writer) and not r.rolsuper
   and has_function_privilege(r.oid,target,'EXECUTE')) then raise exception 'BOOKING_REFRESH_OWNER_SESSION_ACL_DENIED' using errcode='42501';end if;
end $acl$;

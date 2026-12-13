-- DRAFT ONLY. Original-table-owner gate for a personal Organizer. This does
-- not validate a browser cookie, OAuth state, OIDC, a MAC, or authorize a write.
-- It is private to the new NOLOGIN reconnect writer role. A trusted host must
-- bind the signed session reference to the real personal cookie session.
do $guard$
declare own oid:=current_user::regrole; writer oid:=to_regrole('crm_booking_reconnect_writer_owner'); rel text;
begin
 if current_user<>session_user or writer is null or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_catalog.pg_roles where oid=writer and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_catalog.pg_auth_members where member=writer)
   or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(own,writer) and not r.rolsuper
     and (pg_has_role(r.oid,writer,'MEMBER') or pg_has_role(r.oid,own,'MEMBER')))
   or pg_has_role(writer,own,'MEMBER') then
  raise exception 'BOOKING_RECONNECT_PERSONAL_INSTALLER_DENIED' using errcode='42501';end if;
 foreach rel in array array['workspace_users','auth_identities','auth_sessions','workspace_module_settings','workspaces'] loop
  if not exists(select 1 from pg_catalog.pg_class where oid=to_regclass('public.'||rel) and relowner=own
    and not relrowsecurity and not relforcerowsecurity) then
   raise exception 'BOOKING_RECONNECT_PERSONAL_TABLE_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
end $guard$;
create function public.crm_booking_reconnect_personal_gate(p_workspace uuid,p_actor uuid,p_session uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_actor is null or p_session is null
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or p_actor::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 lock table public.workspace_users,public.auth_identities,public.auth_sessions,public.workspace_module_settings,public.workspaces in access share mode;
 if exists(select 1 from pg_catalog.pg_class where oid in ('public.workspace_users'::regclass,'public.auth_identities'::regclass,
   'public.auth_sessions'::regclass,'public.workspace_module_settings'::regclass,'public.workspaces'::regclass)
   and (relowner<>current_user::regrole or relrowsecurity or relforcerowsecurity)) then return false;end if;
 -- This internal-pilot role allowlist is intentionally narrower than the
 -- general Booking product matrix and must remain covered by its matrix test.
 perform 1 from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
  join public.auth_sessions s on s.workspace_id=u.workspace_id and s.workspace_user_id=u.id and s.auth_identity_id=i.id
  join public.workspace_module_settings m on m.workspace_id=u.workspace_id and m.module_key='calendar'
  join public.workspaces w on w.id=u.workspace_id and w.operating_model='novalure_internal'
  where u.workspace_id=p_workspace and u.id=p_actor and u.status='active' and u.role in('owner','admin','agent')
   and u.product_role in('platform_admin','novalureServiceOps','novalureAdmin','novalure_sales',
     'novalure_onboarding','novalure_customer_success','novalure_operator')
   and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null and m.enabled
   and s.id=p_session and s.revoked_at is null and s.expires_at>clock_timestamp()
   and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes'
  for share of u,i,s,m,w;
 if not found then return false;end if;
 return exists(select 1 from public.auth_sessions s where s.id=p_session and s.workspace_id=p_workspace
  and s.workspace_user_id=p_actor and s.revoked_at is null and s.expires_at>clock_timestamp()
  and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes');
end $fn$;
revoke all on function public.crm_booking_reconnect_personal_gate(uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$
declare writer oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_reconnect_personal_gate(uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_booking_reconnect_personal_gate(uuid,uuid,uuid) to crm_booking_reconnect_writer_owner;
 if exists(select 1 from pg_catalog.pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_reconnect_personal_gate(uuid,uuid,uuid)'::regprocedure and a.grantee not in(f.proowner,writer))
  or exists(select 1 from pg_catalog.pg_roles r where r.oid not in(current_user::regrole,writer) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_reconnect_personal_gate(uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'BOOKING_RECONNECT_PERSONAL_ACL_DENIED' using errcode='42501';end if;
end $acl$;

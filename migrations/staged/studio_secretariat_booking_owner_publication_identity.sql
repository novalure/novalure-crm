-- DRAFT ONLY. Personal Owner/MFA predicate for the narrowly scoped metadata
-- publication policy. A TRUE is not an explicit confirmation. No runtime
-- role receives EXECUTE; host and identity must still be authenticated.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE') or to_regrole('crm_website_sales_metadata_owner') is null
   or exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
   or coalesce(pg_has_role(to_regrole('novalure_app'),to_regrole('crm_website_sales_metadata_owner'),'MEMBER'),false)
   or coalesce(pg_has_role(to_regrole('novalure_tenant_app'),to_regrole('crm_website_sales_metadata_owner'),'MEMBER'),false)
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor'),to_regrole('crm_website_sales_metadata_owner'),'MEMBER'),false)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,to_regrole('crm_website_sales_metadata_owner'))
     and not r.rolsuper and pg_has_role(r.oid,to_regrole('crm_website_sales_metadata_owner'),'MEMBER')) then
  raise exception 'SECRETARIAT_OWNER_PUBLICATION_IDENTITY_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_publication_identity(p_workspace uuid,p_owner uuid,p_identity uuid,p_session uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_app' or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_owner is null or p_identity is null or p_session is null
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or p_owner::text is distinct from current_setting('app.actor_id',true)
   or not exists(select 1 from pg_catalog.pg_proc f join pg_catalog.pg_class t on t.oid='public.auth_identities'::regclass
     where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_disabled_gate(uuid,uuid,uuid,uuid)')
       and f.proowner=t.relowner and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
       and f.prorettype='boolean'::regtype and f.pronargs=4 and f.proconfig=ARRAY['search_path=pg_catalog, public']
       and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql') and has_function_privilege(current_user,f.oid,'EXECUTE')
       and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='6f6b312cc81362494367b2dbb8f643a96213a2b8f95ed8c9394809b092cd7bf1'
       and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole))) then return false;end if;
 perform 1 from public.workspace_users m join public.auth_identities i on i.id=m.auth_identity_id
  join public.auth_sessions s on s.workspace_user_id=m.id and s.workspace_id=m.workspace_id and s.auth_identity_id=i.id
  join public.workspaces w on w.id=m.workspace_id
  where m.workspace_id=p_workspace and m.id=p_owner and m.role='owner' and m.status='active'
    and i.id=p_identity and i.identity_purpose='human' and i.credential_state='active'
    and w.operating_model='novalure_internal' and s.id=p_session and s.revoked_at is null and s.expires_at>clock_timestamp()
    and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes'
  for share of m,i,s,w;
 if not found or public.crm_secretariat_booking_owner_disabled_gate(p_workspace,p_owner,p_identity,p_session) is not true then return false;end if;
 return exists(select 1 from public.auth_sessions s where s.id=p_session and s.workspace_user_id=p_owner
  and s.workspace_id=p_workspace and s.auth_identity_id=p_identity and s.revoked_at is null and s.expires_at>clock_timestamp()
  and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes');
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid) to crm_website_sales_metadata_owner;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)'::regprocedure
    and a.grantee not in(f.proowner,to_regrole('crm_website_sales_metadata_owner')))
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,to_regrole('crm_website_sales_metadata_owner'))
   and not r.rolsuper and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_PUBLICATION_IDENTITY_ACL_DENIED' using errcode='42501';end if;
end $acl$;

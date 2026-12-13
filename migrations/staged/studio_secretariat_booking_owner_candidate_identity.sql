-- DRAFT ONLY. Protected personal-Owner preview entry point. Returns private
-- recipient data only to the future authenticated no-store Owner host; no
-- runtime EXECUTE is granted by this stage and no decision is recorded.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid)') is null then
  raise exception 'SECRETARIAT_OWNER_CANDIDATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_candidate(p_grant uuid,p_auth_session uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare ws uuid; actor uuid; identity_id uuid; auth_deadline timestamptz; valid_until timestamptz; result jsonb;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_grant is null or p_auth_session is null then return null;end if;
 ws:=nullif(current_setting('app.tenant_id',true),'')::uuid;
 actor:=nullif(current_setting('app.actor_id',true),'')::uuid;
 if ws is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid or actor is null then return null;end if;
 select i.id,least(s.expires_at,s.mfa_verified_at+interval '15 minutes') into identity_id,auth_deadline from public.workspace_users m
  join public.auth_identities i on i.id=m.auth_identity_id
  join public.auth_sessions s on s.workspace_user_id=m.id and s.workspace_id=m.workspace_id and s.auth_identity_id=i.id
  join public.workspaces w on w.id=m.workspace_id
  where m.workspace_id=ws and m.id=actor and m.role='owner' and m.status='active'
    and w.operating_model='novalure_internal' and i.identity_purpose='human' and i.credential_state='active'
    and s.id=p_auth_session and s.revoked_at is null and s.expires_at>clock_timestamp()
    and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes' for share of m,i,s,w;
 if not found or public.crm_secretariat_booking_owner_publication_identity(ws,actor,identity_id,p_auth_session) is not true
   or not exists(select 1 from pg_catalog.pg_proc f where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_candidate_metadata(uuid,uuid,uuid,uuid)')
     and f.proowner=to_regrole('crm_website_sales_metadata_owner') and f.prosecdef and not f.proleakproof
     and f.provolatile='v' and f.proparallel='u' and f.pronargs=4 and f.prorettype='jsonb'::regtype
     and f.proconfig=ARRAY['search_path=pg_catalog, public'] and f.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
     and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='78d85d9c74c8f355d98a1cc4d8f11a1ef344c70cbd1f150c5e197b9d3964dfb3'
     and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole))) then return null;end if;
 result:=public.crm_secretariat_booking_owner_candidate_metadata(p_grant,actor,identity_id,p_auth_session);
 if result is null or public.crm_secretariat_booking_owner_publication_identity(ws,actor,identity_id,p_auth_session) is not true
   or result->>'validUntil' is null then return null;end if;
 valid_until:=date_trunc('milliseconds',least((result->>'validUntil')::timestamptz,auth_deadline));
 if valid_until<=clock_timestamp() then return null;end if;
 -- Private host must validate this deadline before and after COMMIT, then
 -- strip it before rendering the Owner-only no-store response.
 return jsonb_set(result,'{validUntil}',to_jsonb(to_char(valid_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_candidate(uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_candidate(uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_candidate(uuid,uuid)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_candidate(uuid,uuid)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_CANDIDATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

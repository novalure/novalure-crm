-- DRAFT ONLY. Identity-owner phase, not routed or granted to runtime.
-- This gate verifies a personal Owner session; the host must separately show
-- the exact decision bytes and obtain the Owner's explicit confirmation.
do $guard$
begin
 if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid,timestamptz)') is null
 then raise exception 'SECRETARIAT_OWNER_GATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create function public.crm_secretariat_booking_decide(p_grant uuid,p_auth_session uuid,p_bytes text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare ws uuid; actor uuid; identity_id uuid; session_deadline timestamptz; result jsonb;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_grant is null or p_auth_session is null or p_bytes is null then
   raise exception 'SECRETARIAT_OWNER_DECISION_DENIED' using errcode='42501';end if;
 ws:=nullif(current_setting('app.tenant_id',true),'')::uuid;
 actor:=nullif(current_setting('app.actor_id',true),'')::uuid;
 if ws is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid or actor is null then
   raise exception 'SECRETARIAT_OWNER_DECISION_DENIED' using errcode='42501';end if;
 select i.id,least(s.expires_at,s.mfa_verified_at+interval '15 minutes') into identity_id,session_deadline from public.workspace_users m
   join public.auth_identities i on i.id=m.auth_identity_id
   join public.auth_sessions s on s.workspace_user_id=m.id and s.workspace_id=m.workspace_id and s.auth_identity_id=i.id
   join public.workspaces w on w.id=m.workspace_id
   where m.workspace_id=ws and m.id=actor and m.role='owner' and m.status='active'
     and w.operating_model='novalure_internal' and i.identity_purpose='human' and i.credential_state='active'
     and s.id=p_auth_session and s.revoked_at is null and s.expires_at>clock_timestamp()
     and s.mfa_verified_at is not null and s.mfa_verified_at<=clock_timestamp() and s.mfa_verified_at>clock_timestamp()-interval '15 minutes'
   for share of m,i,s,w;
 if not found then raise exception 'SECRETARIAT_OWNER_DECISION_DENIED' using errcode='42501';end if;
 result:=public.crm_secretariat_booking_record_owner_decision(p_grant,p_bytes,actor,identity_id,p_auth_session,session_deadline);
 -- Recheck time after any metadata locks; transaction rollback removes record.
 if result is null or result->>'validUntil' is null or (result->>'validUntil')::timestamptz<=clock_timestamp()
   or (result->>'validUntil')::timestamptz>session_deadline
   or not exists(select 1 from public.auth_sessions where id=p_auth_session and revoked_at is null
   and expires_at>clock_timestamp() and mfa_verified_at<=clock_timestamp() and mfa_verified_at>clock_timestamp()-interval '15 minutes') then
   raise exception 'SECRETARIAT_OWNER_DECISION_DENIED' using errcode='42501';end if;
 return result;
end $fn$;
revoke all on function public.crm_secretariat_booking_decide(uuid,uuid,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_decide(uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- Metadata helper EXECUTE for this owner and runtime EXECUTE for this function
-- are intentionally absent. Neither function is an approved pilot deployment.

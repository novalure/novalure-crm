-- DRAFT ONLY. SQL return does not authorize Microsoft access: the protected
-- host must verify OIDC/signature and obtain explicit COMMIT acknowledgement.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regprocedure('public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint)') is null
  or to_regclass('public.crm_secretariat_booking_refresh_start_nonces') is null then
  raise exception 'BOOKING_REFRESH_START_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_REFRESH_START_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_start(p_principal uuid,p_grant uuid,p_connection uuid,p_attempt uuid,
 p_revision bigint,p_nonce uuid,p_expires bigint,p_verified_key text,p_request_bytes text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record; actual_key text; nonce_inserted boolean; deadline timestamptz;
begin
 if p_principal is null or p_grant is null or p_connection is null or p_attempt is null or p_revision is null
  or p_nonce is null or p_expires is null or p_verified_key is null or p_request_bytes is null or octet_length(p_request_bytes)>4096
  or p_request_bytes is distinct from '{"action":"refresh_start","body":{"connectionId":"'||p_connection::text
   ||'","connectionRevision":'||p_revision::text||',"refreshAttemptId":"'||p_attempt::text||'","startGrantId":"'||p_grant::text||'"}}' then
  raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 actual_key:=public.crm_booking_refresh_start_lock(p_principal,p_grant,p_connection,p_revision,p_expires);
 if actual_key is null or actual_key is distinct from p_verified_key then
  raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 select workspace_id,organizer_id,ciphertext_hash into g from public.crm_secretariat_booking_refresh_start_grants
  where id=p_grant and principal_id=p_principal and connection_id=p_connection and connection_revision=p_revision;
 if not found then raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_refresh_start_nonces(grant_id,nonce,request_hash,expires_at)
  values(p_grant,p_nonce,encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex'),to_timestamp(p_expires::double precision))
  on conflict(grant_id,nonce) do nothing returning true into nonce_inserted;
 if nonce_inserted is distinct from true then raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 -- Unique PENDING/REVIEW blocks another start after lease or grant rotation.
 -- An existing attempt is never returned as a send-authorizing replay.
 insert into public.crm_secretariat_booking_refresh_attempts(id,workspace_id,organizer_id,connection_id,connection_revision,
  start_grant_id,start_principal_id,source_ciphertext_hash,lease_until)
  values(p_attempt,g.workspace_id,g.organizer_id,p_connection,p_revision,p_grant,p_principal,g.ciphertext_hash,
   clock_timestamp()+interval '60 seconds') returning lease_until into deadline;
 deadline:=date_trunc('milliseconds',least(deadline,to_timestamp(p_expires::double precision)));
 if deadline<=clock_timestamp() or public.crm_booking_refresh_start_lock(p_principal,p_grant,p_connection,p_revision,p_expires) is distinct from p_verified_key then
  raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 if deadline<=clock_timestamp() then raise exception 'BOOKING_REFRESH_START_DENIED' using errcode='42501';end if;
 return jsonb_build_object('status','CREATED','attemptId',p_attempt,
  'validUntil',to_char(deadline at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $fn$;
revoke all on function public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_start(uuid,uuid,uuid,uuid,bigint,uuid,bigint,text,text)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_START_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- Function/RLS/ACL/trigger profiles, trusted host and all legacy refresh,
-- booking and disconnect paths remain independent activation blockers.

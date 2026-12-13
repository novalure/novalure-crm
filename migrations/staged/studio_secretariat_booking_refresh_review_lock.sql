-- DRAFT ONLY. Private source of a purpose-specific public verification key.
-- OIDC and signature verification must happen in the protected host; supplied
-- principal/actor values and possession of a public key are not authority.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regclass('public.crm_secretariat_booking_refresh_review_grants') is null
  or to_regclass('public.crm_secretariat_booking_refresh_attempts') is null then
  raise exception 'BOOKING_REFRESH_REVIEW_LOCK_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_REFRESH_REVIEW_LOCK_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_review_lock(p_principal uuid,p_grant uuid,p_connection uuid,p_attempt uuid,p_expires bigint)
returns text language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record; a record; key_bytes bytea; now_epoch numeric;
begin
 now_epoch:=extract(epoch from clock_timestamp());
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_grant is null or p_connection is null or p_attempt is null or p_expires is null
   or p_expires<=now_epoch or p_expires>now_epoch+300 then return null;end if;
 select * into g from public.crm_secretariat_booking_refresh_review_grants r
  where r.id=p_grant and r.principal_id=p_principal and r.connection_id=p_connection and r.attempt_id=p_attempt
   and r.workspace_id::text=current_setting('app.tenant_id',true) and r.actor_user_id::text=current_setting('app.actor_id',true)
   and r.revoked_at is null and r.not_before<=clock_timestamp() and r.expires_at>=to_timestamp(p_expires::double precision)
  for share;
 if not found then return null;end if;
 select id,workspace_id,organizer_id,connection_id,phase into a from public.crm_secretariat_booking_refresh_attempts
  where id=p_attempt and workspace_id=g.workspace_id and organizer_id=g.organizer_id and connection_id=p_connection
   and phase in('PENDING','REVIEW') for update;
 if not found then return null;end if;
 begin key_bytes:=decode(translate(g.review_public_key,'-_','+/')||'=','base64');
 exception when invalid_parameter_value then return null;end;
 if octet_length(key_bytes)<>44 or substring(key_bytes from 1 for 12)<>decode('302a300506032b6570032100','hex')
  or translate(rtrim(encode(key_bytes,'base64'),'='),'+/','-_') is distinct from g.review_public_key
  or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<to_timestamp(p_expires::double precision)
  or extract(epoch from clock_timestamp())>=p_expires then return null;end if;
 return g.review_public_key;
end $fn$;
revoke all on function public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_REVIEW_LOCK_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- Key separation/provenance, OIDC/signature verification, nonce consumption,
-- task transaction, expiry after commit and dedicated host remain open.

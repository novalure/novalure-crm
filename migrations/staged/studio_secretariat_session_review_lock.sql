-- DRAFT ONLY. Returns a locked review public key, never a private key or
-- task permission. No runtime EXECUTE. The host must authenticate OIDC,
-- verify the fixed-domain proof, and invoke the task RPC in this transaction.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)') is null
 then raise exception 'SECRETARIAT_REVIEW_LOCK_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_session_review_lock(p_principal uuid,p_review uuid,p_booking uuid,
 p_hash text,p_session uuid,p_operation uuid) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare owner_id uuid;identity_id uuid;key_value text;booking_key text;deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_review is null or p_booking is null then return null;end if;
 select owner_user_id,owner_identity_id into owner_id,identity_id from public.crm_secretariat_booking_owner_decisions
   where grant_id=p_booking for share;
 if not found or public.crm_secretariat_session_review_owner_scope(p_principal,p_review,p_booking,p_hash,p_session,p_operation,owner_id,identity_id) is not true
 then return null;end if;
 select r.review_public_key,g.delegation_public_key,r.expires_at into key_value,booking_key,deadline
   from public.crm_secretariat_session_review_grants r join public.crm_secretariat_booking_pilot_grants g on g.id=r.booking_grant_id
   where r.id=p_review and r.booking_grant_id=p_booking and r.principal_id=p_principal and r.decision_hash=p_hash
     and r.session_id=p_session and r.operation_id=p_operation and r.purpose='SESSION_STATE_REVIEW'
     and r.revoked_at is null and r.not_before<=clock_timestamp() for share of r,g;
 if not found or key_value is not distinct from booking_key or deadline<=clock_timestamp()
   or public.crm_secretariat_session_review_owner_scope(p_principal,p_review,p_booking,p_hash,p_session,p_operation,owner_id,identity_id) is not true
   or deadline<=clock_timestamp() then return null;end if;
 -- Canonical SPKI byte separation is independently checked by the host and
 -- task RPC; this text check alone cannot establish cross-registry uniqueness.
 return key_value;
end $fn$;
revoke all on function public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid)'::regprocedure and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or has_function_privilege(r.oid,
       'public.crm_secretariat_session_review_lock(uuid,uuid,uuid,text,uuid,uuid)','EXECUTE')))
 then raise exception 'SECRETARIAT_REVIEW_LOCK_ACL_DENIED' using errcode='42501';end if;
end $acl$;

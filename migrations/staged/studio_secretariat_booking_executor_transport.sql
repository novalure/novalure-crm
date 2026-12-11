-- DRAFT ONLY. Dedicated executor transport: no CREATE ROLE, runtime EXECUTE,
-- OIDC verification or booking effect. The trusted host must verify the
-- actual workload and Ed25519 signature on actual action bytes in this same
-- transaction before calling nonce consumption.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regclass('public.crm_secretariat_booking_transport_nonces') is null
 then raise exception 'SECRETARIAT_EXECUTOR_TRANSPORT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_lock(p_grant uuid,p_hash text,p_principal uuid) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare key_value text; deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor'
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return null;end if;
 select delegation_public_key,expires_at into key_value,deadline from public.crm_secretariat_booking_pilot_grants
   where id=p_grant for share;
 if not found or deadline<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or deadline<=clock_timestamp() then return null;end if;
 return key_value;
end $fn$;
create function public.crm_secretariat_booking_executor_consume(p_grant uuid,p_hash text,p_request_hash text,p_nonce uuid,p_expires bigint,p_principal uuid)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare key_value text; inserted boolean; deadline timestamptz; checked_at timestamptz:=clock_timestamp();
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_nonce is null or p_request_hash is null
   or p_request_hash!~'^[a-f0-9]{64}$' or p_expires is null or p_expires<=floor(extract(epoch from checked_at))
   or p_expires>floor(extract(epoch from checked_at))+300 then return false;end if;
 key_value:=public.crm_secretariat_booking_executor_lock(p_grant,p_hash,p_principal);
 if key_value is null then return false;end if;
 select expires_at into deadline from public.crm_secretariat_booking_pilot_grants where id=p_grant;
 if deadline is null or to_timestamp(p_expires::double precision)>deadline or to_timestamp(p_expires::double precision)<=clock_timestamp() then return false;end if;
 insert into public.crm_secretariat_booking_transport_nonces(grant_id,nonce,decision_hash,request_hash,expires_at)
   values(p_grant,p_nonce,p_hash,p_request_hash,to_timestamp(p_expires::double precision)) on conflict(grant_id,nonce) do nothing returning true into inserted;
 if coalesce(inserted,false) and (to_timestamp(p_expires::double precision)<=clock_timestamp()
   or public.crm_secretariat_booking_executor_lock(p_grant,p_hash,p_principal) is distinct from key_value
   or to_timestamp(p_expires::double precision)<=clock_timestamp()) then
   raise exception 'SECRETARIAT_TRANSPORT_EXPIRED' using errcode='42501';end if;
 return coalesce(inserted,false);
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_lock(uuid,text,uuid),
 public.crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_lock(uuid,text,uuid), public.crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- Do not grant the executor role until the protected issuer, actor/context,
-- exact role ACL and no-bypass host boundaries have independent evidence.

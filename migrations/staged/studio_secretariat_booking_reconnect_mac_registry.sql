-- DRAFT ONLY. Private MAC verification material; this stage inserts no key,
-- grants no runtime EXECUTE, and does not authorize or write a Connection.
-- Key provisioning, signer isolation and a nonce/Connection writer are open.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_attestation_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.hmac(bytea,bytea,text)') is null
   or not exists(select 1 from pg_roles where rolname='crm_booking_reconnect_writer_owner'
     and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication)) then
  raise exception 'BOOKING_RECONNECT_MAC_INSTALLER_DENIED' using errcode='42501';end if;
end $guard$;
create table public.crm_booking_reconnect_attestation_keys (
 id uuid primary key,workspace_id uuid not null,actor_user_id uuid not null,
 purpose text not null check(purpose='booking-microsoft-reconnect-attestation-v1'),
 secret bytea not null check(octet_length(secret) between 32 and 64),
 not_before timestamptz not null check(isfinite(not_before)),expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
 revoked_at timestamptz
);
alter table public.crm_booking_reconnect_attestation_keys enable row level security;
alter table public.crm_booking_reconnect_attestation_keys force row level security;
create policy booking_reconnect_mac_owner on public.crm_booking_reconnect_attestation_keys to current_user using(true) with check(true);
revoke all on public.crm_booking_reconnect_attestation_keys from public,novalure_app,novalure_tenant_app,crm_website_sales_service_identity_owner,crm_booking_reconnect_writer_owner;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on public.crm_booking_reconnect_attestation_keys from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or (r.rolname not in('pg_read_all_data','pg_write_all_data')
    and (pg_has_role(r.oid,'pg_read_all_data','MEMBER') or pg_has_role(r.oid,'pg_write_all_data','MEMBER')
      or has_table_privilege(r.oid,'public.crm_booking_reconnect_attestation_keys','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r.oid,'public.crm_booking_reconnect_attestation_keys','SELECT,INSERT,UPDATE,REFERENCES')))))
  or exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   where c.oid='public.crm_booking_reconnect_attestation_keys'::regclass and a.grantee<>c.relowner) then
  raise exception 'BOOKING_RECONNECT_MAC_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create function public.crm_booking_reconnect_key_revoke_only() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
   or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at') then
  raise exception 'BOOKING_RECONNECT_MAC_KEY_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
create function public.crm_booking_reconnect_key_no_truncate() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'BOOKING_RECONNECT_MAC_KEY_IMMUTABLE' using errcode='42501';end $fn$;
revoke all on function public.crm_booking_reconnect_key_revoke_only(),public.crm_booking_reconnect_key_no_truncate() from public,novalure_app,novalure_tenant_app,crm_website_sales_service_identity_owner,crm_booking_reconnect_writer_owner;
create trigger booking_reconnect_key_revoke_only before update or delete on public.crm_booking_reconnect_attestation_keys
 for each row execute function public.crm_booking_reconnect_key_revoke_only();
create trigger booking_reconnect_key_no_truncate before truncate on public.crm_booking_reconnect_attestation_keys
 for each statement execute function public.crm_booking_reconnect_key_no_truncate();
create function public.crm_booking_reconnect_verify_mac(p_key uuid,p_workspace uuid,p_actor uuid,p_payload bytea,p_mac bytea)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare secret_key bytea; deadline timestamptz; expected bytea; diff integer:=0; i integer;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_key is null or p_workspace is null or p_actor is null or p_payload is null or p_mac is null
   or octet_length(p_payload)>8192 or octet_length(p_mac)<>32
   or p_workspace::text is distinct from current_setting('app.tenant_id',true)
   or p_actor::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 select secret,expires_at into secret_key,deadline from public.crm_booking_reconnect_attestation_keys
  where id=p_key and workspace_id=p_workspace and actor_user_id=p_actor and purpose='booking-microsoft-reconnect-attestation-v1'
    and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found then return false;end if;
 expected:=public.hmac(convert_to('booking-microsoft-reconnect-attestation-v1.','UTF8')||p_payload,secret_key,'sha256');
 -- Fixed-length full-byte comparison avoids an intentional early return on a
 -- mismatching byte; no claim of formally constant runtime is made here.
 for i in 0..31 loop diff:=diff | (get_byte(expected,i) # get_byte(p_mac,i));end loop;
 return diff=0 and deadline>clock_timestamp();
end $fn$;
revoke all on function public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea) from public,novalure_app,novalure_tenant_app;
do $acl$
declare writer_owner oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea),public.crm_booking_reconnect_key_revoke_only(),public.crm_booking_reconnect_key_no_truncate() from novalure_secretariat_booking_executor';
 end if;
 if writer_owner is null or exists(select 1 from pg_auth_members where member=writer_owner)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,writer_owner)
     and not r.rolsuper and pg_has_role(r.oid,writer_owner,'MEMBER')) then
  raise exception 'BOOKING_RECONNECT_MAC_ACL_DENIED' using errcode='42501';end if;
 grant execute on function public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea) to crm_booking_reconnect_writer_owner;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)'::regprocedure and a.grantee not in(f.proowner,writer_owner))
   or exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
    where f.oid in('public.crm_booking_reconnect_key_revoke_only()'::regprocedure,'public.crm_booking_reconnect_key_no_truncate()'::regprocedure) and a.grantee<>f.proowner)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,writer_owner)
    and not r.rolsuper and has_function_privilege(r.oid,'public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE')) then
  raise exception 'BOOKING_RECONNECT_MAC_ACL_DENIED' using errcode='42501';end if;
end $acl$;

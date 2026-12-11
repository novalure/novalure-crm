-- DRAFT ONLY. Same operator transaction as prepare/registry. Restore only the
-- CREATE lease proven absent before the staged installation.
do $guard$
declare role_id oid:=to_regrole('crm_booking_reconnect_attestation_owner');
begin
 if current_user<>session_user or role_id is null or not has_schema_privilege(role_id,'public','CREATE')
   or exists(select 1 from pg_auth_members where member=role_id)
   or not exists(select 1 from pg_class where oid='public.crm_booking_reconnect_attestation_keys'::regclass
     and relowner=role_id and relrowsecurity and relforcerowsecurity)
   or not exists(select 1 from pg_proc where oid='public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)'::regprocedure
     and proowner=role_id and prosecdef) then
  raise exception 'BOOKING_RECONNECT_MAC_FINALIZE_DENIED' using errcode='42501';end if;
end $guard$;
revoke create on schema public from crm_booking_reconnect_attestation_owner;
do $verify$ begin
 if has_schema_privilege(to_regrole('crm_booking_reconnect_attestation_owner'),'public','CREATE') then
  raise exception 'BOOKING_RECONNECT_MAC_LEASE_REMAINS' using errcode='42501';end if;
end $verify$;

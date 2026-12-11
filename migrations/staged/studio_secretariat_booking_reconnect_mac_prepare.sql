-- DRAFT ONLY. The dedicated role must be provisioned separately as NOLOGIN,
-- NOINHERIT, NOSUPERUSER, NOBYPASSRLS, without memberships. This stage does
-- not create a role, key, runtime credential or live permission.
do $guard$
declare role_id oid:=to_regrole('crm_booking_reconnect_attestation_owner'); writer_owner oid:=to_regrole('crm_booking_reconnect_writer_owner');
begin
 if current_user<>session_user or role_id is null or writer_owner is null or writer_owner=role_id or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_roles where oid=role_id and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or has_schema_privilege(role_id,'public','CREATE') or exists(select 1 from pg_auth_members where member=role_id)
   or exists(select 1 from pg_roles r where r.oid not in(role_id,current_user::regrole) and not r.rolsuper and pg_has_role(r.oid,role_id,'MEMBER'))
   or not exists(select 1 from pg_roles where oid=writer_owner and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=writer_owner)
   or exists(select 1 from pg_roles r where r.oid not in(writer_owner,current_user::regrole) and not r.rolsuper and pg_has_role(r.oid,writer_owner,'MEMBER'))
   or to_regclass('public.crm_booking_reconnect_attestation_keys') is not null then
  raise exception 'BOOKING_RECONNECT_MAC_PREPARE_DENIED' using errcode='42501';end if;
end $guard$;
grant create on schema public to crm_booking_reconnect_attestation_owner;

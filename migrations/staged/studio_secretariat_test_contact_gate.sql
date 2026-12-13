-- STAGED, UNAPPLIED. No role, EXECUTE grant, policy or production privilege
-- is created by this file. TRUE would be only a locked contact consistency
-- check; no target provenance, availability, selection or booking authority.
do $guard$ begin
 if current_user<>'crm_secretariat_test_target_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or not has_column_privilege(current_user,'public.contacts','id','SELECT')
   or not has_column_privilege(current_user,'public.contacts','workspace_id','SELECT')
   or not has_column_privilege(current_user,'public.contacts','email','SELECT')
   or not has_column_privilege(current_user,'public.contacts','id','UPDATE')
   or to_regprocedure('public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)') is null
   or not has_function_privilege(current_user,'public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)','EXECUTE')
 then raise exception 'SECRETARIAT_TEST_CONTACT_INSTALLER_REQUIRED' using errcode='42501';end if;
 -- ACL, FORCE-RLS, policies and helper identity/body are not yet qualified.
 raise exception 'SECRETARIAT_TEST_CONTACT_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_secretariat_test_contact_matches(p_grant uuid,p_owner uuid,p_identity uuid,p_session uuid,
 p_contact uuid,p_digest text,p_start timestamptz,p_end timestamptz) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare address text;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_grant is null or p_owner is null
   or p_identity is null or p_session is null or p_contact is null or p_digest is null
   or p_digest!~'^[a-f0-9]{64}$' or p_start is null or p_end is null
   or not isfinite(p_start) or not isfinite(p_end) or p_start>=p_end
   or p_owner::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 -- Context is only an RLS selector. The scope function revalidates the real
 -- Owner, grant, source, target and Organizer; it does not trust these GUCs.
 if nullif(current_setting('app.secretariat_test_contact_grant',true),'') is not null then return false;end if;
 perform set_config('app.secretariat_test_contact_grant',p_grant::text,true);
 perform set_config('app.secretariat_test_contact_owner',p_owner::text,true);
 perform set_config('app.secretariat_test_contact_identity',p_identity::text,true);
 perform set_config('app.secretariat_test_contact_session',p_session::text,true);
 perform set_config('app.secretariat_test_contact_id',p_contact::text,true);
 perform set_config('app.secretariat_test_contact_digest',p_digest,true);
 perform set_config('app.secretariat_test_contact_start',p_start::text,true);
 perform set_config('app.secretariat_test_contact_end',p_end::text,true);
 if public.crm_secretariat_test_target_scope(p_grant,p_owner,p_identity,p_session,p_contact,p_digest,p_start,p_end) is not true then return false;end if;
 select lower(c.email collate "C") into address from public.contacts c
   where c.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and c.id=p_contact
     and c.email is not null and length(c.email) between 1 and 254 and c.email~'^[!-~]+$'
     and c.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$' for share;
 if not found or encode(public.digest(convert_to(address,'UTF8'),'sha256'),'hex') is distinct from p_digest then return false;end if;
 if public.crm_secretariat_test_target_scope(p_grant,p_owner,p_identity,p_session,p_contact,p_digest,p_start,p_end) is not true then return false;end if;
 return true;
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_test_contact_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_test_contact_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_test_contact_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'SECRETARIAT_TEST_CONTACT_ACL_DENIED' using errcode='42501';end if;
end $acl$;

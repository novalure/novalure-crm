-- STAGED, UNAPPLIED. Scope only: test-target registry provenance and a
-- personal selection issuer remain separate prerequisites. No address is
-- returned, no role/ACL/production data is changed.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regprocedure('public.crm_secretariat_progress_source_scope(uuid)') is null
   or to_regprocedure('public.crm_secretariat_booking_owner_organizer_gate(uuid,uuid,uuid,uuid,uuid,text)') is null
 then raise exception 'SECRETARIAT_TEST_TARGET_SCOPE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_test_target_scope(p_grant uuid,p_owner uuid,p_identity uuid,p_session uuid,
 p_contact uuid,p_digest text,p_start timestamptz,p_end timestamptz) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; target_deadline timestamptz;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_grant is null or p_owner is null
   or p_identity is null or p_session is null or p_contact is null or p_digest is null
   or p_digest!~'^[a-f0-9]{64}$' or p_start is null or p_end is null or not isfinite(p_start)
   or not isfinite(p_end) or p_start>=p_end or p_owner::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
   and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   and workspace_id::text=current_setting('app.tenant_id',true) and target_contact_id=p_contact
   and test_recipient_digest=p_digest and selected_start=p_start and selected_end=p_end
   and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found then return false;end if;
 select expires_at into target_deadline from public.crm_secretariat_booking_test_targets where grant_id=g.id
   and target_contact_id=g.target_contact_id and recipient_digest=g.test_recipient_digest
   and purpose='SYNTHETIC_INTERNAL_TEST' and revoked_at is null
   and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_progress_source_scope(g.id) is not true
   or public.crm_secretariat_booking_owner_organizer_gate(g.id,p_owner,p_identity,p_session,g.organizer_id,g.organizer_name) is not true
 then return false;end if;
 if public.crm_secretariat_progress_source_scope(g.id) is not true
   or public.crm_secretariat_booking_owner_organizer_gate(g.id,p_owner,p_identity,p_session,g.organizer_id,g.organizer_name) is not true
 then return false;end if;
 return target_deadline>clock_timestamp() and g.expires_at>clock_timestamp();
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('crm_secretariat_test_target_owner') is not null then
   execute 'revoke all on function public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz) from crm_secretariat_test_target_owner';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_test_target_scope(uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'SECRETARIAT_TEST_TARGET_SCOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

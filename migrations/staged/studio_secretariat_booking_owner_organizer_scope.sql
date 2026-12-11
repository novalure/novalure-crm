-- DRAFT ONLY. Boolean scope for the original-owner Organizer display gate.
-- Does not reveal a name or authorize a booking; no runtime EXECUTE.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_class where oid='public.workspace_users'::regclass and relowner=session_user::regrole and not relrowsecurity and not relforcerowsecurity)
   or to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)') is null
   or exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
     and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or pg_has_role(r.oid,session_user::regrole,'MEMBER'))) then
  raise exception 'SECRETARIAT_OWNER_ORGANIZER_SCOPE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_owner_organizer_scope(p_grant uuid,p_owner uuid,p_identity uuid,p_session uuid,p_organizer uuid,p_name text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants;
begin
 if session_user<>'novalure_app' or p_grant is null or p_owner is null or p_identity is null or p_session is null or p_organizer is null or p_name is null then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
  and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
  and workspace_id::text=current_setting('app.tenant_id',true) and p_owner::text=current_setting('app.actor_id',true)
  and organizer_id=p_organizer and organizer_name=p_name and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true
   or public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.original_operation_id,
     g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true
   or g.expires_at<=clock_timestamp()
   or public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,p_owner,p_identity,p_session) is not true
   or g.expires_at<=clock_timestamp()
   or not exists(select 1 from public.crm_studio_source_grants s
     join public.crm_studio_service_delegations sd on sd.id=s.studio_delegation_id and sd.workload_id=s.workload_id
     join public.crm_studio_service_principals sp on sp.id=sd.workload_id
     where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.principal_kind='STUDIO_SERVICE'
       and s.revoked_at is null and s.expires_at>clock_timestamp() and s.owner_test_expires_at>clock_timestamp()
       and sd.revoked_at is null and not sd.disabled and sd.not_before<=clock_timestamp() and sd.expires_at>clock_timestamp()
       and sp.revoked_at is null and not sp.disabled and not sp.kill_switch_active
       and sp.not_before<=clock_timestamp() and sp.expires_at>clock_timestamp()) then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
 execute format('grant execute on function public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text) to %I',session_user);
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure and a.grantee not in(f.proowner,session_user::regrole))
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
    and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_organizer_scope(uuid,uuid,uuid,uuid,uuid,text)','EXECUTE')) then
  raise exception 'SECRETARIAT_OWNER_ORGANIZER_SCOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

-- STAGED, UNAPPLIED: target-independent locked grant facts only. No target is
-- issued and a caller-provided digest is not trusted policy.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_progress_source_scope(uuid)') is null then
  raise exception 'SECRETARIAT_BOOTSTRAP_GRANT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_bootstrap_grant_matches(p_grant uuid,p_workspace uuid,p_project uuid,p_operation uuid,
 p_lead uuid,p_organizer uuid,p_contact uuid,p_digest text,p_start timestamptz,p_end timestamptz) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_grant is null or p_workspace is null or p_project is null
   or p_operation is null or p_lead is null or p_organizer is null or p_contact is null or p_digest is null
   or p_digest!~'^[a-f0-9]{64}$' or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start>=p_end
 then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
   and workspace_id=p_workspace and project_id=p_project and workspace_id::text=current_setting('app.tenant_id',true)
   and original_operation_id=p_operation and original_lead_id=p_lead and organizer_id=p_organizer
   and target_contact_id=p_contact and test_recipient_digest=p_digest and selected_start=p_start and selected_end=p_end
   and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_progress_source_scope(g.id) is not true then return false;end if;
 return g.expires_at>clock_timestamp();
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('crm_secretariat_progress_owner') is not null then
  execute 'revoke all on function public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz) from crm_secretariat_progress_owner';end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  where p.oid='public.crm_secretariat_bootstrap_grant_matches(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz)'::regprocedure
    and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
  or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'SECRETARIAT_BOOTSTRAP_GRANT_ACL_DENIED' using errcode='42501';end if;
end $acl$;

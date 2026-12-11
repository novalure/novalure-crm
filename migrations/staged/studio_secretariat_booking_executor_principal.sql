-- DRAFT ONLY. The dedicated host must verify the OIDC token itself before
-- passing claims to this registry lookup. Values supplied by an untrusted
-- caller are not authentication. No runtime EXECUTE or role creation here.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_studio_service_principals') is null
 then raise exception 'SECRETARIAT_PRINCIPAL_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_principal(p_issuer text,p_audience text,p_project text,p_owner text,
 p_subject text,p_workspace uuid,p_environment text)
returns table(principal_id uuid,workspace_id uuid,actor_user_id uuid)
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare p public.crm_studio_service_principals;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_issuer is null or p_audience is null or p_project is null
   or p_owner is null or p_subject is null or p_workspace is null or p_environment is null then return;end if;
 select * into p from public.crm_studio_service_principals s
   where s.issuer=p_issuer and s.audience=p_audience and s.project_id=p_project and s.owner_id=p_owner
     and s.subject=p_subject and s.workspace_id=p_workspace and s.environment=p_environment
     and s.identity_id='EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY' and s.revoked_at is null and not s.disabled
     and not s.kill_switch_active and s.not_before<=clock_timestamp() and s.expires_at>clock_timestamp() for share;
 if not found or p.revoked_at is not null or p.disabled or p.kill_switch_active
   or p.not_before>clock_timestamp() or p.expires_at<=clock_timestamp() then return;end if;
 return query select p.id,p.workspace_id,p.actor_user_id;
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- No grant to the executor until the token-verifying host and exact role/ACL
-- profile are reviewed and verified together. A resolved row is not a grant.

-- DRAFT ONLY. Scope predicate for a possible future row-limited Organizer
-- view. It creates no view, grants no access and never changes the DB actor.
-- The protected host must authenticate OIDC and sign the chosen grant before
-- setting these transaction-local references. This predicate rechecks actual
-- source/decision/actor rows; the settings themselves are not authority.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
 then raise exception 'SECRETARIAT_ORGANIZER_VIEW_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_organizer_view_scope(p_workspace uuid,p_organizer uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare v_grant uuid; v_principal uuid; v_hash text; g public.crm_secretariat_booking_pilot_grants;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_workspace is null then return false;end if;
 v_grant:=nullif(current_setting('app.secretariat_grant_id',true),'')::uuid;
 v_principal:=nullif(current_setting('app.secretariat_principal_id',true),'')::uuid;
 v_hash:=nullif(current_setting('app.secretariat_decision_hash',true),'');
 if v_grant is null or v_principal is null or v_hash is null or v_hash!~'^[a-f0-9]{64}$'
   or public.crm_secretariat_booking_executor_source(v_grant,v_hash,v_principal) is not true then return false;end if;
 select a.* into g from public.crm_secretariat_booking_pilot_grants a where a.id=v_grant and a.principal_id=v_principal for share;
 if not found or p_workspace is distinct from g.workspace_id
   or (p_organizer is not null and p_organizer is distinct from g.organizer_id)
   or g.expires_at<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(v_grant,v_hash,v_principal) is not true
   or g.expires_at<=clock_timestamp() then return false;end if;
 return true;
exception when invalid_text_representation then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_organizer_view_scope(uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_organizer_view_scope(uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- Scope settings cannot grant SELECT or UPDATE. No CREATE VIEW, view-owner
-- privileges, or runtime EXECUTE are supplied until isolated lock/ACL evidence.

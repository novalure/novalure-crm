-- Standalone, one-time column capability bootstrap. Run in the protected
-- operator's transaction as the authenticated original owner of all four tables.
-- Requires actual SQL CREATEROLE authority; table ownership/BYPASS alone is not
-- sufficient. If unavailable, HOLD for the existing legitimate role operator.
-- No existing role, table owner, RLS, runtime ACL, membership or data is changed.
-- Schema CREATE and SET leases for workspace_setup_runtime.sql remain external,
-- bounded and restored by that operator; only permanent schema USAGE is granted.
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $guard$ declare r pg_roles; cap record; begin
  select * into strict r from pg_roles where rolname = current_user;
  if current_user <> session_user or not (r.rolsuper or r.rolcreaterole)
    or to_regrole('crm_workspace_setup_owner') is not null
    or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
    or not has_schema_privilege(current_user, 'public', 'USAGE')
    or to_regprocedure('public.crm_lock_workspace_setup(uuid,uuid)') is not null
    or to_regprocedure('public.crm_update_workspace_setup(uuid,uuid,jsonb,jsonb)') is not null
  then raise exception 'WORKSPACE_SETUP_BOOTSTRAP_BOUNDARY' using errcode = '42501'; end if;
  for cap in select * from (values
    ('workspaces', array['id','name','active_calendar_provider','customer_type','operating_model','setup_state','team_structure','updated_at']),
    ('workspace_users', array['id','workspace_id','auth_identity_id','status','role','product_role','updated_at']),
    ('auth_sessions', array['id','auth_identity_id','workspace_user_id','workspace_id','mfa_verified_at','revoked_at','expires_at','last_seen_at']),
    ('auth_identities', array['id','credential_state','disabled_at','updated_at'])
  ) a(table_name,columns) loop
    if not exists(select 1 from pg_class c where c.oid = to_regclass('public.' || cap.table_name)
      and c.relkind = 'r' and c.relowner = r.oid and not c.relrowsecurity and not c.relforcerowsecurity)
      or exists(select 1 from unnest(cap.columns) k where not exists(select 1 from pg_attribute a
        where a.attrelid = to_regclass('public.' || cap.table_name) and a.attname = k and a.attnum > 0 and not a.attisdropped))
    then raise exception 'WORKSPACE_SETUP_BOOTSTRAP_BOUNDARY' using errcode = '42501'; end if;
  end loop;
end $guard$;

create role crm_workspace_setup_owner nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
grant usage on schema public to crm_workspace_setup_owner;
grant select(id,name,active_calendar_provider,customer_type,operating_model,setup_state,team_structure),
  update(active_calendar_provider,customer_type,operating_model,setup_state,team_structure,updated_at)
  on public.workspaces to crm_workspace_setup_owner;
-- One benign UPDATE column per authentication/membership table is the required
-- PostgreSQL row-lock privilege. Function bodies never UPDATE these tables.
grant select(id,workspace_id,auth_identity_id,status,role,product_role),update(updated_at)
  on public.workspace_users to crm_workspace_setup_owner;
grant select(id,auth_identity_id,workspace_user_id,workspace_id,mfa_verified_at,revoked_at,expires_at),update(last_seen_at)
  on public.auth_sessions to crm_workspace_setup_owner;
grant select(id,credential_state,disabled_at),update(updated_at)
  on public.auth_identities to crm_workspace_setup_owner;

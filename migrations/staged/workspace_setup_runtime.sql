-- Standalone workspace setup capability; no autonomous/Studio stage dependency.
-- First apply workspace_setup_owner.sql as the protected original table owner.
-- Then run this file transactionally as crm_workspace_setup_owner through the
-- operator's bounded schema-CREATE/SET lease and restore that lease afterwards.
-- No original table owner, RLS, runtime DML or business data is changed here.
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $guard$ declare r pg_roles; cap record; col record; relation oid; begin
  select * into strict r from pg_roles where rolname = current_user;
  if r.rolname <> 'crm_workspace_setup_owner' or r.rolcanlogin or r.rolinherit or r.rolsuper
    or r.rolbypassrls or r.rolcreatedb or r.rolcreaterole or r.rolreplication
    or current_user = session_user
    or pg_has_role('novalure_app', r.oid, 'MEMBER')
    or pg_has_role('novalure_tenant_app', r.oid, 'MEMBER')
    or exists(select 1 from pg_auth_members m where m.member = r.oid)
    or exists(select 1 from pg_class c where c.relowner = r.oid)
    or exists(select 1 from pg_namespace n where n.nspowner = r.oid)
    or exists(select 1 from pg_database d where d.datdba = r.oid)
    or not has_schema_privilege(current_user, 'public', 'USAGE')
    or not has_schema_privilege(current_user, 'public', 'CREATE')
  then raise exception 'WORKSPACE_SETUP_INSTALLER_BOUNDARY' using errcode = '42501'; end if;
  for cap in select * from (values
    ('workspaces', array['id','name','active_calendar_provider','customer_type','operating_model','setup_state','team_structure'],
      array['active_calendar_provider','customer_type','operating_model','setup_state','team_structure','updated_at']),
    ('workspace_users', array['id','workspace_id','auth_identity_id','status','role','product_role'], array['updated_at']),
    ('auth_sessions', array['id','auth_identity_id','workspace_user_id','workspace_id','mfa_verified_at','revoked_at','expires_at'], array['last_seen_at']),
    ('auth_identities', array['id','credential_state','disabled_at'], array['updated_at'])
  ) a(table_name,read_columns,write_columns) loop
    relation := to_regclass('public.' || cap.table_name);
    if relation is null or not exists(select 1 from pg_class c
      where c.oid = relation and c.relkind = 'r' and not c.relrowsecurity and not c.relforcerowsecurity
        and c.relowner = (select oid from pg_roles where rolname = session_user))
      or exists(select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
        where has_table_privilege(current_user, relation, p))
      or exists(select 1 from unnest(cap.read_columns || cap.write_columns) k
        where not exists(select 1 from pg_attribute a where a.attrelid = relation and a.attname = k and a.attnum > 0 and not a.attisdropped))
    then raise exception 'WORKSPACE_SETUP_INSTALLER_BOUNDARY' using errcode = '42501'; end if;
    for col in select a.attname from pg_attribute a where a.attrelid = relation and a.attnum > 0 and not a.attisdropped loop
      if has_column_privilege(current_user, relation, col.attname, 'SELECT') is distinct from (col.attname = any(cap.read_columns))
        or has_column_privilege(current_user, relation, col.attname, 'UPDATE') is distinct from (col.attname = any(cap.write_columns))
        or has_column_privilege(current_user, relation, col.attname, 'SELECT WITH GRANT OPTION')
        or has_column_privilege(current_user, relation, col.attname, 'UPDATE WITH GRANT OPTION')
        or has_column_privilege(current_user, relation, col.attname, 'REFERENCES')
      then raise exception 'WORKSPACE_SETUP_INSTALLER_BOUNDARY' using errcode = '42501'; end if;
    end loop;
  end loop;
end $guard$;

-- Acquire the workspace write lock BEFORE the existing member kernel takes its
-- SHARE lock. Session IDs come from the authenticated server session, never JSON.
create function public.crm_lock_workspace_setup(p_session uuid, p_identity uuid)
returns table(active_calendar_provider text, customer_type text, operating_model text,
  setup_state jsonb, team_structure text)
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  actor uuid := nullif(current_setting('app.actor_id', true), '')::uuid;
  w record;
  member record;
  origin_member record;
  active_session record;
begin
  if tenant is null or actor is null or p_session is null or p_identity is null then
    raise exception 'WORKSPACE_SETUP_CONTEXT_REQUIRED' using errcode = '42501';
  end if;
  select ws.active_calendar_provider, ws.customer_type, ws.operating_model, ws.setup_state, ws.team_structure
    into w from public.workspaces ws where ws.id = tenant for no key update;
  if not found then raise exception 'WORKSPACE_SETUP_CONTEXT_REQUIRED' using errcode = '42501'; end if;
  select u.role, u.product_role into member from public.workspace_users u
    where u.id = actor and u.workspace_id = tenant and u.auth_identity_id = p_identity and u.status = 'active'
    for share of u;
  if not found or member.role not in ('owner','admin','agent')
    or member.product_role is null or member.product_role not in
      ('platform_admin','novalureAdmin','novalure_onboarding','novalure_customer_success','customer_owner','workspace_admin')
    or (w.operating_model = 'novalure_internal' and member.product_role not in
      ('platform_admin','novalureAdmin','novalure_onboarding','novalure_customer_success'))
  then raise exception 'WORKSPACE_SETUP_MEMBERSHIP_REQUIRED' using errcode = '42501'; end if;
  perform i.id from public.auth_identities i where i.id = p_identity
    and i.credential_state = 'active' and i.disabled_at is null for share of i;
  if not found then raise exception 'WORKSPACE_SETUP_SESSION_REQUIRED' using errcode = '42501'; end if;
  select s.workspace_user_id, s.workspace_id into active_session from public.auth_sessions s
    where s.id = p_session and s.auth_identity_id = p_identity and s.revoked_at is null
      and s.expires_at > clock_timestamp() and s.mfa_verified_at is not null for share of s;
  if not found then raise exception 'WORKSPACE_SETUP_SESSION_REQUIRED' using errcode = '42501'; end if;
  -- A scoped workspace session retains its genuine origin session. Recheck the
  -- original active membership and the same managed-service/internal capability.
  select u.id, u.workspace_id, u.product_role into origin_member from public.workspace_users u
    where u.id = active_session.workspace_user_id and u.workspace_id = active_session.workspace_id
      and u.auth_identity_id = p_identity and u.status = 'active' for share of u;
  if not found or ((origin_member.id <> actor or origin_member.workspace_id <> tenant)
    and (origin_member.product_role is null or origin_member.product_role not in
      ('platform_admin','novalureServiceOps','novalureAdmin','novalure_sales','novalure_onboarding','novalure_customer_success','novalure_operator')))
  then raise exception 'WORKSPACE_SETUP_SESSION_REQUIRED' using errcode = '42501'; end if;
  return query select w.active_calendar_provider::text, w.customer_type::text,
    w.operating_model::text, w.setup_state, w.team_structure::text;
end $$;

create function public.crm_update_workspace_setup(p_session uuid, p_identity uuid, p_expected jsonb, p_next jsonb)
returns table(id uuid, name text, active_calendar_provider text, customer_type text,
  operating_model text, setup_state jsonb, team_structure text)
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  actor uuid := nullif(current_setting('app.actor_id', true), '')::uuid;
  before_setup record;
  member_product_role text;
begin
  select * into strict before_setup from public.crm_lock_workspace_setup(p_session, p_identity);
  if p_expected is distinct from jsonb_build_object(
    'activeCalendarProvider', before_setup.active_calendar_provider, 'customerType', before_setup.customer_type,
    'operatingModel', before_setup.operating_model, 'setupState', before_setup.setup_state, 'teamStructure', before_setup.team_structure)
  then raise exception 'WORKSPACE_SETUP_CONFLICT' using errcode = '40001'; end if;
  if p_next is null or jsonb_typeof(p_next) <> 'object'
    or not (p_next ?& array['activeCalendarProvider','customerType','operatingModel','setupState','teamStructure'])
    or (p_next - array['activeCalendarProvider','customerType','operatingModel','setupState','teamStructure']) <> '{}'::jsonb
    or jsonb_typeof(p_next->'setupState') is distinct from 'object'
    or not (p_next->>'operatingModel' = any(array['self_service_customer','managed_by_novalure','hybrid','novalure_internal']))
    or not (p_next->>'customerType' = any(array['general_company','real_estate_broker','property_developer','hybrid_real_estate','novalure_internal']))
    or not (p_next->>'teamStructure' = any(array['no_sales_team','small_team','project_sales_available','backoffice_available']))
    or not (p_next->>'activeCalendarProvider' = any(array['microsoft','google','none']))
    or exists(select 1 from unnest(array['activeCalendarProvider','customerType','operatingModel','teamStructure']) k
      where jsonb_typeof(p_next->k) is distinct from 'string')
  then raise exception 'WORKSPACE_SETUP_VALUE_REQUIRED' using errcode = '22023'; end if;
  select u.product_role into strict member_product_role from public.workspace_users u where u.id = actor and u.workspace_id = tenant;
  if (p_next->>'operatingModel' = 'novalure_internal' or p_next->>'customerType' = 'novalure_internal')
    and member_product_role not in ('platform_admin','novalureAdmin','novalure_onboarding','novalure_customer_success')
  then raise exception 'WORKSPACE_SETUP_INTERNAL_ROLE_REQUIRED' using errcode = '42501'; end if;
  return query update public.workspaces ws set
    operating_model = p_next->>'operatingModel', customer_type = p_next->>'customerType',
    team_structure = p_next->>'teamStructure', active_calendar_provider = p_next->>'activeCalendarProvider',
    setup_state = coalesce(ws.setup_state, '{}'::jsonb) || (p_next->'setupState') || jsonb_build_object(
      'updatedByUserId', actor, 'lastConfiguredAt', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    updated_at = now()
    where ws.id = tenant
    returning ws.id, ws.name::text, ws.active_calendar_provider::text, ws.customer_type::text,
      ws.operating_model::text, ws.setup_state, ws.team_structure::text;
end $$;

revoke all on function public.crm_lock_workspace_setup(uuid,uuid),
  public.crm_update_workspace_setup(uuid,uuid,jsonb,jsonb) from public, novalure_app;
grant execute on function public.crm_lock_workspace_setup(uuid,uuid),
  public.crm_update_workspace_setup(uuid,uuid,jsonb,jsonb) to novalure_tenant_app;

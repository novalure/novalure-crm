-- Pair provisioning reserves only the SALES namespace. The shared workload CHECK,
-- UNIQUE and existing OIDC lookup remain intact. No registration is authorized.
-- INACTIVE. Reviewed owner transaction only, after bd_sales_registrar.sql.
-- Requires independent, complete DBA visibility and prequalified RLS/ACLs.
-- No roles, grants, sessions, invitations, workload or Task are installed here.
-- Only the independent registrar may insert the verified, immutable original
-- into actor_mandate. Never populate it from a request, ID lookup or begin_read.
-- manage_pair requires a separate existing restricted NOLOGIN function owner.
-- DBA installs each section under the indicated owner in one transaction.
-- No default EXECUTE, role membership, SET path or direct table access for callers.
-- Missing visibility of the unique production workload is a deployment blocker.
set local lock_timeout='5s';
set local search_path=pg_catalog,pg_temp;

-- Preserve the existing human and Website Sales predicate verbatim. Keep
-- service_project_id exclusive to Studio, bind our project in actor_mandate.
-- Install as the attested identity table administrator. The protected host
-- retains the resulting digest separately before committing any change.
lock table public.auth_identities in access exclusive mode;
create table bd_sales_private.identity_restore (
  singleton boolean primary key default true check(singleton),
  original_definition text not null, original_comment text,
  installed_oid oid not null, installed_definition text not null
);
revoke all on bd_sales_private.identity_restore from public;
do $schema$
declare old_check text; old_definition text; old_comment text;
begin
  select pg_get_expr(conbin,conrelid),pg_get_constraintdef(oid,false),obj_description(oid,'pg_constraint')
    into strict old_check,old_definition,old_comment from pg_catalog.pg_constraint
    where conrelid='public.auth_identities'::regclass
      and conname='auth_identity_service_purpose_check' and contype='c' and convalidated and conislocal and coninhcount=0 and not connoinherit;
  execute format($check$
    alter table public.auth_identities add constraint bd_sales_identity_purpose_check check (
      case when identity_purpose in ('bd_sales_workload','bd_sales_recipient') then
        service_actor_user_id is not null and service_workspace_id is not null
        and service_workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
        and service_project_id is null and service_authority_reference is not null
        and length(btrim(service_authority_reference)) between 1 and 200
        and credential_state is not distinct from 'disabled' and disabled_at is not null
        and password_hash is null and password_changed_at is null
        and mfa_secret_ciphertext is null and mfa_enabled_at is null
      else (%s) end)
  $check$,old_check);
  alter table public.auth_identities drop constraint auth_identity_service_purpose_check;
  alter table public.auth_identities rename constraint bd_sales_identity_purpose_check to auth_identity_service_purpose_check;
  insert into bd_sales_private.identity_restore(original_definition,original_comment,installed_oid,installed_definition)
    select old_definition,old_comment,oid,pg_get_constraintdef(oid,false)
    from pg_constraint where conrelid='public.auth_identities'::regclass
      and conname='auth_identity_service_purpose_check' and convalidated;
  if not found then raise exception 'BD_SALES_NO_INVERSE'; end if;
end $schema$;

-- Private metadata owner section. Do not execute as the auth table owner.
do $owner$
begin
  if not exists(select 1 from pg_roles where rolname=current_user
    and oid=(select nspowner from pg_namespace where nspname='bd_sales_private')
    and not (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
    then raise exception 'BD_SALES_PRIVATE_OWNER';end if;
end $owner$;
create table bd_sales_private.actor_mandate (
  singleton boolean primary key default true check(singleton),
  authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200
    and authority_reference=btrim(authority_reference)),
  original_digest text not null check(original_digest ~ '^[0-9a-f]{64}$' and original_digest<>repeat('0',64)),
  workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'),
  project_id uuid not null check(project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'),
  owner_actor uuid not null,
  valid_until timestamptz not null check(isfinite(valid_until)),
  guard_xid xid8 not null unique,
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id)
);
-- A committed registrar INSERT alone is inert. Only the original guard
-- transaction may seal it after the dedicated observer has acknowledged.
-- Registrar: INSERT(singleton) only here. Provisioner: SELECT only.
create table bd_sales_private.mandate_readback (
  singleton boolean primary key default true references bd_sales_private.actor_mandate(singleton),
  guard_xid xid8 not null default pg_current_xact_id()
    references bd_sales_private.actor_mandate(guard_xid)
);
revoke all on bd_sales_private.mandate_readback from public;
-- Use insert-time checks, not volatile CHECK constraints on archived rows.
create function bd_sales_private.check_guard_xid() returns trigger
language plpgsql set search_path=pg_catalog,pg_temp as $guard_xid$
begin
  if (new.guard_xid=pg_current_xact_id()) is distinct from (tg_table_name='mandate_readback')
  then raise exception 'BD_SALES_GUARD_XID'; end if;
  return new;
end $guard_xid$;
revoke all on function bd_sales_private.check_guard_xid() from public;
create trigger mandate_writer before insert on bd_sales_private.actor_mandate
  for each row execute function bd_sales_private.check_guard_xid();
create trigger mandate_guard before insert on bd_sales_private.mandate_readback
  for each row execute function bd_sales_private.check_guard_xid();
create trigger preserve_readback before update or delete or truncate on bd_sales_private.mandate_readback
  for each statement execute function bd_sales_private.guard();
create table bd_sales_private.actor_pair (
  singleton boolean primary key default true references bd_sales_private.mandate_readback(singleton),
  worker uuid unique not null default gen_random_uuid(),
  recipient uuid unique not null default gen_random_uuid(),
  worker_auth uuid unique not null default gen_random_uuid(),
  recipient_auth uuid unique not null default gen_random_uuid(),
  created_in xid8 not null default pg_current_xact_id(),
  created_at timestamptz not null default clock_timestamp(),
  check(worker<>recipient and worker_auth<>recipient_auth),
  foreign key(worker) references public.workspace_users(id) deferrable initially deferred,
  foreign key(recipient) references public.workspace_users(id) deferrable initially deferred
);
create table bd_sales_private.actor_return (
  singleton boolean primary key default true references bd_sales_private.actor_pair(singleton),
  returned_in xid8 not null default pg_current_xact_id(),
  returned_at timestamptz not null default clock_timestamp()
);
revoke all on bd_sales_private.actor_mandate,bd_sales_private.actor_pair,bd_sales_private.actor_return from public;
create trigger preserve_mandate before update or delete or truncate on bd_sales_private.actor_mandate
  for each statement execute function bd_sales_private.guard();
create trigger preserve_pair before update or delete or truncate on bd_sales_private.actor_pair
  for each statement execute function bd_sales_private.guard();
create trigger preserve_return before update or delete or truncate on bd_sales_private.actor_return
  for each statement execute function bd_sales_private.guard();

-- Private metadata owner only. No privileges on the business tables are
-- needed for this trigger. Do not install under an application/login owner.
create function bd_sales_private.guard_pair() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $guard$
declare
  b record; c record; n jsonb:=to_jsonb(new); o jsonb:=to_jsonb(old);
  creating boolean; returning_pair boolean;
  registering boolean:=tg_table_name='crm_autonomous_workloads' and tg_op='INSERT'
    and n->>'identity_id'='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY';
begin
  -- Never repurpose a different principal, or let the pair escape its
  -- dedicated registration by renaming it. Disabling remains possible.
  if tg_table_name='crm_autonomous_workloads' and tg_op='UPDATE'
    and (n->>'identity_id'='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY'
      or o->>'identity_id'='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY')
    and (n->>'identity_id') is distinct from (o->>'identity_id') then
    raise exception 'BD_SALES_IDENTITY_IMMUTABLE';
  end if;
  -- The AFTER INSERT guard runs even for writers outside manage_pair.
  -- Serialize before reading the pair, including when no pair yet exists.
  if registering then
    if current_setting('transaction_isolation')<>'read committed' then
      raise exception 'BD_SALES_FRESH_SNAPSHOT_REQUIRED';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('crm:workload:EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY',0));
  end if;
  select p.*,m.workspace_id,m.project_id,m.authority_reference,m.valid_until,r.returned_in into b
    from bd_sales_private.actor_pair p join bd_sales_private.actor_mandate m using(singleton)
    left join bd_sales_private.actor_return r using(singleton);
  if tg_table_name='auth_identities' and
     (n->>'identity_purpose' in ('bd_sales_workload','bd_sales_recipient')
       or o->>'identity_purpose' in ('bd_sales_workload','bd_sales_recipient')) then
    if not found or tg_op<>'INSERT' then raise exception 'BD_SALES_AUTH_IMMUTABLE';end if;
  elsif not found and registering then raise exception 'BD_SALES_MANDATE_REQUIRED';
  elsif not found then return null;
  end if;
  -- A registration that waited for provisioning cannot take the reserved
  -- identity with a different actor and fall through the unrelated-row path.
  if registering and (b.returned_in is not null or n->>'actor_user_id' is distinct from b.worker::text) then
    raise exception 'BD_SALES_WORKLOAD_RESERVED';
  end if;
  creating:=b.created_in=pg_current_xact_id_if_assigned() and b.returned_in is null and clock_timestamp()<b.valid_until;
  returning_pair:=b.returned_in=pg_current_xact_id_if_assigned();
  if tg_table_name='auth_identities' then
    if not coalesce(n->>'id' in(b.worker_auth::text,b.recipient_auth::text)
       or n->>'identity_purpose' in('bd_sales_workload','bd_sales_recipient'),false) then return null;end if;
    if (creating and tg_op='INSERT' and new.service_authority_reference=b.authority_reference
      and ((new.id=b.worker_auth and new.service_actor_user_id=b.worker and new.identity_purpose='bd_sales_workload')
        or (new.id=b.recipient_auth and new.service_actor_user_id=b.recipient and new.identity_purpose='bd_sales_recipient')))
      is true then return null;end if;
  elsif tg_table_name='auth_sessions' then
    if not (array[n->>'auth_identity_id'] && array[b.worker_auth::text,b.recipient_auth::text]
      or array[n->>'workspace_user_id'] && array[b.worker::text,b.recipient::text]) then return null;end if;
  elsif tg_table_name='workspace_users' then
    if not (array[n->>'id',o->>'id'] && array[b.worker::text,b.recipient::text]
      or array[n->>'auth_identity_id',o->>'auth_identity_id'] && array[b.worker_auth::text,b.recipient_auth::text])
      then return null;end if;
    if (creating and tg_op='INSERT' and new.workspace_id=b.workspace_id and new.status='active'
      and new.role='agent' and new.product_role='novalure_operator' and new.password_hash is null
      and ((new.id=b.worker and new.auth_identity_id=b.worker_auth) or
           (new.id=b.recipient and new.auth_identity_id=b.recipient_auth))) is true then return null;end if;
    if (returning_pair and tg_op='UPDATE' and new.status='suspended'
      and (n-'status'-'updated_at')=(o-'status'-'updated_at')) is true then return null;end if;
  elsif tg_table_name='project_pipeline_permissions' then
    if not (array[n->>'user_id',o->>'user_id'] && array[b.worker::text,b.recipient::text]) then return null;end if;
    if (creating and tg_op='INSERT' and new.user_id=b.recipient and new.workspace_id=b.workspace_id
      and new.project_id=b.project_id and new.can_read and new.can_edit_deals
      and not new.can_move_deals and not new.can_close_deals and not new.can_reopen_deals)
      is true then return null;end if;
    if (returning_pair and tg_op='DELETE' and old.user_id=b.recipient and old.project_id=b.project_id)
      is true then return null;end if;
  else
    if not (array[n->>'actor_user_id',o->>'actor_user_id'] && array[b.worker::text,b.recipient::text])
      and not (tg_table_name='crm_autonomous_access_grants' and exists(
        select 1 from bd_sales_private.claim k where k.workload_actor_id=b.worker
        and k.workload_id::text in(n->>'workload_id',o->>'workload_id'))) then return null;end if;
    if tg_op='UPDATE' and (n-'disabled'-'revoked_at'-'kill_switch_active')=(o-'disabled'-'revoked_at'-'kill_switch_active')
       and new.disabled and new.revoked_at is not null and old.revoked_at is null then return null;end if;
    perform 1 from bd_sales_private.actor_pair where singleton for share;
    if exists(select from bd_sales_private.actor_return) or tg_op<>'INSERT' or b.returned_in is not null or clock_timestamp()>=b.valid_until then
      raise exception 'BD_SALES_ACTOR_REUSE';end if;
    select * into strict c from bd_sales_private.claim where workload_actor_id=b.worker
      and recipient_id=b.recipient and project_id=b.project_id and workspace_id=b.workspace_id
      and revoked_at is null and valid_from<=clock_timestamp() and clock_timestamp()<expires_at;
    if new.authority_reference is distinct from b.authority_reference or new.workspace_id is distinct from b.workspace_id
      then raise exception 'BD_SALES_ORIGIN';end if;
    if tg_table_name='crm_autonomous_workloads' then
      if (new.actor_user_id=b.worker and new.id=c.workload_id and new.environment='production'
        and new.identity_id='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY' and new.custom_environment_id is null
        and not new.disabled and not new.kill_switch_active and new.revoked_at is null)
        is true then return null;end if;
    elsif (new.actor_user_id=b.recipient and new.id=c.grant_id and new.workload_id=c.workload_id
      and new.agent_id=c.agent_id and new.task_id=c.delegated_task_id and new.source_id=c.source_id
      and new.delegation_public_key=c.delegation_public_key and new.project_id=c.project_id
      and new.entity='Task' and new.department_id='SALES' and new.delegation_kind='DEPARTMENT'
      and new.parent_grant_id is null and new.authority_class='REAL_INTERNAL_OPERATIONS'
      and new.contract_version='crm-autonomous-access-v2' and new.lifecycle_mode='CREATE'
      and new.related_resources='{}'::jsonb and new.read_fields=array['status'] and new.write_fields=array['title']
      and cardinality(new.scopes)=2 and new.scopes @> array['crm.tasks.read','crm.tasks.create']
      and not new.disabled and new.revoked_at is null and new.expires_at>clock_timestamp()
      and new.expires_at<=least(b.valid_until,c.expires_at)) is true then return null;end if;
  end if;
  raise exception 'BD_SALES_PAIR_SCOPE';
end $guard$;
revoke all on function bd_sales_private.guard_pair() from public;
-- Respective table owner section. Existing service guards remain in place.
create trigger bd_sales_identity_guard after insert or update or delete on public.auth_identities
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_session_guard after insert or update on public.auth_sessions
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_member_guard after insert or update or delete on public.workspace_users
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_project_guard after insert or update or delete on public.project_pipeline_permissions
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_workload_guard after insert or update or delete on public.crm_autonomous_workloads
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_grant_guard after insert or update or delete on public.crm_autonomous_access_grants
  for each row execute function bd_sales_private.guard_pair();

-- No caller-selected names, identities, access flags, workspace or project.
-- Provision before any separate grant. Return requires an authenticated
-- original owner even after expiry; an existing grant/workload must first
-- be disabled and revoked by the registry owner. Never delete the tombstone.
-- Dedicated, independently qualified NOLOGIN provisioning owner section.
create function bd_sales_private.manage_pair(p_session uuid,p_reference text,p_digest text,p_action text)
returns table(workload_actor_id uuid,recipient_id uuid)
language plpgsql security definer set search_path=pg_catalog,pg_temp as $manage$
declare
  m bd_sales_private.actor_mandate%rowtype;
  b bd_sales_private.actor_pair%rowtype;
  session_end timestamptz;
  changed integer;
begin
  if p_action is null or p_action not in ('PROVISION','RETURN') or
    current_setting('transaction_isolation')<>'read committed' or
    not exists(select 1 from pg_roles where rolname=current_user and not rolcanlogin
      and not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
    or current_user=session_user or pg_has_role(session_user,current_user,'SET') or current_user in('novalure_app','novalure_tenant_app')
    or session_user in('novalure_app','novalure_tenant_app')
    or current_user::regrole=(select relowner from pg_class where oid='bd_sales_private.actor_mandate'::regclass)
    or has_table_privilege(current_user,'bd_sales_private.actor_mandate','INSERT,UPDATE,DELETE,TRUNCATE')
    or has_any_column_privilege(current_user,'bd_sales_private.actor_mandate','INSERT,UPDATE')
    or has_table_privilege(current_user,'bd_sales_private.mandate_readback','INSERT,UPDATE,DELETE,TRUNCATE')
    or has_any_column_privilege(current_user,'bd_sales_private.mandate_readback','INSERT,UPDATE')
    then raise exception 'BD_SALES_OPERATOR';end if;
  select * into strict m from bd_sales_private.actor_mandate
    where authority_reference=p_reference and original_digest=p_digest
      and workspace_id=current_setting('app.tenant_id')::uuid and owner_actor=current_setting('app.actor_id')::uuid;
  select s.expires_at into strict session_end
    from public.auth_sessions s join public.workspace_users u on u.id=s.workspace_user_id
      and u.workspace_id=s.workspace_id and u.auth_identity_id=s.auth_identity_id
    join public.auth_identities i on i.id=u.auth_identity_id
    join public.workspaces w on w.id=u.workspace_id
    where s.id=p_session and s.workspace_id=m.workspace_id and u.id=m.owner_actor
      and u.role='owner' and u.status='active' and w.operating_model='novalure_internal'
      and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null
      and s.revoked_at is null and s.mfa_verified_at is not null and s.expires_at>clock_timestamp()
    for share of s,u,i,w;
  if p_action='PROVISION' then
    if not exists(select from bd_sales_private.mandate_readback
      where singleton and guard_xid=m.guard_xid and guard_xid<>pg_current_xact_id())
    then raise exception 'BD_SALES_READBACK_REQUIRED'; end if;
    perform 1 from public.projects where workspace_id=m.workspace_id and id=m.project_id
      and status='Aktiv' and division='REAL_ESTATE_GROWTH' and data_classification='NOVALURE_INTERNAL'
      and data_purpose='crm_sales' for share;
    if not found or clock_timestamp()>=m.valid_until then raise exception 'BD_SALES_TARGET';end if;
    -- Same transaction lock as guard_pair. Keep EXISTS a separate statement
    -- so READ COMMITTED observes a registration that committed while waiting.
    perform pg_advisory_xact_lock(hashtextextended('crm:workload:EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY',0));
    if exists(select from public.crm_autonomous_workloads
      where identity_id='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY')
      then raise exception 'BD_SALES_WORKLOAD_ALREADY_BOUND';end if;
    insert into bd_sales_private.actor_pair(singleton) values(true) returning * into strict b;
    if b.worker=m.owner_actor or b.recipient=m.owner_actor then raise exception 'BD_SALES_ACTOR_CONFLICT';end if;
    insert into public.auth_identities(id,normalized_email,display_email,credential_state,disabled_at,
      identity_purpose,service_actor_user_id,service_workspace_id,service_authority_reference)
      select k,mail,mail,'disabled',clock_timestamp(),purpose,actor,m.workspace_id,m.authority_reference
      from (values (b.worker_auth,b.worker,'bd_sales_workload'),(b.recipient_auth,b.recipient,'bd_sales_recipient'))
        as ids(k,actor,purpose)
      cross join lateral (select 'bd-sales-'||k::text||'@service.invalid' as mail) as labels;
    get diagnostics changed=row_count;
    if changed<>2 then raise exception 'BD_SALES_AUTH';end if;
    insert into public.workspace_users(id,workspace_id,auth_identity_id,name,email,status,role,product_role)
      select service_actor_user_id,m.workspace_id,id,identity_purpose,normalized_email,'active','agent','novalure_operator'
      from public.auth_identities where id in(b.worker_auth,b.recipient_auth)
        and service_authority_reference=m.authority_reference and credential_state='disabled';
    get diagnostics changed=row_count;
    if changed<>2 then raise exception 'BD_SALES_PAIR';end if;
    insert into public.project_pipeline_permissions(id,workspace_id,project_id,user_id,
      can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata)
      values(gen_random_uuid(),m.workspace_id,m.project_id,b.recipient,true,true,false,false,false,'{}'::jsonb);
    if not found or clock_timestamp()>=m.valid_until then raise exception 'BD_SALES_PERMISSION';end if;
  else
    select * into strict b from bd_sales_private.actor_pair for update;
    if exists(select from public.crm_autonomous_access_grants where actor_user_id in(b.recipient,b.worker)
       and (not disabled or revoked_at is null))
       or exists(select from public.crm_autonomous_workloads where actor_user_id in(b.recipient,b.worker)
       and (not disabled or revoked_at is null))
      then raise exception 'BD_SALES_REVOKE_FIRST';end if;
    insert into bd_sales_private.actor_return(singleton) values(true);
    delete from public.project_pipeline_permissions
      where workspace_id=m.workspace_id and project_id=m.project_id and user_id=b.recipient;
    get diagnostics changed=row_count;
    if changed<>1 then raise exception 'BD_SALES_RETURN_PERMISSION';end if;
    update public.workspace_users set status='suspended'
      where workspace_id=m.workspace_id and id in(b.worker,b.recipient) and status='active';
    get diagnostics changed=row_count;
    if changed<>2 then raise exception 'BD_SALES_RETURN_PAIR';end if;
  end if;
  if session_end<=clock_timestamp() then raise exception 'BD_SALES_OWNER_EXPIRED';end if;
  return query select b.worker,b.recipient;
end $manage$;
revoke all on function bd_sales_private.manage_pair(uuid,text,text,text) from public;

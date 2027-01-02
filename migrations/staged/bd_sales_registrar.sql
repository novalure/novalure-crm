-- Manual, inactive. In a single transaction as a dedicated non-login owner.
-- No service grants, registrations, shared-role changes or application routes.
-- Only the independent registrar enrolls a verified assignment. Retain the
-- claim and acceptance as tombstones even when the business task disappears.
create schema bd_sales_private;
revoke all on schema bd_sales_private from public;

create table bd_sales_private.claim (
  workspace_id uuid not null,
  request_id text not null check (request_id ~ '^bd:work:[a-f0-9]{64}$'),
  source_id uuid not null unique,
  grant_id uuid not null unique,
  workload_id uuid not null,
  recipient_id uuid not null,
  project_id uuid not null,
  evelyn_project_id uuid not null,
  runtime_id uuid not null,
  work_digest text not null check (work_digest ~ '^[a-f0-9]{64}$'),
  revision text not null check (revision ~ '^[a-f0-9]{40}$'),
  crm_revision text not null check (crm_revision ~ '^[a-f0-9]{40}$'),
  receipt_key_digest text not null check (receipt_key_digest ~ '^[a-f0-9]{64}$'),
  approval_digest text not null check (approval_digest ~ '^[a-f0-9]{64}$'),
  valid_from timestamptz not null,
  expires_at timestamptz not null check (isfinite(expires_at) and expires_at > valid_from),
  revoked_at timestamptz,
  workload_actor_id uuid not null check (workload_actor_id<>recipient_id),
  agent_id text not null check (length(agent_id) between 1 and 160),
  delegated_task_id uuid not null,
  delegation_public_key text not null check (delegation_public_key ~ '^[A-Za-z0-9_-]{59}$'),
  primary key (workspace_id,request_id)
);
create table bd_sales_private.audit (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references bd_sales_private.claim(source_id),
  challenge uuid not null unique,
  operation text not null check (operation in ('Ensure','Read')),
  authority_until timestamptz not null,
  claim_transaction xid8 not null default pg_current_xact_id(),
  observed_at timestamptz not null default clock_timestamp(),
  unique(source_id,id,operation)
);
create table bd_sales_private.acceptance (
  source_id uuid primary key,
  audit_id uuid not null unique,
  operation text not null default 'Ensure' check (operation='Ensure'),
  accepted_at timestamptz not null default clock_timestamp(),
  foreign key (source_id,audit_id,operation)
    references bd_sales_private.audit(source_id,id,operation)
);
revoke all on all tables in schema bd_sales_private from public;

-- Do not allow enrolment edits or recycling, including by accident on cleanup.
create function bd_sales_private.guard() returns trigger
language plpgsql set search_path=pg_catalog as $guard$
begin
  if tg_table_name='claim' and tg_op='UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null
       and (to_jsonb(old)-'revoked_at')=(to_jsonb(new)-'revoked_at') then
      return new;
    end if;
  end if;
  raise exception 'BD_SALES_IMMUTABLE';
end
$guard$;
revoke all on function bd_sales_private.guard() from public;
create trigger preserve_claim before update or delete on bd_sales_private.claim
  for each row execute function bd_sales_private.guard();
create trigger preserve_audit before update or delete on bd_sales_private.audit
  for each row execute function bd_sales_private.guard();
create trigger preserve_acceptance before update or delete on bd_sales_private.acceptance
  for each row execute function bd_sales_private.guard();

create trigger no_clear_claim before truncate on bd_sales_private.claim
  for each statement execute function bd_sales_private.guard();
create trigger no_clear_audit before truncate on bd_sales_private.audit
  for each statement execute function bd_sales_private.guard();
create trigger no_clear_acceptance before truncate on bd_sales_private.acceptance
  for each statement execute function bd_sales_private.guard();

-- Only the isolated, independently qualified metadata role may own these
-- functions. No direct registry or lock privileges for the runtime.
do $owner$
begin
  if not exists (select 1 from pg_roles where rolname=current_user and not rolcanlogin
    and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb) then
    raise exception 'BD_SALES_ISOLATED_OWNER_REQUIRED';
  end if;
end
$owner$;

create function bd_sales_private.begin_read(uuid,text,text,uuid,text,bigint) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$
declare hit record; audit uuid; accepted boolean;
begin
  if $6 is null or $6<=0 or $5 is null or $5 not in ('Ensure','Read') then return null; end if;
  select c.workload_actor_id as "workloadActorId", c.agent_id as "agentId",
 c.delegated_task_id as "delegatedTaskId", c.delegation_public_key as "delegationPublicKey",
 c.workspace_id as "workspaceId", c.request_id as "requestId",
 c.evelyn_project_id as "evelynProjectId", c.runtime_id as "runtimeId",
 c.project_id as "crmProjectId", c.grant_id as "grantId", c.workload_id as "identityId",
 c.recipient_id as "recipientId", c.source_id as "sourceId", c.work_digest as "workDigest",
 c.revision, c.crm_revision as "crmRevision", c.receipt_key_digest as "signerDigest",
 least(c.expires_at,g.expires_at,w.expires_at,to_timestamp($6/1000.0)) as authority_until,
 floor(extract(epoch from least(c.expires_at,g.expires_at,w.expires_at,to_timestamp($6/1000.0)))*1000)::text as expiry into hit
 from bd_sales_private.claim c
 join public.crm_autonomous_access_grants g on g.id=c.grant_id and g.workspace_id=c.workspace_id
  and g.project_id=c.project_id and g.source_id=c.source_id and g.actor_user_id=c.recipient_id
  and g.workload_id=c.workload_id and g.agent_id=c.agent_id
  and g.task_id=c.delegated_task_id and g.delegation_public_key=c.delegation_public_key
 join public.crm_autonomous_workloads w on w.id=g.workload_id and w.workspace_id=c.workspace_id
 join public.workspaces t on t.id=c.workspace_id
 join public.projects p on p.workspace_id=c.workspace_id and p.id=c.project_id
 join public.workspace_users u on u.workspace_id=c.workspace_id and u.id=c.recipient_id
 join public.workspace_users a on a.workspace_id=c.workspace_id and a.id=w.actor_user_id
 join public.project_pipeline_permissions r on r.workspace_id=c.workspace_id
  and r.project_id=c.project_id and r.user_id=c.recipient_id
 where c.workspace_id=$1::uuid and c.request_id=$2 and c.approval_digest=$3
  and c.workspace_id=current_setting('app.tenant_id')::uuid
  and c.recipient_id=current_setting('app.actor_id')::uuid
  and current_setting('transaction_isolation')='read committed'
  and c.revoked_at is null and c.valid_from<=clock_timestamp() and c.expires_at>clock_timestamp()
  and t.operating_model='novalure_internal' and p.data_classification='NOVALURE_INTERNAL'
  and p.status='Aktiv' and r.can_read and r.can_edit_deals
  and u.status='active' and u.role='agent' and u.product_role='novalure_operator'
  and a.id=c.workload_actor_id and a.id<>u.id and a.status='active' and a.role='agent' and a.product_role='novalure_operator'
  and w.identity_id='EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY' and w.environment='production'
  and w.custom_environment_id is null and not w.disabled and not w.kill_switch_active
  and w.revoked_at is null and w.not_before<=clock_timestamp()
  and (w.expires_at is null or w.expires_at>clock_timestamp())
  and g.authority_class='REAL_INTERNAL_OPERATIONS' and g.entity='Task' and g.department_id='SALES'
  and g.contract_version='crm-autonomous-access-v2' and g.lifecycle_mode='CREATE'
  and g.delegation_kind='DEPARTMENT' and g.parent_grant_id is null
  and g.related_resources='{}'::jsonb and g.read_fields=array['status'] and g.write_fields=array['title']
  and cardinality(g.scopes)=2 and g.scopes @> array['crm.tasks.read','crm.tasks.create']
  and not g.disabled and g.revoked_at is null and g.not_before<=clock_timestamp()
  and g.expires_at>clock_timestamp()
 for update of c for share of g,w,t,p,u,a,r;
  if not found or hit.authority_until<=clock_timestamp() then return null; end if;
  -- Fresh READ COMMITTED statement after the original claim lock.
  select exists(select 1 from bd_sales_private.acceptance x
    where x.source_id=hit."sourceId") into accepted;
  if not accepted and $5='Read' then return null; end if;
  insert into bd_sales_private.audit(source_id,challenge,operation,authority_until)
    values (hit."sourceId",$4,$5,hit.authority_until) on conflict(challenge) do nothing returning id into audit;
  if not found then return null; end if;
  return (to_jsonb(hit)-'authority_until')||jsonb_build_object('auditReference',audit,'accepted',accepted);
end
$body$;
revoke all on function bd_sales_private.begin_read(uuid,text,text,uuid,text,bigint) from public;

create function bd_sales_private.accept_once(uuid,uuid) returns uuid
language sql volatile security definer set search_path=pg_catalog,pg_temp as $body$
  insert into bd_sales_private.acceptance(source_id,audit_id)
  select c.source_id,a.id from bd_sales_private.claim c
  join bd_sales_private.audit a on a.source_id=c.source_id
  join public.tasks t on t.id=c.source_id and t.workspace_id=c.workspace_id
    and t.project_id=c.project_id and t.owner_user_id=c.recipient_id
  where c.source_id=$1 and a.id=$2 and a.operation='Ensure'
    and a.claim_transaction=pg_current_xact_id()
    and a.authority_until>clock_timestamp()
    and c.workspace_id=current_setting('app.tenant_id')::uuid
    and c.recipient_id=current_setting('app.actor_id')::uuid
    and c.revoked_at is null and c.expires_at>clock_timestamp()
    and t.contact_id is null and t.lead_id is null and t.status='open'
    and t.data_classification='NOVALURE_INTERNAL' and t.data_purpose='crm_sales'
    and t.metadata=jsonb_build_object('source','bd-sales-v1','requestId',c.request_id,
        'workDigest',c.work_digest,'syntheticTest',false,'externalEffect',false)
  on conflict(source_id) do nothing returning source_id
$body$;
revoke all on function bd_sales_private.accept_once(uuid,uuid) from public;

-- Trusted transaction host only. Keep constraints deferred until one-phase
-- COMMIT. Never expose the session, SET CONSTRAINTS or PREPARE to callers.
create function bd_sales_private.guard_commit() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $guard$
begin
  if not exists (
    select 1 from bd_sales_private.claim c
    join bd_sales_private.acceptance x on x.source_id=c.source_id
    join public.tasks t on t.id=c.source_id and t.workspace_id=c.workspace_id
      and t.project_id=c.project_id and t.owner_user_id=c.recipient_id
    where c.source_id=new.source_id and c.revoked_at is null
      and c.workspace_id=current_setting('app.tenant_id')::uuid
      and c.recipient_id=current_setting('app.actor_id')::uuid
      and t.contact_id is null and t.lead_id is null and t.status in ('open','done')
      and t.data_classification='NOVALURE_INTERNAL' and t.data_purpose='crm_sales'
      and t.metadata=jsonb_build_object('source','bd-sales-v1','requestId',c.request_id,
        'workDigest',c.work_digest,'syntheticTest',false,'externalEffect',false)
  ) then raise exception 'BD_SALES_COMMIT_BINDING'; end if;
  if new.authority_until<=clock_timestamp() then
    raise exception 'BD_SALES_COMMIT_EXPIRED';
  end if;
  return null;
end
$guard$;
revoke all on function bd_sales_private.guard_commit() from public;
create constraint trigger sales_authority_at_commit after insert on bd_sales_private.audit
  deferrable initially deferred for each row execute function bd_sales_private.guard_commit();

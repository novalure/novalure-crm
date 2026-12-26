-- Install separately after the existing Core metadata-owner stages, under
-- the operator's transaction and temporary SET/CREATE lease. Grants are
-- entered by the operator, never by the application runtime.
do $boundary$
begin
  if current_user <> 'crm_autonomous_metadata_owner'
    or pg_has_role('novalure_app', current_user, 'MEMBER')
    or pg_has_role('novalure_tenant_app', current_user, 'MEMBER')
    or not exists (
      select 1 from pg_catalog.pg_class c
      where c.oid='public.crm_autonomous_workloads'::regclass
        and c.relowner=current_user::regrole and c.relrowsecurity and c.relforcerowsecurity
    )
    or not exists (
      select 1 from pg_catalog.pg_roles r where r.rolname=current_user
        and not (r.rolcanlogin or r.rolinherit or r.rolsuper or r.rolbypassrls
          or r.rolcreatedb or r.rolcreaterole or r.rolreplication)
    )
  then
    raise exception 'MARKETING_SEO_ACCESS_INSTALLER_DENIED' using errcode='42501';
  end if;
end $boundary$;

create table public.crm_marketing_seo_access_grants (
  id uuid primary key,
  workload_id uuid not null references public.crm_autonomous_workloads(id),
  workspace_id uuid not null,
  actor_user_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200),
  delegation_public_key text not null check(delegation_public_key collate "C" ~ '^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
  created_at timestamptz not null default clock_timestamp(),
  not_before timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
  revoked_at timestamptz,
  disabled boolean not null default true,
  foreign key(workspace_id,actor_user_id) references public.workspace_users(workspace_id,id),
  unique(id,workspace_id,actor_user_id)
);

create unique index crm_marketing_seo_one_current_grant
  on public.crm_marketing_seo_access_grants(workload_id,workspace_id)
  where revoked_at is null;

alter table public.crm_marketing_seo_access_grants enable row level security;
alter table public.crm_marketing_seo_access_grants force row level security;
create policy crm_marketing_seo_owner on public.crm_marketing_seo_access_grants
  to crm_autonomous_metadata_owner using(true) with check(true);
revoke all on public.crm_marketing_seo_access_grants from public,novalure_app,novalure_tenant_app;

create function public.crm_marketing_seo_grant_immutable() returns trigger
  language plpgsql set search_path=pg_catalog,public as $immutable$
begin
  if tg_op='DELETE' then
    raise exception 'MARKETING_SEO_ACCESS_GRANT_HISTORY_REQUIRED' using errcode='42501';
  end if;
  if (to_jsonb(new)-'revoked_at'-'disabled') is distinct from
     (to_jsonb(old)-'revoked_at'-'disabled') or
     (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at) then
    raise exception 'MARKETING_SEO_ACCESS_GRANT_IMMUTABLE' using errcode='42501';
  end if;
  return new;
end $immutable$;
revoke all on function public.crm_marketing_seo_grant_immutable() from public,novalure_app,novalure_tenant_app;
create trigger crm_marketing_seo_grant_immutable before update or delete on public.crm_marketing_seo_access_grants
  for each row execute function public.crm_marketing_seo_grant_immutable();
create trigger crm_marketing_seo_grant_no_truncate before truncate on public.crm_marketing_seo_access_grants
  for each statement execute function public.crm_reject_immutable_mutation();

create table public.crm_marketing_seo_access_events (
  grant_id uuid not null,
  workspace_id uuid not null,
  actor_user_id uuid not null,
  nonce uuid not null,
  operation text not null check(operation in ('ReadSeoDay','ImportSeoDay')),
  correlation_id uuid not null,
  request_hash text not null check(request_hash ~ '^[a-f0-9]{64}$'),
  oidc_jti_hash text not null check(oidc_jti_hash ~ '^[a-f0-9]{64}$'),
  audit_reference uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(grant_id,nonce),
  foreign key(grant_id,workspace_id,actor_user_id)
    references public.crm_marketing_seo_access_grants(id,workspace_id,actor_user_id)
);

create index crm_marketing_seo_events_by_correlation
  on public.crm_marketing_seo_access_events(workspace_id,correlation_id);

alter table public.crm_marketing_seo_access_events enable row level security;
alter table public.crm_marketing_seo_access_events force row level security;
create policy crm_marketing_seo_event_read on public.crm_marketing_seo_access_events for select to novalure_tenant_app
  using(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_user_id=nullif(current_setting('app.actor_id',true),'')::uuid);
create policy crm_marketing_seo_event_insert on public.crm_marketing_seo_access_events for insert to novalure_tenant_app
  with check(workspace_id=nullif(current_setting('app.tenant_id',true),'')::uuid
    and actor_user_id=nullif(current_setting('app.actor_id',true),'')::uuid);
revoke all on public.crm_marketing_seo_access_events from public,novalure_app,novalure_tenant_app;
grant select,insert on public.crm_marketing_seo_access_events to novalure_tenant_app;
create trigger crm_marketing_seo_event_immutable before update or delete or truncate on public.crm_marketing_seo_access_events
  for each statement execute function public.crm_reject_immutable_mutation();

create function public.crm_lock_marketing_seo_access_grant(p_workload uuid,p_grant uuid)
returns table(id uuid,workspace_id uuid,actor_user_id uuid,delegation_public_key text,project_id uuid,site_id uuid,expires_at timestamptz)
language sql volatile security definer set search_path=pg_catalog,public as $scope$
  select g.id,g.workspace_id,g.actor_user_id,g.delegation_public_key,g.project_id,g.site_id,least(g.expires_at,workload.expires_at)
  from public.crm_marketing_seo_access_grants g
  join public.crm_autonomous_workloads workload on workload.id=g.workload_id
    and workload.workspace_id=g.workspace_id and workload.actor_user_id=g.actor_user_id
  join public.workspace_users actor on actor.workspace_id=g.workspace_id and actor.id=g.actor_user_id
  join public.workspaces workspace on workspace.id=g.workspace_id
  where g.id=p_grant and workload.id=p_workload
    and workload.identity_id='EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY' and workload.environment='production'
    and workload.revoked_at is null and not (workload.disabled or workload.kill_switch_active)
    and workload.not_before<=clock_timestamp() and (workload.expires_at is null or workload.expires_at>clock_timestamp())
    and not exists (select 1 from public.crm_workspace_task_access_grants other where
      decode(translate(other.delegation_public_key,'-_','+/')||'=','base64') =
      decode(translate(g.delegation_public_key,'-_','+/')||'=','base64'))
    and g.revoked_at is null and not g.disabled
    and g.not_before<=clock_timestamp() and (g.expires_at is null or g.expires_at>clock_timestamp())
    and actor.status='active' and actor.role='agent' and actor.product_role='novalure_operator'
    and workspace.operating_model='novalure_internal'
  for share of g,workload,actor,workspace
$scope$;
revoke all on function public.crm_lock_marketing_seo_access_grant(uuid,uuid) from public,novalure_app;
grant execute on function public.crm_lock_marketing_seo_access_grant(uuid,uuid) to novalure_tenant_app;

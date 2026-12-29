-- One signed website submission, one CRM enquiry, at most one external dispatch.
-- The original number and contact details remain on the CRM contact. Only a
-- pending request needs a payload. Remove it as part of claiming or closing.
create table public.crm_developer_callbacks (
  workspace_id uuid not null,
  project_id uuid not null,
  submission_id uuid not null,
  lead_id uuid not null,
  contact_id uuid not null,
  task_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  phone_hash text check (phone_hash ~ '^[0-9a-f]{64}$'),
  method text not null check (method in ('ai','human','email')),
  ai_consent boolean not null,
  consent_version text not null,
  requested_at timestamptz not null,
  scheduled_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null check (state in ('manual','queued','dispatching','calling','closed')),
  payload jsonb,
  started_at timestamptz,
  reserved_cents integer not null default 0 check (reserved_cents in (0,600)),
  provider_call_id text check (provider_call_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
  last_poll_at timestamptz,
  outcome text check (outcome in ('interested','human_requested','later','declined','do_not_call',
    'no_answer','failed','unknown','expired','blocked','budget')),
  closed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id,project_id,submission_id),
  unique (workspace_id,lead_id),
  unique (workspace_id,task_id),
  unique (workspace_id,provider_call_id),
  foreign key (workspace_id,project_id) references public.projects(workspace_id,id),
  foreign key (workspace_id,project_id,lead_id) references public.leads(workspace_id,project_id,id),
  foreign key (workspace_id,contact_id) references public.contacts(workspace_id,id),
  foreign key (workspace_id,task_id) references public.tasks(workspace_id,id),
  check (method='email' or phone_hash is not null),
  check ((method='ai')=ai_consent and (method<>'ai' or
    (length(trim(consent_version))>0 and scheduled_at>=requested_at and expires_at>scheduled_at))),
  check ((state='queued')=(payload is not null) and
    (payload is null or (jsonb_typeof(payload)='object' and octet_length(payload::text)<=32768))),
  check ((state='closed')=(outcome is not null) and (state='closed')=(closed_at is not null)),
  check (state not in ('queued','dispatching','calling') or method='ai'),
  check (state<>'manual' or method<>'ai'),
  check ((started_at is null)=(reserved_cents=0)),
  check ((state in ('dispatching','calling') and started_at is not null) or state='closed'
    or (state in ('manual','queued') and started_at is null)),
  check ((state='calling' and provider_call_id is not null) or state='closed' or
    (state not in ('calling','closed') and provider_call_id is null))
);
create index crm_developer_callbacks_due on public.crm_developer_callbacks
  (workspace_id,project_id,state,scheduled_at) where state in ('queued','dispatching','calling');
create index crm_developer_callbacks_phone on public.crm_developer_callbacks
  (workspace_id,phone_hash,started_at) where phone_hash is not null;
create index crm_developer_callbacks_usage on public.crm_developer_callbacks
  (workspace_id,project_id,started_at) where started_at is not null;

alter table public.crm_developer_callbacks enable row level security;
alter table public.crm_developer_callbacks force row level security;
create policy developer_callback_internal on public.crm_developer_callbacks
  for all to novalure_tenant_app
  using (public.crm_classification_allowed(workspace_id,'NOVALURE_INTERNAL','crm_sales')
    and public.crm_project_access(workspace_id,project_id,true))
  with check (public.crm_classification_allowed(workspace_id,'NOVALURE_INTERNAL','crm_sales')
    and public.crm_project_access(workspace_id,project_id,true));
revoke all on public.crm_developer_callbacks from public,novalure_app,novalure_tenant_app;
grant select,insert,update (state,payload,started_at,reserved_cents,provider_call_id,last_poll_at,outcome,closed_at)
  on public.crm_developer_callbacks to novalure_tenant_app;

-- A closed call cannot be re-opened, and a provider receipt cannot be replaced.
create function public.crm_callback_guard_history() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  if old.state='closed'
    or (old.provider_call_id is not null and new.provider_call_id is distinct from old.provider_call_id)
    or (old.started_at is not null and new.started_at is distinct from old.started_at)
    or (new.state<>old.state and new.state<>'closed'
        and not (old.state='queued' and new.state='dispatching')
        and not (old.state='dispatching' and new.state='calling')) then
    raise exception using errcode='23514',message='Callback history is immutable';
  end if;
  return new;
end
$$;
revoke all on function public.crm_callback_guard_history() from public,novalure_app,novalure_tenant_app;
create trigger developer_callback_history before update on public.crm_developer_callbacks
  for each row execute function public.crm_callback_guard_history();

-- A single workspace allowance survives changes to the receiving project,
-- owner or configured per-call ceiling. No release on errors or ambiguity.
create table public.crm_developer_callback_budget (
  workspace_id uuid not null references public.workspaces(id),
  month_start date not null check (extract(day from month_start)=1),
  reserved_cents integer not null check (reserved_cents between 1 and 3000),
  primary key (workspace_id,month_start)
);
alter table public.crm_developer_callback_budget enable row level security;
alter table public.crm_developer_callback_budget force row level security;
create policy developer_callback_internal_budget on public.crm_developer_callback_budget
  for all to novalure_tenant_app
  using (public.crm_classification_allowed(workspace_id,'NOVALURE_INTERNAL','crm_sales')
    and exists (select 1 from public.workspace_users u where u.workspace_id=crm_developer_callback_budget.workspace_id
      and u.id=nullif(current_setting('app.actor_id',true),'')::uuid and u.status='active'
      and u.role in ('owner','admin','agent')));
revoke all on public.crm_developer_callback_budget from public,novalure_app,novalure_tenant_app;
grant select,insert,update (reserved_cents)
  on public.crm_developer_callback_budget to novalure_tenant_app;

create function public.crm_callback_budget_increase_only() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.reserved_cents <= old.reserved_cents then
    raise exception using errcode='23514',message='Callback cost reservations cannot be reversed';
  end if;
  return new;
end
$$;
revoke all on function public.crm_callback_budget_increase_only() from public,novalure_app,novalure_tenant_app;
create trigger developer_callback_budget_debit before update on public.crm_developer_callback_budget
  for each row execute function public.crm_callback_budget_increase_only();

-- Dedicated booking identity. General CRM machine principals keep their existing constraints.
create table public.secretariat_booking_callers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  bot_id uuid not null,
  oidc_project_id text not null unique check (oidc_project_id ~ '^prj_[A-Za-z0-9]+$'
    and oidc_project_id not in ('prj_8bbjKnQ5XDr52YYPRYtvqtoSj71I','prj_R32Okl6AHijTohvuKmryuTLjWMsk')),
  subject text not null unique check (subject ~ '^owner:novalure:project:[a-z0-9-]+:environment:production$'),
  channel text not null check (channel = 'webchat'),
  public_id text not null,
  assignment_id uuid not null,
  organizer_id uuid not null,
  enabled boolean not null default false,
  expires_at timestamptz not null,
  foreign key(workspace_id,bot_id) references public.bots(workspace_id,id),
  foreign key(workspace_id,organizer_id) references public.workspace_users(workspace_id,id)
);
alter table public.secretariat_booking_callers enable row level security;
alter table public.secretariat_booking_callers force row level security;
revoke all on public.secretariat_booking_callers from public,novalure_app,novalure_tenant_app;
grant select on public.secretariat_booking_callers to novalure_tenant_app;
create policy secretariat_booking_caller_read on public.secretariat_booking_callers
  for select to novalure_tenant_app using (
    workspace_id = nullif(current_setting('app.tenant_id',true),'')::uuid
    and organizer_id = nullif(current_setting('app.actor_id',true),'')::uuid
    and channel='webchat' and enabled and expires_at > clock_timestamp()
  );

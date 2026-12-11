-- STAGED, UNAPPLIED. Secretariat booking authority is NOT enabled by this file.
-- The dedicated pilot uses existing CRM booking sessions; it does not create
-- events, send invitations, add grants, or alter the existing Studio scopes.
-- Apply only after an exact-revision migration review and isolated DB tests.
set local lock_timeout='5s';
do $guard$
begin
  if not exists(select 1 from pg_roles where rolname=current_user and not rolsuper and not rolbypassrls
     and not rolcanlogin and not rolinherit and not rolcreatedb and not rolcreaterole and not rolreplication)
     or pg_get_userbyid((select proowner from pg_proc where oid='public.booking_channel_upstream_allowed(uuid)'::regprocedure))<>current_user
     or not exists(select 1 from pg_proc p where p.oid='public.booking_channel_upstream_allowed(uuid)'::regprocedure
       and encode(public.digest(convert_to(replace(p.prosrc,E'\r\n',E'\n'),'UTF8'),'sha256'),'hex')='ca88fbc06acbd215f64a90338509effb833dbe3f7808815e1a8d4c662c6bb252'
       and p.prokind='f' and p.prolang=(select oid from pg_language where lanname='plpgsql')
       and p.prosecdef and not p.proleakproof and not p.proisstrict and not p.proretset
       and p.provolatile='v' and p.proparallel='u' and p.prorettype='boolean'::regtype
       and p.pronargs=1 and p.pronargdefaults=0 and p.provariadic=0 and p.procost=100 and p.prorows=0
       and cardinality(p.proconfig)=1 and replace(p.proconfig[1],' ','')='search_path=pg_catalog,public'
       and p.proacl is not null and (select count(*) from aclexplode(p.proacl))=1
       and exists(select 1 from aclexplode(p.proacl) acl where acl.grantee=p.proowner
         and acl.grantor=p.proowner and acl.privilege_type='EXECUTE' and not acl.is_grantable))
     or to_regclass('public.crm_studio_service_principals') is null
     or to_regclass('public.crm_studio_source_grants') is null
     or to_regprocedure('public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamp with time zone)') is null
  then raise exception 'SECRETARIAT_BOOKING_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

-- The decision is a separate operator-verified synthetic test fact. Its chosen
-- target contact may differ from the original contact; neither is an email.
-- A reference is not independently authenticated simply by inserting this row.
create table public.crm_secretariat_booking_pilot_grants (
 id uuid primary key,
 principal_id uuid not null references public.crm_studio_service_principals(id),
 -- Proposed public key metadata only; this stage does not verify signatures or prevent cross-registry reuse.
 delegation_public_key text not null unique check(delegation_public_key~'^[A-Za-z0-9_-]{59}$'),
 source_grant_id uuid not null references public.crm_studio_source_grants(id),
 workspace_id uuid not null,project_id uuid not null,actor_user_id uuid not null,
 original_operation_id uuid not null,original_revision integer not null check(original_revision>0),
 original_payload_hash text not null check(original_payload_hash~'^[a-f0-9]{64}$'),
 original_lead_id uuid not null,original_submission_id uuid not null,original_contact_id uuid not null,
 original_accepted_at timestamptz not null check(isfinite(original_accepted_at)),
 target_contact_id uuid not null,organizer_id uuid not null,publication_id uuid not null,appointment_type_id uuid not null,
 connection_id uuid not null,connection_revision bigint not null check(connection_revision>0),
 calendar_id text not null check(length(calendar_id) between 1 and 500),
 appointment_kind text not null check(appointment_kind in ('phone','teams')),
 selected_start timestamptz not null check(isfinite(selected_start)),selected_end timestamptz not null check(isfinite(selected_end) and selected_end>selected_start),
 availability_date date not null, time_zone text not null check(length(time_zone) between 1 and 80),
 decision_id uuid not null unique,consent_reference uuid not null,summary_digest text not null check(summary_digest~'^[a-f0-9]{64}$'),
 hold_key uuid not null,
 receiver_deployment_id text not null check(receiver_deployment_id~'^dpl_[A-Za-z0-9]+$'),receiver_revision text not null check(receiver_revision~'^[a-f0-9]{40}$'),
 authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200),
 not_before timestamptz not null check(isfinite(not_before)),expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
 revoked_at timestamptz,
 foreign key(workspace_id,organizer_id,connection_id) references public.booking_calendar_connections(workspace_id,user_id,id),
 foreign key(workspace_id,organizer_id,appointment_type_id) references public.booking_publication_assignments(workspace_id,organizer_id,id)
);
-- Session insertion requires an independent reviewed host and is not supplied
-- here. No runtime role can insert or update this binding.
create table public.crm_secretariat_booking_pilot_sessions (
 grant_id uuid primary key references public.crm_secretariat_booking_pilot_grants(id),
 session_id uuid not null unique references public.booking_channel_sessions(id)
);
alter table public.crm_secretariat_booking_pilot_grants enable row level security;
alter table public.crm_secretariat_booking_pilot_grants force row level security;
alter table public.crm_secretariat_booking_pilot_sessions enable row level security;
alter table public.crm_secretariat_booking_pilot_sessions force row level security;
create policy secretariat_pilot_grant_owner on public.crm_secretariat_booking_pilot_grants to current_user using(true) with check(true);
create policy secretariat_pilot_session_owner on public.crm_secretariat_booking_pilot_sessions to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_pilot_grants,public.crm_secretariat_booking_pilot_sessions from public,novalure_app,novalure_tenant_app;

-- Immutable authority. Only revocation is allowed; replacement is a new grant.
create function public.crm_secretariat_booking_pilot_immutable() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
    or (to_jsonb(new)-'revoked_at') is distinct from (to_jsonb(old)-'revoked_at')
 then raise exception 'SECRETARIAT_BOOKING_AUTHORITY_IMMUTABLE' using errcode='42501';end if;
 new.revoked_at:=clock_timestamp();return new;
end $fn$;
create trigger secretariat_booking_pilot_immutable before update or delete on public.crm_secretariat_booking_pilot_grants
 for each row execute function public.crm_secretariat_booking_pilot_immutable();
create function public.crm_secretariat_booking_pilot_keep_binding() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'SECRETARIAT_BOOKING_BINDING_IMMUTABLE' using errcode='42501';end $fn$;
create trigger secretariat_booking_pilot_session_immutable before update or delete on public.crm_secretariat_booking_pilot_sessions
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_booking_pilot_no_truncate before truncate on public.crm_secretariat_booking_pilot_grants
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_booking_pilot_session_no_truncate before truncate on public.crm_secretariat_booking_pilot_sessions
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();
revoke all on function public.crm_secretariat_booking_pilot_immutable(),public.crm_secretariat_booking_pilot_keep_binding() from public,novalure_app,novalure_tenant_app;

-- SQL session binding, wired into the existing authorizer below. This cannot
-- authorize any action yet: the unconditional deny remains until a reviewed
-- host verifies signatures, a separate decision and the exact effect binding,
-- including the provider-side race/fence. FALSE never creates a booking.
create function public.crm_secretariat_booking_session_check(p_session uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record;s record;p record;src record;
begin
 if session_user<>'novalure_app' or p_session is null then return false;end if;
 select * into s from public.booking_channel_sessions where id=p_session and channel='chat'
   and relation->>'source'='secretariat_pilot' and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found or not public.booking_actor_allowed(s.workspace_id,s.organizer_id) then return false;end if;
 select a.* into g from public.crm_secretariat_booking_pilot_sessions b
   join public.crm_secretariat_booking_pilot_grants a on a.id=b.grant_id
   where b.session_id=s.id and s.binding_id=a.id::text and s.relation->>'sourceId'=a.id::text
     and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id
     and s.publication_id=a.publication_id and s.assignment_id=a.appointment_type_id
     and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,b;
 if not found then return false;end if;
 select * into p from public.crm_studio_service_principals where id=g.principal_id and workspace_id=g.workspace_id
   and actor_user_id=g.actor_user_id and revoked_at is null and not disabled and not kill_switch_active
   and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 if not found then return false;end if;
 select * into src from public.crm_studio_source_grants where id=g.source_grant_id and workload_id=g.principal_id
   and workspace_id=g.workspace_id and crm_project_id=g.project_id and deployment_id=g.receiver_deployment_id
   and revision=g.receiver_revision and revoked_at is null and expires_at>clock_timestamp() for share;
 if not found then return false;end if;
 if not public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,
   g.original_operation_id,g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
   g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) then return false;end if;
 perform 1 from public.form_submissions fs join public.leads l on l.id=fs.lead_id and l.workspace_id=fs.workspace_id
   join public.contacts c on c.id=fs.contact_id and c.workspace_id=fs.workspace_id
   join public.contacts target on target.id=g.target_contact_id and target.workspace_id=fs.workspace_id
   join public.booking_calendar_connections bc on bc.id=g.connection_id and bc.workspace_id=g.workspace_id and bc.user_id=g.organizer_id
   join public.booking_publication_assignments ba on ba.id=g.appointment_type_id and ba.workspace_id=g.workspace_id and ba.organizer_id=g.organizer_id
   where fs.id=g.original_submission_id and fs.workspace_id=g.workspace_id and fs.project_id=g.project_id and fs.mode='test'
     and fs.lead_id=g.original_lead_id and fs.contact_id=g.original_contact_id and l.contact_id=g.original_contact_id
     and bc.provider='microsoft' and bc.status='connected' and bc.revision=g.connection_revision and bc.write_calendar_id=g.calendar_id
     and ba.publication_id=g.publication_id and ba.provider='microsoft' and ba.kind=g.appointment_kind and ba.enabled
   for share of fs,l,c,target,bc,ba;
 if not found then return false;end if;
 -- Hard stop: matching references do not prove an authenticated decision,
 -- target identity, consent, action/slot or an external provider fence.
 return false;
exception when insufficient_privilege then
 -- Booking and Studio metadata functions can have different owners under
 -- FORCE RLS. Never widen ACLs to make this staged read appear successful.
 return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_session_check(uuid) from public,novalure_app,novalure_tenant_app;

-- Future transaction-bound action check. It cannot grant an action until the
-- protected host, verified decision and provider fence are completed. The
-- separate test recipient is represented only by its private contact ID.
create function public.crm_secretariat_booking_check(p_grant uuid,p_session uuid,p_action text,p_booking uuid,
 p_contact uuid,p_selected_start timestamptz,p_consent_ref uuid,p_summary_hash text,p_hold_key uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_app' or p_grant is null or p_session is null or p_contact is null
   or p_selected_start is null or p_consent_ref is null or p_hold_key is null
   or p_summary_hash is null or p_summary_hash!~'^[a-f0-9]{64}$'
   or p_action is null or p_action not in('session','availability','hold','confirm','status')
   or (p_action in('session','availability','hold') and p_booking is not null)
   or (p_action='confirm' and p_booking is null) then return false;end if;
 perform 1 from public.crm_secretariat_booking_pilot_grants g
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=g.id
   join public.booking_channel_sessions s on s.id=b.session_id
   where g.id=p_grant and s.id=p_session and g.revoked_at is null and g.not_before<=clock_timestamp()
     and g.expires_at>clock_timestamp() and g.target_contact_id=p_contact
     and g.selected_start=p_selected_start and g.consent_reference=p_consent_ref
     and g.summary_digest=p_summary_hash and g.hold_key=p_hold_key for share of g,b,s;
 if not found then return false;end if;
 if p_booking is not null then
   perform 1 from public.booking_channel_operations o
     join public.booking_reservations r on r.id=o.booking_id and r.workspace_id=o.workspace_id and r.organizer_id=o.organizer_id
     where o.session_id=p_session and o.action='hold' and o.client_key=p_hold_key and o.booking_id=p_booking
     for share of o,r;
   if not found then return false;end if;
 end if;
 -- A status lookup with no known booking ID still requires the bound hold key.
 -- No provider or booking authority is conferred by this staged function.
 perform public.crm_secretariat_booking_session_check(p_session);
 return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_check(uuid,uuid,text,uuid,uuid,timestamptz,uuid,text,uuid)
 from public,novalure_app,novalure_tenant_app;

-- Check the payload actually selected by the dispatcher. The server must
-- derive hashes from the normalized request and must not log them; email hashes
-- remain sensitive, pseudonymous data. No address is persisted by this stage.
-- This is intentionally still an unconditional deny, without runtime EXECUTE.
create function public.crm_secretariat_booking_check_payload(p_session uuid,p_action text,p_booking uuid,
 p_hold_key uuid,p_selected_start timestamptz,p_recipient_hash text,p_summary_hash text,p_availability_date date)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record;target_email text;
begin
 if session_user<>'novalure_app' or p_session is null or p_action is null
   or p_action not in('availability','hold','confirm','status') then return false;end if;
 select a.*,target.email into g from public.crm_secretariat_booking_pilot_sessions b
   join public.crm_secretariat_booking_pilot_grants a on a.id=b.grant_id
   join public.booking_channel_sessions s on s.id=b.session_id
   join public.contacts target on target.id=a.target_contact_id and target.workspace_id=a.workspace_id
   where s.id=p_session and s.binding_id=a.id::text and s.relation->>'source'='secretariat_pilot'
     and s.relation->>'sourceId'=a.id::text and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id
     and s.publication_id=a.publication_id and s.assignment_id=a.appointment_type_id
     and s.revoked_at is null and s.expires_at>clock_timestamp() and a.revoked_at is null
     and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,b,s,target;
 if not found then return false;end if;
 target_email:=g.email;
 if p_action='availability' then
   if p_availability_date is distinct from g.availability_date or p_booking is not null or p_hold_key is not null
     or p_selected_start is not null or p_recipient_hash is not null or p_summary_hash is not null then return false;end if;
 elsif p_action='hold' then
   if p_booking is not null or p_hold_key is distinct from g.hold_key or p_selected_start is distinct from g.selected_start
     or p_availability_date is not null or p_summary_hash is not null or p_recipient_hash is null
     or p_recipient_hash!~'^[a-f0-9]{64}$' or target_email is null or target_email!~'^[!-~]+$'
     or encode(public.digest(convert_to(lower(target_email collate "C"),'UTF8'),'sha256'),'hex') is distinct from p_recipient_hash
   then return false;end if;
 elsif p_action='confirm' then
   if p_booking is null or p_hold_key is not null or p_selected_start is not null or p_recipient_hash is not null
     or p_availability_date is not null or p_summary_hash is distinct from g.summary_digest then return false;end if;
 elsif p_action='status' then
   if (p_booking is null)=(p_hold_key is null) or (p_hold_key is not null and p_hold_key is distinct from g.hold_key)
     or p_selected_start is not null or p_recipient_hash is not null or p_summary_hash is not null or p_availability_date is not null
   then return false;end if;
 end if;
 if p_booking is not null then
   perform 1 from public.booking_channel_operations o join public.booking_reservations r
      on r.id=o.booking_id and r.workspace_id=o.workspace_id and r.organizer_id=o.organizer_id
     where o.session_id=p_session and o.action='hold' and o.client_key=g.hold_key and o.booking_id=p_booking
       and r.workspace_id=g.workspace_id and r.organizer_id=g.organizer_id and r.connection_id=g.connection_id
       and r.connection_revision=g.connection_revision and r.calendar_id=g.calendar_id and r.provider='microsoft'
       and r.kind=g.appointment_kind and r.starts_at=g.selected_start and r.ends_at=g.selected_end
       and r.recipient_email is not null and target_email is not null
       and lower(r.recipient_email collate "C")=lower(target_email collate "C") for share of o,r;
   if not found then return false;end if;
 end if;
 -- A digest is not identity, consent, authenticated authority or a provider fence.
 perform public.crm_secretariat_booking_session_check(p_session);
 return false;
exception when insufficient_privilege then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_check_payload(uuid,text,uuid,uuid,timestamptz,text,text,date)
 from public,novalure_app,novalure_tenant_app;

create or replace function public.booking_channel_upstream_allowed(p_session uuid) returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare s record;grant_config jsonb;principal record;related_contact uuid;
begin
 select * into s from public.booking_channel_sessions where id=p_session and public.booking_actor_allowed(workspace_id,organizer_id);
 if not found then return false; end if;
 if s.binding_id is null then return s.channel not in ('chat','voice'); end if;
 if s.binding_id!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return false; end if;
 if s.relation->>'source'='machine' and s.relation->>'sourceId'=s.binding_id and s.channel in ('chat','voice') then
  select p.* into principal from public.crm_service_principals p join public.workspace_users member on member.workspace_id=p.workspace_id and member.id=p.actor_user_id
  where p.id=s.binding_id::uuid and p.workspace_id=s.workspace_id and p.state='ACTIVE' and p.revoked_at is null and not p.kill_switch_active
  and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp() and p.auth_type='VERCEL_OIDC' and p.environment='production' and p.service_role='Evelyn.Service' and p.consumer='EVELYN'
  and member.status='active' and member.role='agent' and member.product_role in ('project_sales_member','novalure_operator') for share of p,member;
  if not found then return false; end if;
  if not exists(select 1 from public.crm_authenticate_machine(principal.identity_id,principal.service_subject,principal.issuer,principal.audience,principal.oidc_project_id,principal.oidc_owner_id,principal.workspace_id,principal.environment,principal.service_role)) then return false; end if;
  select bot.config->'booking' into grant_config from public.knowledge_assistant_service_bindings binding join public.bots bot on bot.id=binding.bot_id and bot.workspace_id=binding.workspace_id
  where binding.principal_id=principal.id and binding.workspace_id=s.workspace_id and binding.channel=case s.channel when 'chat' then 'webchat' else 'voice' end
  and binding.enabled and binding.revoked_at is null for share of binding,bot;
 elsif s.relation->>'source'='external_chat' and s.channel='chat' and s.relation->>'sourceId'~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
  select i.configuration->'booking' into grant_config from public.external_integrations i join public.external_chat_sessions chat on chat.integration_id=i.id and chat.workspace_id=i.workspace_id
  where i.id=s.binding_id::uuid and i.workspace_id=s.workspace_id and i.status='active' and i.revoked_at is null and i.mode='real_customer' and 'appointment.request'=any(i.capabilities) and s.origin=any(i.allowed_origins)
  and chat.id=(s.relation->>'sourceId')::uuid and chat.status='active' and chat.mode='real_customer' and chat.closed_at is null for share of i,chat;
 elsif s.relation->>'source'='secretariat_pilot' and s.channel='chat' and s.relation->>'sourceId'=s.binding_id then
  return public.crm_secretariat_booking_session_check(s.id);
 elsif s.relation->>'source'='studio_handoff' and s.channel='chat' and s.relation->>'sourceId'=s.binding_id then
  select lead.contact_id into related_contact from public.studio_enquiry_transfers transfer join public.leads lead on lead.id=transfer.lead_id and lead.workspace_id=transfer.workspace_id
  where transfer.operation_id=s.binding_id::uuid and transfer.workspace_id=s.workspace_id and transfer.state='accepted' and transfer.lead_id::text=s.relation->>'leadId'
  and coalesce(lead.contact_id::text,'')=coalesce(s.relation->>'contactId','') for share of transfer,lead;
  return found;
 else return false;
 end if;
 if coalesce(jsonb_typeof(grant_config),'')<>'object' or coalesce(jsonb_typeof(grant_config->'channels'),'')<>'array' or coalesce(jsonb_typeof(grant_config->'typeIds'),'')<>'array' then return false; end if;
 if jsonb_array_length(grant_config->'typeIds') not between 1 and 50 or exists(select 1 from jsonb_array_elements(grant_config->'typeIds') item where jsonb_typeof(item)<>'string' or (item#>>'{}')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') then return false; end if;
 return grant_config->'enabled'='true'::jsonb and grant_config->>'publicId'=(select public_id from public.booking_publications where id=s.publication_id)
 and grant_config->'channels'?s.channel and grant_config->'typeIds'?s.assignment_id::text;
end $$;
-- This replacement preserves all existing branches verbatim. It does not
-- grant runtime access to the new tables, nor enable pilot session issuance.
revoke all on function public.booking_channel_upstream_allowed(uuid) from public,novalure_app,novalure_tenant_app;

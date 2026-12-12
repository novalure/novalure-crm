-- Installed by the metadata owner after the claim and nonce stages.
-- Read-only prerequisite for dispatch. A match does not consume provider authority.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or session_user=current_user
   or to_regprocedure('public.crm_secretariat_booking_executor_claim_confirm(uuid,uuid,text,uuid,uuid,uuid,text,text,text)') is null
 then raise exception 'SECRETARIAT_CONFIRM_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
-- One durable dispatch record per grant, even when the network outcome is unknown.
create table public.crm_secretariat_invitation_attempts (
 grant_id uuid primary key references public.crm_secretariat_booking_pilot_grants(id),
 session_id uuid not null, booking_id uuid not null unique, operation_id uuid not null unique,
 recorded_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_invitation_attempts enable row level security;
alter table public.crm_secretariat_invitation_attempts force row level security;
create policy secretariat_attempt_read on public.crm_secretariat_invitation_attempts for select to current_user using(true);
create policy secretariat_attempt_insert on public.crm_secretariat_invitation_attempts for insert to current_user with check(true);
revoke all on public.crm_secretariat_invitation_attempts from public,novalure_app,novalure_tenant_app;
create function public.crm_secretariat_confirmed_booking(p_session uuid,p_booking uuid,p_recipient_hash text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $bound$
 select session_user='novalure_app' and current_setting('session_replication_role')='origin' and exists(
   select 1 from public.crm_secretariat_booking_claim_bindings b
   join public.crm_secretariat_booking_transport_nonces n on n.grant_id=b.grant_id and n.nonce=b.nonce and n.request_hash=b.request_hash
   join public.crm_secretariat_booking_pilot_grants g on g.id=b.grant_id
   join public.crm_secretariat_booking_pilot_sessions s on s.grant_id=g.id and s.session_id=b.session_id
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id and d.decision_hash=n.decision_hash
   join public.crm_secretariat_booking_owner_test_consents c on c.grant_id=g.id and c.decision_hash=d.decision_hash
     and c.consent_reference=g.consent_reference and c.target_contact_id=g.target_contact_id and c.recipient_digest=g.test_recipient_digest
   join public.crm_secretariat_booking_test_targets t on t.grant_id=g.id and t.target_contact_id=c.target_contact_id and t.recipient_digest=c.recipient_digest
   join public.crm_secretariat_hold_message_bindings h on h.grant_id=g.id and h.recipient_digest=c.recipient_digest
   join public.booking_channel_operations o on o.session_id=b.session_id and o.id=b.operation_id and o.booking_id=p_booking
     and o.client_key=p_booking and o.action='confirm' and o.state='attempting'
   where b.action='confirm' and b.session_id=p_session and b.client_key=p_booking and p_recipient_hash=c.recipient_digest
     and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2' and g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
     and g.workspace_id::text=current_setting('app.tenant_id',true) and g.organizer_id::text=current_setting('app.actor_id',true)
     and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp()
     and g.revoked_at is null and g.not_before<=clock_timestamp()
     and least(t.expires_at,g.expires_at,n.expires_at,d.valid_until,h.expires_at)>clock_timestamp())
$bound$;
revoke all on function public.crm_secretariat_confirmed_booking(uuid,uuid,text) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_confirmed_booking(uuid,uuid,text) to novalure_app;

-- Commit in an independent booking transaction before starting network I/O.
create function public.crm_secretariat_claim_invitation(p_session uuid,p_booking uuid,p_operation uuid,p_digest text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $claim$
begin
 if public.crm_secretariat_confirmed_booking(p_session,p_booking,p_digest) is not true then return false;end if;
 insert into public.crm_secretariat_invitation_attempts(grant_id,session_id,booking_id,operation_id)
 select b.grant_id,b.session_id,b.client_key,r.operation_id from public.crm_secretariat_booking_claim_bindings b
 join public.booking_reservations r on r.id=b.client_key and r.operation_id=p_operation and r.operation_kind='create' and r.state='processing'
 join public.crm_secretariat_booking_pilot_grants g on g.id=b.grant_id and g.organizer_id=r.organizer_id and g.workspace_id=r.workspace_id
 join public.crm_secretariat_hold_message_bindings h on h.grant_id=b.grant_id and h.recipient_digest=p_digest
 where b.session_id=p_session and b.client_key=p_booking and b.action='confirm'
   and r.connection_id=h.connection_id and r.connection_revision=h.connection_revision and r.calendar_id=h.calendar_id
   and r.provider='microsoft' and r.kind='teams' and r.starts_at=h.starts_at and r.ends_at=h.ends_at
   and encode(public.digest(convert_to(r.recipient_email,'UTF8'),'sha256'),'hex')=p_digest
 on conflict do nothing;
 return found;
end $claim$;
revoke all on function public.crm_secretariat_claim_invitation(uuid,uuid,uuid,text) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_claim_invitation(uuid,uuid,uuid,text) to novalure_app;

-- Boolean bridge only. The refresh owner has no direct reservation or grant access.
create function public.crm_secretariat_confirmed_calendar(p_session uuid,p_booking uuid,p_digest text,p_workspace uuid,p_actor uuid,p_connection uuid,p_revision bigint)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $bound$
 select public.crm_secretariat_confirmed_booking(p_session,p_booking,p_digest) and exists(
   select 1 from public.booking_reservations r where r.id=p_booking and r.workspace_id=p_workspace and r.organizer_id=p_actor
     and r.connection_id=p_connection and r.connection_revision=p_revision and r.provider='microsoft' and r.kind='teams' and r.state='held')
$bound$;
revoke all on function public.crm_secretariat_confirmed_calendar(uuid,uuid,text,uuid,uuid,uuid,bigint) from public,novalure_app,novalure_tenant_app;

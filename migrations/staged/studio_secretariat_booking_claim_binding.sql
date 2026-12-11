-- DRAFT ONLY: bind a previously admitted nonce to an EXISTING channel
-- operation. This is not authorization, does not claim/create a booking, and
-- does not call a provider. The host must authenticate/verify first. No
-- runtime EXECUTE is granted, and the pilot dispatcher remains closed.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_transport_nonces') is null
   or to_regclass('public.booking_channel_operations') is null
 then raise exception 'SECRETARIAT_BINDING_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create table public.crm_secretariat_booking_claim_bindings (
 grant_id uuid not null,nonce uuid not null,session_id uuid not null,operation_id uuid not null,
 action text not null check(action in('hold','confirm')),client_key uuid not null,
 request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
 body_hash text not null check(body_hash~'^[a-f0-9]{64}$'),recorded_at timestamptz not null default clock_timestamp(),
 primary key(grant_id,nonce),
 foreign key(grant_id,nonce) references public.crm_secretariat_booking_transport_nonces(grant_id,nonce)
);
create index secretariat_claim_binding_operation on public.crm_secretariat_booking_claim_bindings(grant_id,operation_id);
alter table public.crm_secretariat_booking_claim_bindings enable row level security;
alter table public.crm_secretariat_booking_claim_bindings force row level security;
create policy secretariat_claim_binding_metadata on public.crm_secretariat_booking_claim_bindings to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_claim_bindings from public,novalure_app,novalure_tenant_app;
create trigger secretariat_claim_binding_immutable before update or delete on public.crm_secretariat_booking_claim_bindings
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_claim_binding_no_truncate before truncate on public.crm_secretariat_booking_claim_bindings
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();

create function public.crm_secretariat_booking_bind_claim(p_grant uuid,p_nonce uuid,p_session uuid,p_operation uuid,
 p_action text,p_client_key uuid,p_request_hash text,p_body_hash text) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare n public.crm_secretariat_booking_transport_nonces; g record; target_deadline timestamptz;
 op record; old_binding public.crm_secretariat_booking_claim_bindings;
begin
 if session_user<>'novalure_app' or p_grant is null or p_nonce is null or p_session is null or p_operation is null
   or p_client_key is null or p_action is null or p_action not in('hold','confirm')
   or p_request_hash is null or p_request_hash!~'^[a-f0-9]{64}$'
   or p_body_hash is null or p_body_hash!~'^[a-f0-9]{64}$' then
   raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 -- Use the existing channel lock, not a second booking/operation history.
 perform pg_advisory_xact_lock(hashtextextended('booking-channel:'||p_session::text,0));
 select * into n from public.crm_secretariat_booking_transport_nonces where grant_id=p_grant and nonce=p_nonce
   and transaction_id=pg_current_xact_id() and request_hash=p_request_hash and expires_at>clock_timestamp() for share;
 if not found then raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 select a.*,s.expires_at as session_deadline,d.valid_until as decision_deadline into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id and d.decision_hash=n.decision_hash
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
   join public.booking_channel_sessions s on s.id=b.session_id
   where a.id=p_grant and s.id=p_session and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and a.appointment_kind='teams'
     and a.workspace_id::text=current_setting('app.tenant_id',true) and a.organizer_id::text=current_setting('app.actor_id',true)
     and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id and s.binding_id=a.id::text
     and s.publication_id=a.publication_id and s.publication_revision=a.publication_revision and s.assignment_id=a.appointment_type_id and s.channel='chat'
     and s.relation->>'source'='secretariat_pilot' and s.relation->>'sourceId'=a.id::text
     and s.revoked_at is null and s.expires_at>clock_timestamp() and d.valid_until>clock_timestamp() and a.revoked_at is null
     and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,d,b,s;
 if not found then raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 if to_regclass('public.crm_secretariat_booking_test_targets') is null or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null then
   raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 select t.expires_at into target_deadline from public.crm_secretariat_booking_test_targets t
  join public.crm_secretariat_booking_owner_test_consents consent on consent.grant_id=t.grant_id
  join public.crm_secretariat_booking_owner_decisions decision on decision.grant_id=t.grant_id
  join public.contacts target on target.id=t.target_contact_id and target.workspace_id=g.workspace_id
  where t.grant_id=g.id and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
    and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
    and consent.consent_reference=g.consent_reference and consent.target_contact_id=g.target_contact_id
    and consent.recipient_digest=g.test_recipient_digest and consent.decision_hash=n.decision_hash
    and consent.purpose='SYNTHETIC_INTERNAL_TEST' and decision.decision_hash=n.decision_hash and decision.valid_until>clock_timestamp()
    and consent.owner_user_id=decision.owner_user_id and consent.owner_identity_id=decision.owner_identity_id
    and consent.owner_session_id=decision.owner_session_id and target.email is not null
    and length(target.email) between 1 and 254 and target.email~'^[!-~]+$' and target.email~'^[^@<>]+@[^@<>]+[.][^@<>]+$'
    and encode(public.digest(convert_to(lower(target.email collate "C"),'UTF8'),'sha256'),'hex')=g.test_recipient_digest
    for share of t,consent,decision,target;
 if not found then raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 select id,action,client_key,request_hash,booking_id,state into op from public.booking_channel_operations
   where id=p_operation and session_id=p_session and workspace_id=g.workspace_id and organizer_id=g.organizer_id for share;
 if not found or op.action is distinct from p_action or op.client_key is distinct from p_client_key
   or op.request_hash is distinct from p_body_hash
   or (p_action='hold' and p_client_key is distinct from g.hold_key)
   or (p_action='confirm' and (op.booking_id is null or p_client_key is distinct from op.booking_id))
   or n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() or g.decision_deadline<=clock_timestamp() or target_deadline<=clock_timestamp() then
   raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 select * into old_binding from public.crm_secretariat_booking_claim_bindings
   where grant_id=p_grant and nonce=p_nonce for share;
 if found then
   if old_binding.session_id is distinct from p_session or old_binding.operation_id is distinct from p_operation
     or old_binding.action is distinct from p_action or old_binding.client_key is distinct from p_client_key
     or old_binding.request_hash is distinct from p_request_hash or old_binding.body_hash is distinct from p_body_hash then
     raise exception 'SECRETARIAT_BINDING_CONFLICT' using errcode='23505';end if;
   if n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() or g.decision_deadline<=clock_timestamp() or target_deadline<=clock_timestamp() then
     raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
   return 'REPLAY';
 end if;
 select * into old_binding from public.crm_secretariat_booking_claim_bindings
   where grant_id=p_grant and operation_id=p_operation for share;
 if found then
   if old_binding.session_id is distinct from p_session or old_binding.action is distinct from p_action
     or old_binding.client_key is distinct from p_client_key or old_binding.request_hash is distinct from p_request_hash
     or old_binding.body_hash is distinct from p_body_hash then
     raise exception 'SECRETARIAT_BINDING_CONFLICT' using errcode='23505';end if;
   -- The new nonce is consumed by this replay as well, so it cannot be bound
   -- to a different operation later in the same transaction.
   insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
   values(p_grant,p_nonce,p_session,p_operation,p_action,p_client_key,p_request_hash,p_body_hash);
   if n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() or g.decision_deadline<=clock_timestamp() or target_deadline<=clock_timestamp() then
     raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
   return 'REPLAY';
 end if;
 if op.state is distinct from 'attempting' then raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
 values(p_grant,p_nonce,p_session,p_operation,p_action,p_client_key,p_request_hash,p_body_hash);
 if n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() or g.decision_deadline<=clock_timestamp() or target_deadline<=clock_timestamp() then
   raise exception 'SECRETARIAT_BINDING_DENIED' using errcode='42501';end if;
 return 'BOUND';
end $fn$;
revoke all on function public.crm_secretariat_booking_bind_claim(uuid,uuid,uuid,uuid,text,uuid,text,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on public.crm_secretariat_booking_claim_bindings from novalure_secretariat_booking_executor';
   execute 'revoke all on function public.crm_secretariat_booking_bind_claim(uuid,uuid,uuid,uuid,text,uuid,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- No operation FK is installed here: creation would need an independently
-- reviewed REFERENCES lease. The exact existing operation is checked/locked
-- during binding; no long-term existence claim follows from this draft.

-- DRAFT ONLY. The actual action values must come from the frozen server-side
-- dispatcher snapshot. A true result reports matching payload only: it is not
-- signed authority, a claim or permission for an external effect. No runtime
-- EXECUTE until host, session, service-actor RLS and effect path are reviewed.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
 then raise exception 'SECRETARIAT_EXECUTOR_PAYLOAD_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_check_payload(p_principal uuid,p_grant uuid,p_decision_hash text,
 p_session uuid,p_action text,p_booking uuid,p_hold_key uuid,p_selected_start timestamptz,p_recipient_hash text,
 p_summary_hash text,p_availability_date date) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record; target_email text; target_deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_session is null or p_action is null
   or p_action not in('availability','hold','confirm','status')
   or public.crm_secretariat_booking_executor_source(p_grant,p_decision_hash,p_principal) is not true then return false;end if;
 select a.*,s.expires_at as session_deadline into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
   join public.booking_channel_sessions s on s.id=b.session_id
   where a.id=p_grant and s.id=p_session and s.binding_id=a.id::text and s.relation->>'source'='secretariat_pilot'
     and s.relation->>'sourceId'=a.id::text and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id
     and s.publication_id=a.publication_id and s.publication_revision=a.publication_revision and s.assignment_id=a.appointment_type_id and s.channel='chat'
     and s.revoked_at is null and s.expires_at>clock_timestamp() and a.revoked_at is null
     and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() for share of a,b,s;
 if not found then return false;end if;
 if to_regclass('public.crm_secretariat_booking_test_targets') is null
   or to_regclass('public.crm_secretariat_booking_owner_test_consents') is null then return false;end if;
 select t.expires_at into target_deadline from public.crm_secretariat_booking_test_targets t
  join public.crm_secretariat_booking_owner_test_consents consent on consent.grant_id=t.grant_id
  join public.crm_secretariat_booking_owner_decisions decision on decision.grant_id=t.grant_id
  where t.grant_id=g.id and t.target_contact_id=g.target_contact_id and t.recipient_digest=g.test_recipient_digest
    and t.purpose='SYNTHETIC_INTERNAL_TEST' and t.revoked_at is null and t.not_before<=clock_timestamp() and t.expires_at>clock_timestamp()
    and consent.consent_reference=g.consent_reference and consent.target_contact_id=g.target_contact_id
    and consent.recipient_digest=g.test_recipient_digest and consent.decision_hash=p_decision_hash
    and consent.purpose='SYNTHETIC_INTERNAL_TEST' and decision.decision_hash=p_decision_hash
    and consent.owner_user_id=decision.owner_user_id and consent.owner_identity_id=decision.owner_identity_id
    and consent.owner_session_id=decision.owner_session_id for share of t,consent,decision;
 if not found or target_deadline<=clock_timestamp() then return false;end if;
 if p_action='availability' then
   if p_availability_date is distinct from g.availability_date or p_booking is not null or p_hold_key is not null
     or p_selected_start is not null or p_recipient_hash is not null or p_summary_hash is not null then return false;end if;
 elsif p_action='hold' then
   if p_booking is not null or p_hold_key is distinct from g.hold_key or p_selected_start is distinct from g.selected_start
     or p_availability_date is not null or p_summary_hash is not null or p_recipient_hash is null
     or p_recipient_hash!~'^[a-f0-9]{64}$' or p_recipient_hash is distinct from g.test_recipient_digest then return false;end if;
   select email into target_email from public.contacts where id=g.target_contact_id and workspace_id=g.workspace_id for share;
   if not found or target_email is null or target_email!~'^[!-~]+$'
     or encode(public.digest(convert_to(lower(target_email collate "C"),'UTF8'),'sha256'),'hex') is distinct from p_recipient_hash then return false;end if;
 elsif p_action='confirm' then
   if p_booking is null or p_hold_key is not null or p_selected_start is not null or p_recipient_hash is not null
     or p_availability_date is not null or p_summary_hash is distinct from g.summary_digest then return false;end if;
 else
   if (p_booking is null)=(p_hold_key is null) or (p_hold_key is not null and p_hold_key is distinct from g.hold_key)
     or p_selected_start is not null or p_recipient_hash is not null or p_summary_hash is not null or p_availability_date is not null then return false;end if;
 end if;
 if p_booking is not null then
   perform 1 from public.booking_channel_operations o join public.booking_reservations r
     on r.id=o.booking_id and r.workspace_id=o.workspace_id and r.organizer_id=o.organizer_id
     join public.contacts target on target.id=g.target_contact_id and target.workspace_id=g.workspace_id
     where o.session_id=p_session and o.action='hold' and o.client_key=g.hold_key and o.booking_id=p_booking
       and o.state='succeeded' and r.workspace_id=g.workspace_id and r.organizer_id=g.organizer_id
       and r.connection_id=g.connection_id and r.connection_revision=g.connection_revision and r.calendar_id=g.calendar_id
       and r.provider='microsoft' and r.kind='teams' and r.starts_at=g.selected_start and r.ends_at=g.selected_end
       and target.email is not null and target.email~'^[!-~]+$' and r.recipient_email is not null
       and lower(r.recipient_email collate "C")=lower(target.email collate "C") for share of o,r,target;
   if not found then return false;end if;
 end if;
 if g.session_deadline<=clock_timestamp() or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_decision_hash,p_principal) is not true
   or g.session_deadline<=clock_timestamp() or g.expires_at<=clock_timestamp() or target_deadline<=clock_timestamp() then return false;end if;
 -- Payload consistency is not authority, consent, an idempotent claim or an
 -- unavoidable provider fence. The caller must enforce those separately.
 return true;
exception when insufficient_privilege then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_check_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_check_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

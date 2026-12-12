-- DRAFT ONLY. Exact invitation-effect checks inside the existing booking
-- transaction. This function always denies: the protected service identity,
-- same-transaction nonce/claim and unavoidable provider fence are not yet
-- established. No runtime EXECUTE or existing Booking privilege is changed.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_pilot_sessions') is null
 then raise exception 'SECRETARIAT_EFFECT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_check_effect(p_session uuid,p_booking uuid,p_operation uuid,p_recipient_hash text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record;
begin
 if session_user<>'novalure_app' or p_session is null or p_booking is null or p_operation is null
   or p_recipient_hash is null or p_recipient_hash!~'^[a-f0-9]{64}$' then return false;end if;
 if public.crm_secretariat_confirmed_booking(p_session,p_booking,p_recipient_hash) is not true then return false;end if;
 select a.*,s.expires_at as session_deadline into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
   join public.booking_channel_sessions s on s.id=b.session_id
   join public.booking_channel_operations held on held.session_id=s.id and held.action='hold'
     and held.client_key=a.hold_key and held.booking_id=p_booking and held.state='succeeded'
   join public.crm_secretariat_booking_claim_bindings bound on bound.grant_id=a.id and bound.session_id=s.id and bound.action='confirm' and bound.client_key=p_booking
   join public.crm_secretariat_invitation_attempts attempt on attempt.grant_id=a.id and attempt.operation_id=p_operation and attempt.booking_id=p_booking and attempt.session_id=s.id
   join public.booking_channel_operations confirmation on confirmation.session_id=s.id and confirmation.action='confirm'
     and confirmation.client_key=p_booking and confirmation.booking_id=p_booking and confirmation.state='attempting'
     and confirmation.id=bound.operation_id and confirmation.consent_at is not null
   join public.booking_reservations r on r.id=p_booking and r.workspace_id=s.workspace_id and r.organizer_id=s.organizer_id
   join public.contacts target on target.id=a.target_contact_id and target.workspace_id=a.workspace_id
   where s.id=p_session and s.binding_id=a.id::text and s.relation->>'source'='secretariat_pilot'
     and s.relation->>'sourceId'=a.id::text and s.channel='chat' and s.revoked_at is null and s.expires_at>clock_timestamp()
     and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id and s.publication_id=a.publication_id and s.publication_revision=a.publication_revision
     and s.assignment_id=a.appointment_type_id and a.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and a.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and a.appointment_kind='teams'
     and a.workspace_id::text=current_setting('app.tenant_id',true) and a.organizer_id::text=current_setting('app.actor_id',true)
     and a.revoked_at is null and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp()
     and r.provider='microsoft' and r.kind='teams' and r.connection_id=a.connection_id and r.connection_revision=a.connection_revision
     and r.calendar_id=a.calendar_id and r.starts_at=a.selected_start and r.ends_at=a.selected_end
     and r.operation_id=p_operation and r.operation_kind='create' and r.state='processing' and r.recipient_name=''
     and target.email is not null and target.email~'^[!-~]+$' and r.recipient_email is not null
     and lower(r.recipient_email collate "C")=lower(target.email collate "C")
     and encode(public.digest(convert_to(lower(target.email collate "C"),'UTF8'),'sha256'),'hex')=p_recipient_hash
   for share of a,d,b,s,held,confirmation,r,target;
 if not found then return false;end if;
 if g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() then return false;end if;
 -- The durable attempt and confirmed binding alone do not establish
 -- decision consent, nonce consumption in this transaction or provider fence.
 return false;
exception when insufficient_privilege then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

-- The service may perform the final check. The pending cross-context fence still fails closed.
grant execute on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text) to novalure_app;

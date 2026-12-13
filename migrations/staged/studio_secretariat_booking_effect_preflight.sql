-- Grant-bound final check, called under the booking transaction immediately before transport.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_dispatch_receipts') is null
   or to_regclass('public.crm_secretariat_booking_pilot_sessions') is null
 then raise exception 'SECRETARIAT_EFFECT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_check_effect(p_session uuid,p_booking uuid,p_operation uuid,p_recipient_hash text,p_graph_hash text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record;
begin
 if session_user<>'novalure_app' or p_session is null or p_booking is null or p_operation is null
   or p_graph_hash is null or p_graph_hash!~'^[a-f0-9]{64}$' or p_recipient_hash is null or p_recipient_hash!~'^[a-f0-9]{64}$' then return false;end if;
 if public.crm_secretariat_confirmed_booking(p_session,p_booking,p_recipient_hash) is not true then return false;end if;
 select a.*,s.expires_at as session_deadline,receipt.expires_at as receipt_deadline into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
   join public.booking_channel_sessions s on s.id=b.session_id
   join public.booking_channel_operations held on held.session_id=s.id and held.action='hold'
     and held.client_key=a.hold_key and held.booking_id=p_booking and held.state='succeeded'
   join public.crm_secretariat_booking_claim_bindings bound on bound.grant_id=a.id and bound.session_id=s.id and bound.action='confirm' and bound.client_key=p_booking
   join public.crm_secretariat_invitation_attempts attempt on attempt.grant_id=a.id and attempt.operation_id=p_operation and attempt.booking_id=p_booking and attempt.session_id=s.id
   join public.crm_secretariat_dispatch_receipts receipt on receipt.grant_id=attempt.grant_id and receipt.session_id=s.id
     and receipt.booking_id=p_booking and receipt.operation_id=p_operation and receipt.graph_hash=p_graph_hash
   join public.booking_channel_operations confirmation on confirmation.session_id=s.id and confirmation.action='confirm'
     and confirmation.client_key=p_booking and confirmation.booking_id=p_booking and confirmation.state='attempting'
     and confirmation.id=bound.operation_id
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
     and r.operation_id=p_operation and r.operation_kind='create' and r.state='processing'
     and target.email is not null and target.email~'^[!-~]+$' and r.recipient_email is not null
     and lower(r.recipient_email collate "C")=lower(target.email collate "C")
     and encode(public.digest(convert_to(lower(target.email collate "C"),'UTF8'),'sha256'),'hex')=p_recipient_hash
   for share of a,d,b,s,held,confirmation,r,target,receipt;
 if not found then return false;end if;
 -- Revalidate the live source binding and hold its authority rows through transport.
 if public.crm_lock_studio_service_source_grant(g.principal_id,g.source_grant_id,g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(g.principal_id,g.source_grant_id,g.workspace_id,g.project_id,g.original_operation_id,
     g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true
 then return false;end if;
 if g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() then return false;end if;
 return g.receipt_deadline>clock_timestamp() and public.crm_secretariat_confirmed_booking(p_session,p_booking,p_recipient_hash);
exception when insufficient_privilege then return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

-- The booking login may compare only its bound, signed dispatch.
grant execute on function public.crm_secretariat_booking_check_effect(uuid,uuid,uuid,text,text) to novalure_app;

-- Supply the rotation owner with the exact processing reservation's tuple
-- only after the signed dispatch receipt and attempt have been checked.
create function public.crm_secretariat_dispatch_calendar(p_session uuid,p_booking uuid,p_operation uuid,p_digest text,p_graph text)
returns table(workspace uuid,actor uuid,connection uuid,revision bigint)
language sql volatile security definer set search_path=pg_catalog,public as $bound$
 select r.workspace_id,r.organizer_id,r.connection_id,r.connection_revision::bigint
 from public.booking_reservations r where r.id=p_booking and r.operation_id=p_operation
   and r.operation_kind='create' and r.state='processing'
   and public.crm_secretariat_booking_check_effect(p_session,p_booking,p_operation,p_digest,p_graph) is true
$bound$;
revoke all on function public.crm_secretariat_dispatch_calendar(uuid,uuid,uuid,text,text) from public,novalure_app,novalure_tenant_app;

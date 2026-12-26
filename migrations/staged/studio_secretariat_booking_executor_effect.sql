-- DRAFT ONLY. TRUE is only a matched locked snapshot, not permission to call
-- a provider. The protected host must authenticate/verify and hold this very
-- transaction through the actual existing provider call. No runtime EXECUTE.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is null
   or to_regclass('public.crm_secretariat_booking_claim_bindings') is null then
   raise exception 'SECRETARIAT_EFFECT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_effect(p_principal uuid,p_grant uuid,p_hash text,p_session uuid,
 p_nonce uuid,p_booking uuid,p_operation uuid,p_request_bytes text,p_body_bytes text,p_summary_bytes text,p_graph_facts jsonb)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
<<executor_effect>>
declare n public.crm_secretariat_booking_transport_nonces; g record; summary jsonb; request_hash text; body_hash text;
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_grant is null or p_session is null or p_nonce is null or p_booking is null or p_operation is null
   or p_hash is null or p_hash!~'^[a-f0-9]{64}$' or jsonb_typeof(p_graph_facts) is distinct from 'object'
   or p_request_bytes is null or p_body_bytes is null or p_summary_bytes is null
   or octet_length(p_request_bytes)>5000 or octet_length(p_body_bytes)>5000 or octet_length(p_summary_bytes)>3000 then return false;end if;
 if p_graph_facts-ARRAY['subject','start','end','timeZone','location','recipientHash','recipientName','organizerId','calendarId','connectionId','connectionRevision','accountId','bookingMarker','operationId','transactionId','isOnlineMeeting','onlineMeetingProvider','attendeeCount']<>'{}'::jsonb
   or not(p_graph_facts?&ARRAY['subject','start','end','timeZone','location','recipientHash','recipientName','organizerId','calendarId','connectionId','connectionRevision','accountId','bookingMarker','operationId','transactionId','isOnlineMeeting','onlineMeetingProvider','attendeeCount'])
   or not coalesce((select bool_and(jsonb_typeof(p_graph_facts->k)='string') from unnest(ARRAY['subject','start','end','timeZone','location','recipientHash','recipientName','organizerId','calendarId','connectionId','accountId','bookingMarker','operationId','transactionId','onlineMeetingProvider']) k),false)
   or jsonb_typeof(p_graph_facts->'connectionRevision') is distinct from 'number'
   or coalesce(p_graph_facts->>'recipientHash','') !~ '^[a-f0-9]{64}$' or p_graph_facts->>'recipientName' is distinct from ''
   or p_graph_facts->'attendeeCount' is distinct from '1'::jsonb or p_graph_facts->'isOnlineMeeting' is distinct from 'true'::jsonb
   or p_graph_facts->>'onlineMeetingProvider' is distinct from 'teamsForBusiness' then return false;end if;
 if p_request_bytes is distinct from '{"action":"confirm","body":'||p_body_bytes||'}'
   or p_body_bytes is distinct from '{"bookingId":"'||p_booking::text||'","consent":true,"summary":'||p_summary_bytes||'}' then return false;end if;
 summary:=p_summary_bytes::jsonb;
 if jsonb_typeof(summary) is distinct from 'object' or summary-ARRAY['startsAt','timeZone','kind','location']<>'{}'::jsonb
   or not(summary?&ARRAY['startsAt','timeZone','kind','location']) or summary->>'kind' is distinct from 'teams'
   or summary->>'location' is distinct from '' or jsonb_typeof(summary->'startsAt') is distinct from 'string'
   or jsonb_typeof(summary->'timeZone') is distinct from 'string' then return false;end if;
 request_hash:=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex');
 -- Existing channel claim strips the checked summary before hashing its body.
 body_hash:=encode(public.digest(convert_to('{"bookingId":"'||p_booking::text||'","consent":true}','UTF8'),'sha256'),'hex');
 select tn.* into n from public.crm_secretariat_booking_transport_nonces tn where tn.grant_id=p_grant and tn.nonce=p_nonce
   and tn.decision_hash=p_hash and tn.request_hash=executor_effect.request_hash and tn.transaction_id=pg_current_xact_id()
   and tn.expires_at>clock_timestamp() for share;
 if not found or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true then return false;end if;
 select a.*,s.expires_at as session_deadline into g from public.crm_secretariat_booking_pilot_grants a
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=a.id and d.decision_id=a.decision_id and d.decision_hash=p_hash
  join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
  join public.booking_channel_sessions s on s.id=b.session_id
  join public.booking_channel_operations held on held.session_id=s.id and held.action='hold'
    and held.client_key=a.hold_key and held.booking_id=p_booking and held.state='succeeded'
  join public.booking_channel_operations confirmation on confirmation.session_id=s.id and confirmation.action='confirm'
    and confirmation.client_key=p_booking and confirmation.booking_id=p_booking and confirmation.state='attempting'
    and confirmation.consent_at is not null and confirmation.request_hash=executor_effect.body_hash
  join public.crm_secretariat_booking_claim_bindings binding on binding.grant_id=a.id and binding.session_id=s.id
    and binding.operation_id=confirmation.id and binding.action='confirm' and binding.client_key=p_booking
    and binding.request_hash=executor_effect.request_hash and binding.body_hash=executor_effect.body_hash
  join public.booking_reservations r on r.id=p_booking and r.workspace_id=s.workspace_id and r.organizer_id=s.organizer_id
  join public.contacts target on target.id=a.target_contact_id and target.workspace_id=a.workspace_id
  join public.booking_publications publication on publication.id=a.publication_id and publication.workspace_id=a.workspace_id
  join public.booking_publication_assignments assignment on assignment.id=a.appointment_type_id
    and assignment.workspace_id=a.workspace_id and assignment.publication_id=a.publication_id and assignment.organizer_id=a.organizer_id
  join public.booking_calendar_connections connection on connection.id=a.connection_id
    and connection.workspace_id=a.workspace_id and connection.user_id=a.organizer_id
  where a.id=p_grant and a.principal_id=p_principal and s.id=p_session and s.binding_id=a.id::text
   and s.relation->>'source'='secretariat_pilot' and s.relation->>'sourceId'=a.id::text and s.channel='chat'
   and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id and s.publication_id=a.publication_id
   and s.publication_revision=a.publication_revision and s.assignment_id=a.appointment_type_id
   and s.revoked_at is null and s.expires_at>clock_timestamp() and a.revoked_at is null
   and a.not_before<=clock_timestamp() and a.expires_at>clock_timestamp() and a.appointment_kind='teams'
   and publication.enabled and publication.revision=a.publication_revision and coalesce((publication.config->'channels'->>'chat')::boolean,false)
   and assignment.enabled and assignment.provider='microsoft' and assignment.kind='teams'
   and connection.provider='microsoft' and connection.status='connected' and connection.revision=a.connection_revision
   and connection.write_calendar_id=a.calendar_id and r.provider='microsoft' and r.kind='teams'
   and r.connection_id=a.connection_id and r.connection_revision=a.connection_revision and r.calendar_id=a.calendar_id
   and r.starts_at=a.selected_start and r.ends_at=a.selected_end and r.operation_id=p_operation
   and r.operation_kind='create' and r.operation_target is null and r.state='processing' and r.recipient_name=''
   and target.email is not null and target.email~'^[!-~]+$' and r.recipient_email is not null
   and lower(r.recipient_email collate "C")=lower(target.email collate "C")
   and encode(public.digest(convert_to(lower(target.email collate "C"),'UTF8'),'sha256'),'hex')=p_graph_facts->>'recipientHash'
   and summary->>'startsAt'=to_char(a.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   and summary->>'timeZone'=a.time_zone and encode(public.digest(convert_to(p_summary_bytes,'UTF8'),'sha256'),'hex')=a.summary_digest
   and r.rules->>'timeZone'=a.time_zone and p_graph_facts->>'subject'=r.title and r.title=a.event_title
   and jsonb_typeof(publication.config->'title')='string' and publication.config->>'title'=a.event_title
   and p_graph_facts->>'start'=to_char(a.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   and p_graph_facts->>'end'=to_char(a.selected_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   and p_graph_facts->>'timeZone'='UTC' and p_graph_facts->>'location'=''
   and p_graph_facts->>'organizerId'=a.organizer_id::text and p_graph_facts->>'calendarId'=a.calendar_id
   and p_graph_facts->>'connectionId'=connection.id::text and p_graph_facts->'connectionRevision'=to_jsonb(connection.revision)
   and connection.account_id is not null and length(connection.account_id)>0 and p_graph_facts->>'accountId'=connection.account_id
   and p_graph_facts->>'bookingMarker'=a.workspace_id::text||':'||p_booking::text and p_graph_facts->>'operationId'=p_operation::text
   and p_graph_facts->>'transactionId'=encode(public.digest(convert_to(a.workspace_id::text||':'||p_operation::text,'UTF8'),'sha256'),'hex')
  for share of a,d,b,s,held,confirmation,binding,r,target,publication,assignment,connection;
 if not found or n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
   or n.expires_at<=clock_timestamp() or g.expires_at<=clock_timestamp() or g.session_deadline<=clock_timestamp() then return false;end if;
 -- Deliberate stop until the v2 Owner-title and actual Graph payload/connection
 -- have an independent end-to-end fence; TRUE would not be provider authority.
 return false;
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_effect(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text,text,jsonb)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_executor_effect(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text,text,jsonb) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

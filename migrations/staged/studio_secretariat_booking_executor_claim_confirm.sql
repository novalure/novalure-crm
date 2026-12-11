-- DRAFT ONLY. Existing-channel confirm claim, no provider call or runtime
-- EXECUTE. Confirm-specific INSERT/SELECT rights and RLS are not installed.
-- OIDC/signature verification and a same-transaction nonce are host duties.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_check_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date)') is null
   or to_regclass('public.crm_secretariat_booking_claim_bindings') is null then
  raise exception 'SECRETARIAT_CONFIRM_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_claim_confirm(p_principal uuid,p_grant uuid,p_hash text,p_session uuid,
 p_nonce uuid,p_booking uuid,p_request_bytes text,p_body_bytes text,p_summary_bytes text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
<<claim_confirm>>
declare n public.crm_secretariat_booking_transport_nonces; g public.crm_secretariat_booking_pilot_grants;
 s record; op record; binding record; reservation record; summary jsonb; request_hash text; body_hash text;
 operation_id uuid; core_key uuid; changed integer;
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_grant is null or p_session is null or p_nonce is null or p_booking is null
   or p_request_bytes is null or p_body_bytes is null or p_summary_bytes is null
   or octet_length(p_request_bytes)>5000 or octet_length(p_body_bytes)>5000 or octet_length(p_summary_bytes)>3000 then
   raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 if p_request_bytes is distinct from '{"action":"confirm","body":'||p_body_bytes||'}'
   or p_body_bytes is distinct from '{"bookingId":"'||p_booking::text||'","consent":true,"summary":'||p_summary_bytes||'}' then
   raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 summary:=p_summary_bytes::jsonb;
 if jsonb_typeof(summary) is distinct from 'object' or summary-ARRAY['startsAt','timeZone','kind','location']<>'{}'::jsonb
   or not(summary?&ARRAY['startsAt','timeZone','kind','location']) or summary->>'kind' is distinct from 'teams'
   or summary->>'location' is distinct from '' or jsonb_typeof(summary->'startsAt') is distinct from 'string'
   or jsonb_typeof(summary->'timeZone') is distinct from 'string' then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 request_hash:=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex');
 -- The ordinary channel strips the separately confirmed summary from the
 -- action body before computing its existing operation request hash.
 body_hash:=encode(public.digest(convert_to('{"bookingId":"'||p_booking::text||'","consent":true}','UTF8'),'sha256'),'hex');
 select tn.* into n from public.crm_secretariat_booking_transport_nonces tn where tn.grant_id=p_grant and tn.nonce=p_nonce
   and tn.decision_hash=p_hash and tn.request_hash=claim_confirm.request_hash and tn.transaction_id=pg_current_xact_id()
   and tn.expires_at>clock_timestamp() for share;
 if not found then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('booking-channel:'||p_session::text,0));
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
   or public.crm_secretariat_booking_executor_check_payload(p_principal,p_grant,p_hash,p_session,'confirm',p_booking,null,null,null,
     encode(public.digest(convert_to(p_summary_bytes,'UTF8'),'sha256'),'hex'),null) is not true
   or n.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 -- A signed machine consent flag is not an Owner-confirmed, recipient-bound
 -- test consent. Until that separate evidence is issued and locked here, no
 -- confirm operation or other write may be created by this draft.
 raise exception 'SECRETARIAT_TEST_CONSENT_NOT_QUALIFIED' using errcode='42501';
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant and principal_id=p_principal for share;
 if not found or summary->>'startsAt' is distinct from to_char(g.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
   or summary->>'timeZone' is distinct from g.time_zone then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 select id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,channel,binding_id,relation,
   expires_at,revoked_at,request_count into s from public.booking_channel_sessions
   where id=p_session and workspace_id=g.workspace_id and organizer_id=g.organizer_id for update;
 if not found or s.publication_id is distinct from g.publication_id or s.assignment_id is distinct from g.appointment_type_id
   or s.publication_revision is distinct from g.publication_revision or s.channel is distinct from 'chat'
   or s.binding_id is distinct from g.id::text or s.relation->>'source' is distinct from 'secretariat_pilot'
   or s.relation->>'sourceId' is distinct from g.id::text or s.revoked_at is not null
   or s.expires_at<=clock_timestamp() or s.request_count>=200 then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 perform 1 from public.booking_publications p
   join public.booking_publication_assignments a on a.publication_id=p.id and a.workspace_id=p.workspace_id
   join public.booking_calendar_connections c on c.id=g.connection_id and c.workspace_id=g.workspace_id and c.user_id=g.organizer_id
   where p.id=g.publication_id and p.workspace_id=g.workspace_id and p.enabled and p.revision=g.publication_revision
     and jsonb_typeof(p.config->'title')='string' and p.config->>'title'=g.event_title
     and coalesce((p.config->'channels'->>'chat')::boolean,false)
     and a.id=g.appointment_type_id and a.organizer_id=g.organizer_id and a.enabled and a.provider='microsoft' and a.kind='teams'
     and c.provider='microsoft' and c.status='connected' and c.revision=g.connection_revision and c.write_calendar_id=g.calendar_id
   for share of p,a,c;
 if not found then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 -- These GUCs are RLS constraints only, not host authentication.
 if (nullif(current_setting('app.secretariat_hold_grant',true),'') is not null and current_setting('app.secretariat_hold_grant',true) is distinct from p_grant::text)
   or (nullif(current_setting('app.secretariat_hold_nonce',true),'') is not null and current_setting('app.secretariat_hold_nonce',true) is distinct from p_nonce::text)
   or (nullif(current_setting('app.secretariat_hold_session',true),'') is not null and current_setting('app.secretariat_hold_session',true) is distinct from p_session::text)
   or (nullif(current_setting('app.secretariat_hold_body_hash',true),'') is not null and current_setting('app.secretariat_hold_body_hash',true) is distinct from body_hash)
 then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 perform set_config('app.secretariat_hold_grant',p_grant::text,true);
 perform set_config('app.secretariat_hold_nonce',p_nonce::text,true);
 perform set_config('app.secretariat_hold_session',p_session::text,true);
 perform set_config('app.secretariat_hold_body_hash',body_hash,true);
 update public.booking_channel_sessions set request_count=request_count+1 where id=s.id;
 get diagnostics changed = row_count;
 if changed<>1 then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 select o.id,o.core_key,o.booking_id,o.state,o.request_hash,o.error_code,o.consent_at into op from public.booking_channel_operations o
   where o.session_id=s.id and o.action='confirm' and o.client_key=p_booking for share;
 if found then
  if op.request_hash is distinct from body_hash or op.booking_id is distinct from p_booking or op.consent_at is null then
    raise exception 'SECRETARIAT_CONFIRM_CONFLICT' using errcode='23505';end if;
  select cb.* into binding from public.crm_secretariat_booking_claim_bindings cb where cb.grant_id=p_grant and cb.operation_id=op.id limit 1 for share;
  if not found or binding.session_id is distinct from s.id or binding.action is distinct from 'confirm'
    or binding.client_key is distinct from p_booking or binding.request_hash is distinct from request_hash
    or binding.body_hash is distinct from body_hash then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
  insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
    values(p_grant,p_nonce,s.id,op.id,'confirm',p_booking,request_hash,body_hash);
  if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
    or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
    or n.expires_at<=clock_timestamp() or s.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
  return jsonb_build_object('claimed',false,'operationId',op.id,'coreKey',op.core_key,'bookingId',op.booking_id,'state',op.state,'errorCode',op.error_code);
 end if;
 select r.id,r.state,r.expires_at into reservation from public.booking_reservations r
   where r.id=p_booking and r.workspace_id=g.workspace_id and r.organizer_id=g.organizer_id for share;
 if not found or reservation.state is distinct from 'held' or reservation.expires_at is null
   or reservation.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 operation_id:=gen_random_uuid(); core_key:=gen_random_uuid();
 insert into public.booking_channel_operations(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
 values(operation_id,s.workspace_id,s.organizer_id,s.id,'confirm',p_booking,core_key,body_hash,p_booking,'attempting',clock_timestamp());
 insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
 values(p_grant,p_nonce,s.id,operation_id,'confirm',p_booking,request_hash,body_hash);
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
   or n.expires_at<=clock_timestamp() or s.expires_at<=clock_timestamp() or reservation.expires_at<=clock_timestamp() then
   raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 return jsonb_build_object('claimed',true,'operationId',operation_id,'coreKey',core_key,'bookingId',p_booking,'state','attempting','errorCode',null);
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_claim_confirm(uuid,uuid,text,uuid,uuid,uuid,text,text,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_secretariat_booking_executor_claim_confirm(uuid,uuid,text,uuid,uuid,uuid,text,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

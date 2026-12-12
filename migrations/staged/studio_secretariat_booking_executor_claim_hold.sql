-- DRAFT ONLY. This function has no runtime EXECUTE and its required operation,
-- session-counter and hold-budget write policies are not installed. SQL does
-- not verify OIDC or signatures; a protected host must do that in this same
-- transaction before consuming the nonce. No reservation or provider call.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_check_payload(uuid,uuid,text,uuid,text,uuid,uuid,timestamptz,text,text,date)') is null
   or to_regclass('public.crm_secretariat_hold_message_bindings') is null
   or to_regclass('public.crm_secretariat_booking_claim_bindings') is null then
   raise exception 'SECRETARIAT_HOLD_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_claim_hold(p_principal uuid,p_grant uuid,p_hash text,p_session uuid,
 p_nonce uuid,p_request_bytes text,p_body_bytes text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
<<claim_hold>>
declare request jsonb; body jsonb; n public.crm_secretariat_booking_transport_nonces;
 g public.crm_secretariat_booking_pilot_grants; s record; op record; binding record;
 client_key uuid; starts_at timestamptz; recipient_hash text; request_hash text; body_hash text;
 operation_id uuid; core_key uuid; active_count integer; budget integer; changed integer;
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_grant is null or p_session is null
   or p_nonce is null or p_request_bytes is null or p_body_bytes is null
   or octet_length(p_request_bytes)>5000 or octet_length(p_body_bytes)>5000 then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 -- Bind the separately hashed body to the exact signed request bytes, not
 -- merely to a JSON-equivalent value with different whitespace or ordering.
 if p_request_bytes is distinct from '{"action":"hold","body":'||p_body_bytes||'}' then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 request:=p_request_bytes::jsonb; body:=p_body_bytes::jsonb;
 if jsonb_typeof(request) is distinct from 'object' or request-ARRAY['action','body']<>'{}'::jsonb
   or not(request?&ARRAY['action','body']) or request->>'action' is distinct from 'hold'
   or jsonb_typeof(body) is distinct from 'object' or request->'body' is distinct from body
   or body-ARRAY['startsAt','recipientEmail','recipientName','idempotencyKey']<>'{}'::jsonb
   or not(body?&ARRAY['startsAt','recipientEmail','recipientName','idempotencyKey'])
   or jsonb_typeof(body->'startsAt') is distinct from 'string'
   or jsonb_typeof(body->'recipientEmail') is distinct from 'string'
   or jsonb_typeof(body->'recipientName') is distinct from 'string'
   or jsonb_typeof(body->'idempotencyKey') is distinct from 'string'
   or body->>'recipientName' is distinct from '' or length(body->>'recipientEmail') not between 1 and 254
   or body->>'recipientEmail' !~ '^[!-~]+$'
   or body->>'startsAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
   or body->>'idempotencyKey' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 client_key:=(body->>'idempotencyKey')::uuid; starts_at:=(body->>'startsAt')::timestamptz;
 recipient_hash:=encode(public.digest(convert_to(body->>'recipientEmail','UTF8'),'sha256'),'hex');
 request_hash:=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex');
 body_hash:=encode(public.digest(convert_to(p_body_bytes,'UTF8'),'sha256'),'hex');
 select tn.* into n from public.crm_secretariat_booking_transport_nonces tn where tn.grant_id=p_grant and tn.nonce=p_nonce
   and tn.decision_hash=p_hash and tn.request_hash=claim_hold.request_hash and tn.transaction_id=pg_current_xact_id()
   and tn.expires_at>clock_timestamp() for share;
 if not found then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('booking-channel:'||p_session::text,0));
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
   or public.crm_secretariat_booking_executor_check_payload(p_principal,p_grant,p_hash,p_session,'hold',null,client_key,starts_at,recipient_hash,null,null) is not true
   or n.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant and principal_id=p_principal for share;
 if not found then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 select id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,channel,binding_id,relation,
   expires_at,revoked_at,ip_hash,request_count,hold_count into s from public.booking_channel_sessions
   where id=p_session and workspace_id=g.workspace_id and organizer_id=g.organizer_id for update;
 if not found or s.publication_id is distinct from g.publication_id or s.assignment_id is distinct from g.appointment_type_id
   or s.publication_revision is distinct from g.publication_revision or s.channel is distinct from 'chat'
   or s.binding_id is distinct from g.id::text or s.relation->>'source' is distinct from 'secretariat_pilot'
   or s.relation->>'sourceId' is distinct from g.id::text or s.revoked_at is not null
   or s.expires_at<=clock_timestamp() or s.request_count>=200 then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 perform 1 from public.booking_publications p
   join public.booking_publication_assignments a on a.publication_id=p.id and a.workspace_id=p.workspace_id
   join public.booking_calendar_connections c on c.id=g.connection_id and c.workspace_id=g.workspace_id and c.user_id=g.organizer_id
   where p.id=g.publication_id and p.workspace_id=g.workspace_id and p.enabled and p.revision=g.publication_revision
     and jsonb_typeof(p.config->'title')='string' and p.config->>'title'=g.event_title
     and coalesce((p.config->'channels'->>'chat')::boolean,false)
     and a.id=g.appointment_type_id and a.organizer_id=g.organizer_id and a.enabled and a.provider='microsoft' and a.kind='teams'
     and c.provider='microsoft' and c.status='connected' and c.revision=g.connection_revision and c.write_calendar_id=g.calendar_id
   for share of p,a,c;
 if not found then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 -- These transaction-local values only constrain the future RLS policies;
 -- they are not authentication and can be set by a direct database caller.
 if (nullif(current_setting('app.secretariat_hold_grant',true),'') is not null
       and current_setting('app.secretariat_hold_grant',true) is distinct from p_grant::text)
   or (nullif(current_setting('app.secretariat_hold_nonce',true),'') is not null
       and current_setting('app.secretariat_hold_nonce',true) is distinct from p_nonce::text)
   or (nullif(current_setting('app.secretariat_hold_session',true),'') is not null
       and current_setting('app.secretariat_hold_session',true) is distinct from p_session::text)
   or (nullif(current_setting('app.secretariat_hold_body_hash',true),'') is not null
       and current_setting('app.secretariat_hold_body_hash',true) is distinct from body_hash) then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 perform set_config('app.secretariat_hold_grant',p_grant::text,true);
 perform set_config('app.secretariat_hold_nonce',p_nonce::text,true);
 perform set_config('app.secretariat_hold_session',p_session::text,true);
 perform set_config('app.secretariat_hold_body_hash',body_hash,true);
 update public.booking_channel_sessions set request_count=request_count+1 where id=s.id;
 get diagnostics changed = row_count;
 if changed<>1 then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 select o.id,o.core_key,o.booking_id,o.state,o.request_hash,o.error_code into op from public.booking_channel_operations o
   where o.session_id=s.id and o.action='hold' and o.client_key=claim_hold.client_key for share;
 if found then
   if op.request_hash is distinct from body_hash then raise exception 'SECRETARIAT_HOLD_CONFLICT' using errcode='23505';end if;
   select cb.* into binding from public.crm_secretariat_booking_claim_bindings cb where cb.grant_id=p_grant and cb.operation_id=op.id limit 1 for share;
   if not found or binding.session_id is distinct from s.id or binding.action is distinct from 'hold'
     or binding.client_key is distinct from client_key or binding.request_hash is distinct from request_hash
     or binding.body_hash is distinct from body_hash then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
   insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
     values(p_grant,p_nonce,s.id,op.id,'hold',client_key,request_hash,body_hash);
   if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
     or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
     or n.expires_at<=clock_timestamp() or s.expires_at<=clock_timestamp() then
     raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
   return jsonb_build_object('claimed',false,'operationId',op.id,'coreKey',op.core_key,'bookingId',op.booking_id,'state',op.state,'errorCode',op.error_code);
 end if;
 select count(*) into active_count from public.booking_channel_operations o left join public.booking_reservations b on b.id=o.booking_id
   where o.session_id=s.id and o.action='hold' and (o.state in('attempting','unknown')
     or b.state in('processing','uncertain') or (b.state='held' and b.expires_at>clock_timestamp()));
 if active_count>=2 or s.hold_count>=6 then raise exception 'SECRETARIAT_HOLD_LIMIT' using errcode='42501';end if;
 -- The future policy must derive the budget key from this locked session,
 -- not from a freely asserted host value.
 insert into public.booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts)
 values(s.publication_id,s.ip_hash,'hold',clock_timestamp(),1)
 on conflict(publication_id,ip_hash,kind) do update set
   attempts=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then 1 else booking_channel_rate_buckets.attempts+1 end,
   window_started_at=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then clock_timestamp() else booking_channel_rate_buckets.window_started_at end
 returning attempts into budget;
 if budget>20 then raise exception 'SECRETARIAT_HOLD_LIMIT' using errcode='42501';end if;
 update public.booking_channel_sessions set hold_count=hold_count+1 where id=s.id;
 get diagnostics changed = row_count;
 if changed<>1 then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 operation_id:=gen_random_uuid(); core_key:=gen_random_uuid();
 insert into public.booking_channel_operations(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
 values(operation_id,s.workspace_id,s.organizer_id,s.id,'hold',client_key,core_key,body_hash,null,'attempting',null);
 insert into public.crm_secretariat_booking_claim_bindings(grant_id,nonce,session_id,operation_id,action,client_key,request_hash,body_hash)
 values(p_grant,p_nonce,s.id,operation_id,'hold',client_key,request_hash,body_hash);
 insert into public.crm_secretariat_hold_message_bindings(core_key,grant_id,workspace_id,organizer_id,connection_id,
   connection_revision,calendar_id,title,starts_at,ends_at,recipient_digest,expires_at)
 values(claim_hold.core_key,g.id,g.workspace_id,g.organizer_id,g.connection_id,g.connection_revision,g.calendar_id,
   g.event_title,g.selected_start,g.selected_end,recipient_hash,least(g.expires_at,n.expires_at,s.expires_at));
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true
   or n.expires_at<=clock_timestamp() or s.expires_at<=clock_timestamp() then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 return jsonb_build_object('claimed',true,'operationId',operation_id,'coreKey',core_key,'bookingId',null,'state','attempting','errorCode',null);
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_claim_hold(uuid,uuid,text,uuid,uuid,text,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_claim_hold(uuid,uuid,text,uuid,uuid,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

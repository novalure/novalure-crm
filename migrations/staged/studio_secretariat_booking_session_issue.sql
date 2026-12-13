-- DRAFT ONLY. No runtime EXECUTE, role/ACL change or live session issuance.
-- Protected host must authenticate OIDC and verify the Ed25519 signature on
-- these exact canonical bytes BEFORE consuming the nonce in this transaction.
-- Session INSERT/budget/Publication rights and scoped policies are intentionally
-- absent until independently qualified; do not activate this function.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is null
   or to_regclass('public.crm_secretariat_booking_session_issuances') is null
 then raise exception 'SECRETARIAT_SESSION_ISSUER_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_booking_executor_issue_session(p_principal uuid,p_grant uuid,p_hash text,p_nonce uuid,
 p_request_bytes text,p_operation uuid,p_session uuid,p_token_hash text,p_trusted_ip_hash text) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare request jsonb; body jsonb; n public.crm_secretariat_booking_transport_nonces;
 g public.crm_secretariat_booking_pilot_grants; issued public.crm_secretariat_booking_session_issuances;
 p record; a record; connection record; budget integer; pilot_ip_hash text; deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_grant is null or p_nonce is null
   or p_operation is null or p_session is null or p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$'
   or p_trusted_ip_hash is null or p_trusted_ip_hash!~'^[a-f0-9]{64}$'
   or p_request_bytes is null or octet_length(p_request_bytes)>5000 then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 request:=p_request_bytes::jsonb;
 if jsonb_typeof(request) is distinct from 'object' then raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 body:=request->'body';
 if request-ARRAY['action','body']<>'{}'::jsonb or not(request?&ARRAY['action','body'])
   or request->>'action' is distinct from 'session' or jsonb_typeof(body) is distinct from 'object' then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 if body-ARRAY['operationId','sessionId','tokenHash']<>'{}'::jsonb or not(body?&ARRAY['operationId','sessionId','tokenHash'])
   or body->>'operationId' is distinct from p_operation::text or body->>'sessionId' is distinct from p_session::text
   or body->>'tokenHash' is distinct from p_token_hash then raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 select * into n from public.crm_secretariat_booking_transport_nonces where grant_id=p_grant and nonce=p_nonce
   and decision_hash=p_hash and request_hash=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex')
   and transaction_id=pg_current_xact_id() and expires_at>clock_timestamp() for share;
 if not found then raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('secretariat-booking-session:'||p_grant::text,0));
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true or n.expires_at<=clock_timestamp() then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 if nullif(current_setting('app.secretariat_verified_ip_hash',true),'') is not null
   and current_setting('app.secretariat_verified_ip_hash',true) is distinct from p_trusted_ip_hash then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 -- Only the protected host can derive this value from trusted platform request
 -- headers using the existing booking IP-HMAC helper; SQL cannot prove origin.
 perform set_config('app.secretariat_verified_ip_hash',p_trusted_ip_hash,true);
 select * into issued from public.crm_secretariat_booking_session_issuances where grant_id=p_grant for share;
 if found then
   if issued.operation_id is distinct from p_operation or issued.session_id is distinct from p_session or issued.token_hash is distinct from p_token_hash then
     raise exception 'SECRETARIAT_SESSION_ISSUE_CONFLICT' using errcode='23505';end if;
   if public.crm_secretariat_booking_executor_session_status(p_principal,p_grant,p_hash,p_operation,p_session,p_token_hash) is distinct from 'MATCHED'
     or n.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
   return 'REPLAY';
 end if;
 perform 1 from public.crm_secretariat_booking_pilot_sessions where grant_id=p_grant for share;
 if found then raise exception 'SECRETARIAT_SESSION_STATE_UNCERTAIN' using errcode='42501';end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant for share;
 if not found then raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 select id,workspace_id,enabled,config,revision into p from public.booking_publications where id=g.publication_id and workspace_id=g.workspace_id for share;
 if not found or not p.enabled or p.revision is distinct from g.publication_revision
   or jsonb_typeof(p.config->'title') is distinct from 'string' or p.config->>'title' is distinct from g.event_title
   or coalesce((p.config->'channels'->>'chat')::boolean,false) is not true then
   raise exception 'SECRETARIAT_SESSION_PUBLICATION_DENIED' using errcode='42501';end if;
 select id,workspace_id,publication_id,organizer_id,provider,kind,enabled into a from public.booking_publication_assignments
   where id=g.appointment_type_id and workspace_id=g.workspace_id and publication_id=g.publication_id and organizer_id=g.organizer_id for share;
 if not found or not a.enabled or a.provider<>'microsoft' or a.kind<>'teams' then
   raise exception 'SECRETARIAT_SESSION_PUBLICATION_DENIED' using errcode='42501';end if;
 select id,provider,status,revision,write_calendar_id into connection from public.booking_calendar_connections
   where id=g.connection_id and workspace_id=g.workspace_id and user_id=g.organizer_id for share;
 if not found or connection.provider is distinct from 'microsoft' or connection.status is distinct from 'connected'
   or connection.revision is distinct from g.connection_revision or connection.write_calendar_id is distinct from g.calendar_id then
   raise exception 'SECRETARIAT_SESSION_CONNECTION_DENIED' using errcode='42501';end if;
 -- Reuse the existing budget table/rate AND its actual request-derived key.
 -- A caller-supplied arbitrary digest is not a trusted platform request.
 pilot_ip_hash:=p_trusted_ip_hash;
 insert into public.booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts)
 values(g.publication_id,pilot_ip_hash,'session',clock_timestamp(),1)
 on conflict(publication_id,ip_hash,kind) do update set
   attempts=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then 1 else booking_channel_rate_buckets.attempts+1 end,
   window_started_at=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then clock_timestamp() else booking_channel_rate_buckets.window_started_at end
 returning attempts into budget;
 if budget>12 or n.expires_at<=clock_timestamp() or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 deadline:=least(g.expires_at,clock_timestamp()+interval '30 minutes');
 insert into public.booking_channel_sessions(id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,
   token_hash,ip_hash,origin,channel,language,binding_id,relation,expires_at)
 values(p_session,g.workspace_id,g.organizer_id,g.publication_id,g.appointment_type_id,p.revision,p_token_hash,pilot_ip_hash,
   'trusted:chat','chat','en',g.id::text,jsonb_build_object('source','secretariat_pilot','sourceId',g.id::text,'operationId',p_operation::text),deadline);
 insert into public.crm_secretariat_booking_pilot_sessions(grant_id,session_id) values(g.id,p_session);
 insert into public.crm_secretariat_booking_session_issuances(grant_id,operation_id,session_id,token_hash)
   values(g.id,p_operation,p_session,p_token_hash);
 if deadline<=clock_timestamp() or n.expires_at<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true or deadline<=clock_timestamp() then
   raise exception 'SECRETARIAT_SESSION_ISSUE_DENIED' using errcode='42501';end if;
 return 'CREATED';
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_issue_session(uuid,uuid,text,uuid,text,uuid,uuid,text,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_executor_issue_session(uuid,uuid,text,uuid,text,uuid,uuid,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

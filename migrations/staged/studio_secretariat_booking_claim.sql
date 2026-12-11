-- DRAFT ONLY. Not an operational claim. No runtime EXECUTE is granted. This
-- preflight validates a same-transaction nonce and actual action bytes, then
-- deliberately rejects before touching budget, sessions or operations. A
-- distinct authenticated executor, session/recipient RLS and the real claim
-- and provider fences are prerequisites for any future mutating implementation.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_transport_nonces') is null
 then raise exception 'SECRETARIAT_CLAIM_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create function public.crm_secretariat_booking_claim_preflight(p_grant uuid,p_session uuid,p_nonce uuid,
 p_request_bytes text,p_summary_bytes text default null) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare n public.crm_secretariat_booking_transport_nonces; g public.crm_secretariat_booking_pilot_grants;
 action jsonb; body jsonb; target_email text; request_digest text; key_value text;
begin
 if session_user<>'novalure_app' or p_grant is null or p_session is null or p_nonce is null
   or p_request_bytes is null or octet_length(p_request_bytes)>20000
   or (p_summary_bytes is not null and octet_length(p_summary_bytes)>5000) then
   raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 action:=p_request_bytes::jsonb;
 if jsonb_typeof(action) is distinct from 'object' then
   raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 body:=action->'body';
 if action-ARRAY['action','body']<>'{}'::jsonb or not(action?&ARRAY['action','body'])
   or jsonb_typeof(body) is distinct from 'object' or coalesce(action->>'action','') not in ('hold','confirm') then
   raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 request_digest:=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex');
 select * into n from public.crm_secretariat_booking_transport_nonces
   where grant_id=p_grant and nonce=p_nonce and request_hash=request_digest
     and transaction_id=pg_current_xact_id() and expires_at>clock_timestamp() for share;
 if not found then raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 key_value:=public.crm_secretariat_booking_lock_transport(p_grant,n.decision_hash);
 if key_value is null then raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 select a.* into g from public.crm_secretariat_booking_pilot_grants a
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=a.id
   join public.booking_channel_sessions s on s.id=b.session_id
   where a.id=p_grant and s.id=p_session and s.binding_id=a.id::text
     and s.relation->>'source'='secretariat_pilot' and s.relation->>'sourceId'=a.id::text
     and s.workspace_id=a.workspace_id and s.organizer_id=a.organizer_id and s.publication_id=a.publication_id and s.publication_revision=a.publication_revision
     and s.assignment_id=a.appointment_type_id and s.channel='chat' and s.revoked_at is null and s.expires_at>clock_timestamp()
   for share of a,b,s;
 if not found then raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 if action->>'action'='hold' then
   if body-ARRAY['startsAt','recipientEmail','recipientName','idempotencyKey']<>'{}'::jsonb
     or not(body?&ARRAY['startsAt','recipientEmail','recipientName','idempotencyKey']) or p_summary_bytes is not null
     or body->>'startsAt' is distinct from to_char(g.selected_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     or body->>'idempotencyKey' is distinct from g.hold_key::text or body->>'recipientName' is distinct from '' then
     raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
   select email into target_email from public.contacts where id=g.target_contact_id and workspace_id=g.workspace_id for share;
   if not found or target_email is null or target_email!~'^[!-~]+$'
     or body->>'recipientEmail' is distinct from lower(target_email collate "C") then
     raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 else
   if body-ARRAY['bookingId','consent','summary']<>'{}'::jsonb or not(body?&ARRAY['bookingId','consent','summary'])
     or body->'consent' is distinct from 'true'::jsonb or p_summary_bytes is null
     or p_summary_bytes::jsonb is distinct from body->'summary'
     or encode(public.digest(convert_to(p_summary_bytes,'UTF8'),'sha256'),'hex') is distinct from g.summary_digest then
     raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
   perform 1 from public.booking_channel_operations o where o.session_id=p_session and o.action='hold'
     and o.client_key=g.hold_key and o.booking_id::text=body->>'bookingId' and o.state='succeeded' for share;
   if not found then raise exception 'SECRETARIAT_CLAIM_DENIED' using errcode='42501';end if;
 end if;
 -- The checks above do not authenticate the transport signature or establish
 -- access to the actual recipient/session under the true service identity.
 -- They do not consume booking budget or perform an idempotent claim.
 raise exception 'SECRETARIAT_CLAIM_UNAVAILABLE' using errcode='42501';
end $fn$;
revoke all on function public.crm_secretariat_booking_claim_preflight(uuid,uuid,uuid,text,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_claim_preflight(uuid,uuid,uuid,text,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;

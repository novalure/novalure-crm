-- DRAFT ONLY. Immutable issuance identity for a FUTURE session issuer and a
-- recovery read. This creates no booking session and cannot recover a token.
-- Issuer must insert this record, the existing channel session, and the pilot
-- session binding atomically while holding this same per-grant advisory lock.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
   or to_regclass('public.crm_secretariat_booking_pilot_sessions') is null
 then raise exception 'SECRETARIAT_SESSION_STATUS_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create table public.crm_secretariat_booking_session_issuances (
 grant_id uuid primary key references public.crm_secretariat_booking_pilot_grants(id),
 operation_id uuid not null unique,session_id uuid not null unique,
 token_hash text not null unique check(token_hash~'^[a-f0-9]{64}$'),
 created_at timestamptz not null default clock_timestamp()
);
alter table public.crm_secretariat_booking_session_issuances enable row level security;
alter table public.crm_secretariat_booking_session_issuances force row level security;
create policy secretariat_session_issuance_metadata on public.crm_secretariat_booking_session_issuances to current_user using(true) with check(true);
revoke all on public.crm_secretariat_booking_session_issuances from public,novalure_app,novalure_tenant_app;
create trigger secretariat_session_issuance_immutable before update or delete on public.crm_secretariat_booking_session_issuances
 for each row execute function public.crm_secretariat_booking_pilot_keep_binding();
create trigger secretariat_session_issuance_no_truncate before truncate on public.crm_secretariat_booking_session_issuances
 for each statement execute function public.crm_secretariat_booking_pilot_keep_binding();

create function public.crm_secretariat_booking_executor_session_status(p_principal uuid,p_grant uuid,p_hash text,
 p_operation uuid,p_session uuid,p_token_hash text) returns text
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare issued public.crm_secretariat_booking_session_issuances; deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_operation is null or p_session is null
   or p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$'
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return 'UNAVAILABLE';end if;
 perform pg_advisory_xact_lock(hashtextextended('secretariat-booking-session:'||p_grant::text,0));
 if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return 'UNAVAILABLE';end if;
 select * into issued from public.crm_secretariat_booking_session_issuances where grant_id=p_grant for share;
 if not found then
   -- Without a proven exclusive issuer and visibility of orphaned session rows,
   -- absence of this record does not establish that no session was created.
   return 'UNAVAILABLE';
 end if;
 if issued.operation_id is distinct from p_operation or issued.session_id is distinct from p_session
   or issued.token_hash is distinct from p_token_hash then
   if public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true then return 'UNAVAILABLE';end if;
   return 'CONFLICT';
 end if;
 select s.expires_at into deadline from public.crm_secretariat_booking_pilot_sessions b
   join public.booking_channel_sessions s on s.id=b.session_id
   join public.crm_secretariat_booking_pilot_grants g on g.id=b.grant_id
   where b.grant_id=p_grant and s.id=p_session and s.token_hash=p_token_hash and s.workspace_id=g.workspace_id
     and s.organizer_id=g.organizer_id and s.publication_id=g.publication_id and s.publication_revision=g.publication_revision and s.assignment_id=g.appointment_type_id
     and s.binding_id=g.id::text and s.relation->>'source'='secretariat_pilot' and s.relation->>'sourceId'=g.id::text
     and s.relation->>'operationId'=p_operation::text
     and s.channel='chat' and s.revoked_at is null and s.expires_at>clock_timestamp() for share of b,s,g;
 if not found or deadline<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or deadline<=clock_timestamp() then return 'UNAVAILABLE';end if;
 return 'MATCHED';
exception when insufficient_privilege then return 'UNAVAILABLE';
end $fn$;
revoke all on function public.crm_secretariat_booking_executor_session_status(uuid,uuid,text,uuid,uuid,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on public.crm_secretariat_booking_session_issuances from novalure_secretariat_booking_executor';
   execute 'revoke all on function public.crm_secretariat_booking_executor_session_status(uuid,uuid,text,uuid,uuid,text) from novalure_secretariat_booking_executor';
 end if;
end $acl$;
-- token_hash SELECT and service-actor-scoped session visibility are deliberately
-- not granted here; MATCHED cannot be qualified until their guarded stage is.

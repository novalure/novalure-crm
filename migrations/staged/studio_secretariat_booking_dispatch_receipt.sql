-- Private handoff from the authenticated executor to the existing booking login.
-- No runtime role may insert or read a receipt directly.
do $install$ begin
 if current_user<>'crm_website_sales_metadata_owner' or session_user=current_user
   or to_regclass('public.crm_secretariat_invitation_attempts') is null then
   raise exception 'SECRETARIAT_EFFECT_INSTALLER_REQUIRED' using errcode='42501';end if;
end $install$;
create table public.crm_secretariat_dispatch_receipts (
 grant_id uuid primary key references public.crm_secretariat_invitation_attempts(grant_id),
 session_id uuid not null, booking_id uuid not null unique, operation_id uuid not null unique,
 nonce uuid not null, graph_hash text not null check(graph_hash~'^[a-f0-9]{64}$'),
 expires_at timestamptz not null,
 foreign key(grant_id,nonce) references public.crm_secretariat_booking_transport_nonces(grant_id,nonce)
);
alter table public.crm_secretariat_dispatch_receipts enable row level security;
alter table public.crm_secretariat_dispatch_receipts force row level security;
create policy secretariat_dispatch_receipt_owner on public.crm_secretariat_dispatch_receipts to current_user using(true) with check(true);
revoke all on public.crm_secretariat_dispatch_receipts from public,novalure_app,novalure_tenant_app;
create function public.crm_secretariat_bind_dispatch(p_principal uuid,p_grant uuid,p_hash text,p_session uuid,p_booking uuid,p_operation uuid,
 p_nonce uuid,p_graph_hash text,p_request_hash text) returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $bind$
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_graph_hash !~ '^[a-f0-9]{64}$' or p_request_hash !~ '^[a-f0-9]{64}$'
   or public.crm_secretariat_booking_executor_source(p_grant,p_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_hash) is not true then return false;end if;
 insert into public.crm_secretariat_dispatch_receipts(grant_id,session_id,booking_id,operation_id,nonce,graph_hash,expires_at)
 select a.grant_id,a.session_id,a.booking_id,a.operation_id,n.nonce,p_graph_hash,least(n.expires_at,d.valid_until,g.expires_at)
 from public.crm_secretariat_invitation_attempts a
 join public.crm_secretariat_booking_pilot_grants g on g.id=a.grant_id and g.principal_id=p_principal
 join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_hash=p_hash
 join public.crm_secretariat_booking_claim_bindings b on b.grant_id=g.id and b.session_id=a.session_id and b.client_key=a.booking_id and b.action='confirm'
 join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id and n.nonce=p_nonce and n.decision_hash=p_hash
 where a.grant_id=p_grant and a.booking_id=p_booking and a.operation_id=p_operation and a.session_id=p_session
   and n.transaction_id=pg_current_xact_id() and n.expires_at>clock_timestamp() and n.request_hash=p_request_hash and b.request_hash=n.request_hash
   and b.nonce<>n.nonce and d.valid_until>clock_timestamp() and g.expires_at>clock_timestamp()
 on conflict do nothing;
 return found;
end $bind$;
revoke all on function public.crm_secretariat_bind_dispatch(uuid,uuid,text,uuid,uuid,uuid,uuid,text,text) from public,novalure_app,novalure_tenant_app;

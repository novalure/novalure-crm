-- Install with the other private hold-claim objects under the metadata-owner lease.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' or session_user=current_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
 then raise exception 'SECRETARIAT_MESSAGE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create table public.crm_secretariat_hold_message_bindings (
 core_key uuid primary key, grant_id uuid not null unique references public.crm_secretariat_booking_pilot_grants(id),
 workspace_id uuid not null, organizer_id uuid not null, connection_id uuid not null, connection_revision bigint not null,
 calendar_id text not null, title text not null, starts_at timestamptz not null, ends_at timestamptz not null,
 recipient_digest text not null check(recipient_digest~'^[a-f0-9]{64}$'), expires_at timestamptz not null
);
alter table public.crm_secretariat_hold_message_bindings enable row level security;
alter table public.crm_secretariat_hold_message_bindings force row level security;
create policy secretariat_hold_message_owner on public.crm_secretariat_hold_message_bindings to current_user using(true) with check(true);
revoke all on public.crm_secretariat_hold_message_bindings from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if exists(select 1 from pg_class c cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   where c.oid='public.crm_secretariat_hold_message_bindings'::regclass and a.grantee<>c.relowner)
 then raise exception 'SECRETARIAT_MESSAGE_BINDING_ACL_DENIED';end if;
end $acl$;
-- Trigger only. The caller cannot supply a grant or convert an existing booking.
create function public.crm_secretariat_mark_hold_on_insert() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $body$
declare b public.crm_secretariat_hold_message_bindings;
begin
 if tg_relid<>'public.booking_reservations'::regclass or tg_op<>'INSERT' or tg_when<>'BEFORE' or tg_level<>'ROW'
   or new.secretariat_message_policy is distinct from 'ordinary'
   or new.secretariat_message_grant_id is not null or new.secretariat_message_recipient_digest is not null then
   raise exception 'SECRETARIAT_MESSAGE_BINDING_UNAVAILABLE' using errcode='42501';
 end if;
 select * into b from public.crm_secretariat_hold_message_bindings where core_key=new.idempotency_key for share;
 if not found then return new;end if;
 if (new.state,new.provider,new.kind,new.workspace_id,new.organizer_id,new.connection_id,new.connection_revision,
     new.calendar_id,new.title,new.starts_at,new.ends_at)
    is distinct from ('held','microsoft','teams',b.workspace_id,b.organizer_id,b.connection_id,b.connection_revision,
     b.calendar_id,b.title,b.starts_at,b.ends_at)
   or encode(public.digest(convert_to(new.recipient_email,'UTF8'),'sha256'),'hex') is distinct from b.recipient_digest
   or b.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_MESSAGE_BINDING_MISMATCH' using errcode='42501';end if;
 new.secretariat_message_policy:='outlook_only';
 new.secretariat_message_grant_id:=b.grant_id;
 new.secretariat_message_recipient_digest:=b.recipient_digest;
 return new;
end $body$;
revoke all on function public.crm_secretariat_mark_hold_on_insert() from public,novalure_app,novalure_tenant_app;

-- Staged. Install after the private hold binding and its trigger function.
-- Release still requires qualification of the complete hold/confirmation path.
do $guard$
begin
  if current_user <> session_user or to_regclass('public.booking_reservations') is null
    or to_regclass('public.booking_message_jobs') is null
    or to_regclass('public.crm_secretariat_booking_pilot_grants') is null
  then raise exception 'SECRETARIAT_MESSAGE_INSTALLER_REQUIRED' using errcode='42501'; end if;
  if not exists (
    select 1 from pg_proc f join pg_class b on b.oid=to_regclass('public.crm_secretariat_hold_message_bindings')
    where f.oid=to_regprocedure('public.crm_secretariat_mark_hold_on_insert()')
      and f.proowner=to_regrole('crm_website_sales_metadata_owner') and b.relowner=f.proowner
      and b.relrowsecurity and b.relforcerowsecurity and f.prosecdef and f.prorettype='trigger'::regtype
      and f.proconfig=array['search_path=pg_catalog, public']
      and encode(public.digest(convert_to(replace(f.prosrc,chr(13)||chr(10),chr(10)),'UTF8'),'sha256'),'hex')='39d6d4c19c10402f0ce5fa09debedd580496839f5fa3c0835c4ac13878db1281'
      and not exists(select 1 from aclexplode(coalesce(b.relacl,acldefault('r',b.relowner))) a where a.grantee<>b.relowner)
  ) or exists(select 1 from pg_class c where c.oid in ('public.booking_reservations'::regclass,'public.booking_message_jobs'::regclass)
    and (c.relowner<>current_user::regrole or not c.relrowsecurity or not c.relforcerowsecurity)) then
    raise exception 'SECRETARIAT_MESSAGE_POLICY_NOT_QUALIFIED' using errcode='42501';
  end if;
end $guard$;

alter table public.booking_reservations
  add column secretariat_message_policy text not null default 'ordinary',
  add column secretariat_message_grant_id uuid references public.crm_secretariat_booking_pilot_grants(id),
  add column secretariat_message_recipient_digest text,
  add constraint secretariat_message_one_booking_per_grant unique(secretariat_message_grant_id),
  add constraint secretariat_message_binding_shape check (
    (secretariat_message_policy='ordinary' and secretariat_message_grant_id is null and secretariat_message_recipient_digest is null)
    or (secretariat_message_policy='outlook_only' and secretariat_message_grant_id is not null
      and secretariat_message_recipient_digest is not null and secretariat_message_recipient_digest ~ '^[a-f0-9]{64}$')
  );

-- The insert trigger derives the binding from the claimed hold's private key.
-- Updates cannot reclassify an existing reservation.
create function public.secretariat_message_binding_inactive() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
begin
  if tg_op='DELETE' then
    if old.secretariat_message_policy<>'ordinary' then raise exception 'SECRETARIAT_MESSAGE_BINDING_IMMUTABLE' using errcode='42501'; end if;
    return old;
  end if;
  if (new.secretariat_message_policy,new.secretariat_message_grant_id,new.secretariat_message_recipient_digest)
      is distinct from (old.secretariat_message_policy,old.secretariat_message_grant_id,old.secretariat_message_recipient_digest)
  then raise exception 'SECRETARIAT_MESSAGE_BINDING_UNAVAILABLE' using errcode='42501'; end if;
  if old.secretariat_message_policy='outlook_only' and
    (new.workspace_id,new.organizer_id,new.provider,new.kind,new.connection_id,new.calendar_id,new.recipient_email,new.idempotency_key)
    is distinct from
    (old.workspace_id,old.organizer_id,old.provider,old.kind,old.connection_id,old.calendar_id,old.recipient_email,old.idempotency_key)
  then raise exception 'SECRETARIAT_MESSAGE_BINDING_IMMUTABLE' using errcode='42501'; end if;
  return new;
end $fn$;
create trigger secretariat_message_binding_inactive before update or delete on public.booking_reservations
  for each row execute function public.secretariat_message_binding_inactive();
create trigger secretariat_message_mark_hold before insert on public.booking_reservations
  for each row execute function public.crm_secretariat_mark_hold_on_insert();
revoke all on function public.secretariat_message_binding_inactive() from public,novalure_app,novalure_tenant_app;

-- Defense for old application revisions: do not create or claim a CRM job
-- for a restricted booking. A future writer must take the same booking lock
-- as the worker and reject preexisting jobs/in-flight sends before binding.
create function public.secretariat_message_job_guard() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
declare policy text;
begin
  if tg_op='UPDATE' and new.status not in ('planned','sending') then return new; end if;
  select secretariat_message_policy into policy from public.booking_reservations
    where id=new.booking_id and workspace_id=new.workspace_id and organizer_id=new.organizer_id for share;
  if not found or policy<>'ordinary' then
    raise exception 'SECRETARIAT_MESSAGE_JOB_DENIED' using errcode='42501';
  end if;
  return new;
end $fn$;
create trigger secretariat_message_job_guard before insert or update of status on public.booking_message_jobs
  for each row execute function public.secretariat_message_job_guard();
revoke all on function public.secretariat_message_job_guard() from public,novalure_app,novalure_tenant_app;

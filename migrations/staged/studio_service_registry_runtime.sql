-- UNAPPLIED. Existing Sales metadata owner, same external transaction/lease.
-- No Core/P1 registry, generic service-principal CHECK or business permission change.
do $guard$ begin
  if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
    or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or not exists(select 1 from pg_class where oid='public.crm_studio_source_grants'::regclass and relowner=current_user::regrole)
    or to_regprocedure('public.crm_studio_service_actor_matches(uuid,uuid,uuid,boolean)') is null
  then raise exception 'STUDIO_SERVICE_METADATA_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create table public.crm_studio_service_principals(
  id uuid primary key,identity_id text not null check(identity_id='EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY'),
  workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'),actor_user_id uuid not null,
  issuer text not null check(issuer='https://oidc.vercel.com/novalure'),audience text not null check(audience='urn:novalure:crm:production'),
  project_id text not null check(project_id='prj_8bbjKnQ5XDr52YYPRYtvqtoSj71I'),owner_id text not null check(owner_id='team_sjD78IkSicXJK6TAOR1JC7Wv'),
  subject text not null check(subject='owner:novalure:project:evelyn:environment:production'),environment text not null check(environment='production'),
  authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200),
  not_before timestamptz not null default clock_timestamp(),expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
  revoked_at timestamptz,disabled boolean not null default false,kill_switch_active boolean not null default false,
  foreign key(workspace_id,actor_user_id) references public.workspace_users(workspace_id,id)
);
create unique index crm_studio_service_one_active_identity on public.crm_studio_service_principals(identity_id) where revoked_at is null;
create table public.crm_studio_service_delegations(
  id uuid primary key,workload_id uuid not null references public.crm_studio_service_principals(id),
  workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'),actor_user_id uuid not null,
  project_id uuid not null check(project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'),
  form_id uuid not null check(form_id='0f98b9fd-d300-4a34-a14c-54a1a61b2415'),
  scopes text[] not null check(cardinality(scopes)>0 and array_position(scopes,null) is null
    and scopes<@array['crm.studio.source.read','crm.studio.intake.confirm','crm.studio.followup.task']::text[]),
  delegation_public_key text not null check(delegation_public_key~'^[A-Za-z0-9_-]{59}$'
    and octet_length(decode(rpad(translate(delegation_public_key,'-_','+/'),60,'='),'base64'))=44
    and left(encode(decode(rpad(translate(delegation_public_key,'-_','+/'),60,'='),'base64'),'hex'),24)='302a300506032b6570032100'),
  receiver_project text not null check(receiver_project='prj_R32Okl6AHijTohvuKmryuTLjWMsk'),
  receiver_deployment_id text not null check(receiver_deployment_id~'^dpl_[A-Za-z0-9]+$'),receiver_revision text not null check(receiver_revision~'^[a-f0-9]{40}$'),
  effect_authority_class text not null check(effect_authority_class in('STUDIO_READ','A1_HOST','A1_RECOVERY')),
  check((effect_authority_class='STUDIO_READ' and scopes<@array['crm.studio.source.read','crm.studio.intake.confirm']::text[]
      and(cardinality(scopes)=1 or(cardinality(scopes)=2 and scopes@>array['crm.studio.source.read','crm.studio.intake.confirm']::text[])))
    or(effect_authority_class='A1_HOST' and cardinality(scopes)=2 and scopes@>array['crm.studio.intake.confirm','crm.studio.followup.task']::text[])
    or(effect_authority_class='A1_RECOVERY' and scopes=array['crm.studio.intake.confirm']::text[])),
  authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200),
  not_before timestamptz not null default clock_timestamp(),expires_at timestamptz not null check(isfinite(expires_at) and expires_at>not_before),
  revoked_at timestamptz,disabled boolean not null default false,
  unique(workload_id,id),foreign key(workspace_id,actor_user_id) references public.workspace_users(workspace_id,id)
);
create table public.crm_studio_service_nonces(
  grant_id uuid not null references public.crm_studio_service_delegations(id),nonce uuid not null,
  workspace_id uuid not null,actor_user_id uuid not null,request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),
  expires_at timestamptz not null check(isfinite(expires_at)),created_at timestamptz not null default clock_timestamp(),primary key(grant_id,nonce)
);
create table public.crm_studio_service_events(
  id uuid primary key default gen_random_uuid(),grant_id uuid not null,nonce uuid not null,
  workspace_id uuid not null,actor_user_id uuid not null,
  action text not null check(action in('crm.studio.source.read','crm.studio.intake.confirm','crm.studio.followup.task')),
  request_hash text not null check(request_hash~'^[a-f0-9]{64}$'),audit_reference uuid not null,
  outcome text not null check(outcome in('SUCCESS','NOT_FOUND','REJECTED')),created_at timestamptz not null default clock_timestamp(),
  unique(grant_id,nonce,action),foreign key(grant_id,nonce) references public.crm_studio_service_nonces(grant_id,nonce)
);
do $policies$ declare t text; begin
  foreach t in array array['crm_studio_service_principals','crm_studio_service_delegations','crm_studio_service_nonces','crm_studio_service_events'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('alter table public.%I force row level security',t);
    execute format('create policy studio_service_owner on public.%I to crm_website_sales_metadata_owner using(true) with check(true)',t);
    execute format('revoke all on public.%I from public,novalure_app,novalure_tenant_app',t);
  end loop;
end $policies$;
create function public.crm_guard_studio_service_registration() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'revoked_at'-'disabled'-'kill_switch_active') is distinct from(to_jsonb(old)-'revoked_at'-'disabled'-'kill_switch_active')
    or(old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at)
    or(old.disabled and not new.disabled)
  then raise exception 'STUDIO_SERVICE_REGISTRATION_IMMUTABLE' using errcode='42501';end if;
  if tg_table_name='crm_studio_service_principals' then
    if old.kill_switch_active and not new.kill_switch_active
    then raise exception 'STUDIO_SERVICE_KILL_IMMUTABLE' using errcode='42501';end if;
  end if;
  if old.revoked_at is null and new.revoked_at is not null then new.revoked_at:=clock_timestamp();end if;
  return new;
end $fn$;
create trigger crm_studio_service_principal_immutable before update or delete on public.crm_studio_service_principals
  for each row execute function public.crm_guard_studio_service_registration();
create trigger crm_studio_service_delegation_immutable before update or delete on public.crm_studio_service_delegations
  for each row execute function public.crm_guard_studio_service_registration();
create function public.crm_keep_studio_service_metadata() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin raise exception 'STUDIO_SERVICE_METADATA_APPEND_ONLY' using errcode='42501';end $fn$;
create trigger crm_studio_service_principal_no_truncate before truncate on public.crm_studio_service_principals for each statement execute function public.crm_keep_studio_service_metadata();
create trigger crm_studio_service_delegation_no_truncate before truncate on public.crm_studio_service_delegations for each statement execute function public.crm_keep_studio_service_metadata();
create trigger crm_studio_service_nonce_immutable before update or delete or truncate on public.crm_studio_service_nonces for each statement execute function public.crm_keep_studio_service_metadata();
create trigger crm_studio_service_event_immutable before update or delete or truncate on public.crm_studio_service_events for each statement execute function public.crm_keep_studio_service_metadata();
create function public.crm_bind_studio_service_delegation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $fn$
declare p public.crm_studio_service_principals;
begin
  if current_setting('transaction_isolation') is distinct from 'read committed'
  then raise exception 'STUDIO_SERVICE_READ_COMMITTED_REQUIRED' using errcode='25001';end if;
  select * into p from public.crm_studio_service_principals where id=new.workload_id for share;
  if not found or p.workspace_id is distinct from new.workspace_id or p.actor_user_id is distinct from new.actor_user_id
    or p.revoked_at is not null or p.disabled or p.kill_switch_active or p.not_before>clock_timestamp() or p.expires_at<=clock_timestamp()
    or new.expires_at>p.expires_at
    or not public.crm_studio_service_actor_matches(new.workspace_id,new.actor_user_id,new.project_id,true)
  then raise exception 'STUDIO_SERVICE_DELEGATION_BINDING_DENIED' using errcode='42501';end if;
  -- Keep the key's class across principal rotation and historical revocation.
  perform pg_advisory_xact_lock(hashtextextended('studio-service-spki:'||new.delegation_public_key,0));
  if exists(select 1 from public.crm_studio_service_delegations d
    where d.delegation_public_key=new.delegation_public_key and d.effect_authority_class is distinct from new.effect_authority_class)
  then raise exception 'STUDIO_SERVICE_KEY_CLASS_REUSE_DENIED' using errcode='42501';end if;
  return new;
end $fn$;
create trigger crm_studio_service_delegation_binding before insert on public.crm_studio_service_delegations
  for each row execute function public.crm_bind_studio_service_delegation();
create function public.crm_authenticate_studio_service_workload(p_issuer text,p_audience text,p_project text,p_owner text,p_subject text,p_workspace uuid,p_environment text)
returns table(id uuid,workspace_id uuid,actor_user_id uuid,identity_id text)
language sql volatile security definer set search_path=pg_catalog,public as $fn$
  select p.id,p.workspace_id,p.actor_user_id,p.identity_id from public.crm_studio_service_principals p
  where session_user='novalure_app' and p.issuer=p_issuer and p.audience=p_audience and p.project_id=p_project and p.owner_id=p_owner
    and p.subject=p_subject and p.workspace_id=p_workspace and p.environment=p_environment
    and p.revoked_at is null and not p.disabled and not p.kill_switch_active and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp()
    and public.crm_studio_service_actor_matches(p.workspace_id,p.actor_user_id,'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid,false)
$fn$;
create function public.crm_read_studio_service_delegation(p_principal uuid,p_grant uuid,p_deployment text,p_revision text)
returns setof public.crm_studio_service_delegations
language sql volatile security definer set search_path=pg_catalog,public as $fn$
  select d.* from public.crm_studio_service_delegations d join public.crm_studio_service_principals p on p.id=d.workload_id
  where session_user='novalure_app' and d.id=p_grant and p.id=p_principal and d.workspace_id=p.workspace_id and d.actor_user_id=p.actor_user_id
    and d.receiver_deployment_id=p_deployment and d.receiver_revision=p_revision
    and p.revoked_at is null and not p.disabled and not p.kill_switch_active and p.not_before<=clock_timestamp() and p.expires_at>clock_timestamp()
    and d.revoked_at is null and not d.disabled and d.not_before<=clock_timestamp() and d.expires_at>clock_timestamp()
    and public.crm_studio_service_actor_matches(d.workspace_id,d.actor_user_id,d.project_id,false)
$fn$;
create function public.crm_lock_studio_service_delegation(p_principal uuid,p_grant uuid,p_deployment text,p_revision text)
returns setof public.crm_studio_service_delegations
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare d public.crm_studio_service_delegations;
begin
  if session_user<>'novalure_app' or p_principal is null or p_grant is null or p_deployment is null or p_revision is null then return;end if;
  select g.* into d from public.crm_studio_service_delegations g join public.crm_studio_service_principals p on p.id=g.workload_id
    where g.id=p_grant and p.id=p_principal for share of g,p;
  if not found or not public.crm_studio_service_actor_matches(d.workspace_id,d.actor_user_id,d.project_id,true) then return;end if;
  return query select * from public.crm_read_studio_service_delegation(p_principal,p_grant,p_deployment,p_revision);
end $fn$;
alter table public.crm_studio_source_grants add column principal_kind text not null default 'CORE_LEGACY'
  check(principal_kind in('CORE_LEGACY','STUDIO_SERVICE'));
alter table public.crm_studio_source_grants add column studio_delegation_id uuid;
alter table public.crm_studio_source_grants add constraint studio_source_principal_kind check(
  (principal_kind='CORE_LEGACY' and studio_delegation_id is null) or(principal_kind='STUDIO_SERVICE' and studio_delegation_id is not null));
alter table public.crm_studio_source_grants add constraint studio_source_delegation_fk foreign key(workload_id,studio_delegation_id)
  references public.crm_studio_service_delegations(workload_id,id);
create function public.crm_bind_studio_service_source_grant() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $fn$
declare d public.crm_studio_service_delegations; p public.crm_studio_service_principals;
begin
  if new.principal_kind='CORE_LEGACY' then return new;end if;
  select * into d from public.crm_studio_service_delegations where id=new.studio_delegation_id and workload_id=new.workload_id for share;
  if not found then raise exception 'STUDIO_SERVICE_SOURCE_BINDING_DENIED' using errcode='42501';end if;
  select * into p from public.crm_studio_service_principals where id=d.workload_id for share;
  if not found or d.effect_authority_class is distinct from 'STUDIO_READ' or not('crm.studio.source.read'=any(d.scopes))
    or p.revoked_at is not null or p.disabled or p.kill_switch_active or p.not_before>clock_timestamp() or p.expires_at<=clock_timestamp()
    or new.workspace_id is distinct from d.workspace_id
    or new.crm_project_id is distinct from d.project_id or new.receiver_project is distinct from d.receiver_project
    or new.deployment_id is distinct from d.receiver_deployment_id or new.revision is distinct from d.receiver_revision
    or new.expires_at>d.expires_at or d.revoked_at is not null or d.disabled or d.not_before>clock_timestamp() or d.expires_at<=clock_timestamp()
    or not public.crm_studio_service_actor_matches(d.workspace_id,d.actor_user_id,d.project_id,true)
  then raise exception 'STUDIO_SERVICE_SOURCE_BINDING_DENIED' using errcode='42501';end if;
  return new;
end $fn$;
create trigger crm_studio_service_source_binding before insert on public.crm_studio_source_grants
  for each row execute function public.crm_bind_studio_service_source_grant();
create function public.crm_studio_service_source_grant_matches(p_principal uuid,p_grant uuid,p_source uuid,p_deployment text,p_revision text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $fn$
  select session_user='novalure_app' and exists(select 1 from public.crm_studio_source_grants s
    join public.crm_read_studio_service_delegation(p_principal,p_grant,p_deployment,p_revision) d on d.id=s.studio_delegation_id
    where s.id=p_source and s.principal_kind='STUDIO_SERVICE' and s.workload_id=p_principal and s.studio_delegation_id=p_grant
      and s.workspace_id=d.workspace_id and s.crm_project_id=d.project_id and s.deployment_id=p_deployment and s.revision=p_revision
      and s.revoked_at is null and s.expires_at>clock_timestamp() and d.effect_authority_class='STUDIO_READ' and 'crm.studio.source.read'=any(d.scopes))
$fn$;
-- Effect and SOURCE-read delegations may differ, but must share this exact current principal/receiver.
create function public.crm_studio_service_source_grant_matches(p_principal uuid,p_source uuid,p_deployment text,p_revision text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $fn$
  select session_user='novalure_app' and exists(select 1 from public.crm_studio_source_grants s
    where s.id=p_source and s.workload_id=p_principal and s.principal_kind='STUDIO_SERVICE'
      and public.crm_studio_service_source_grant_matches(p_principal,s.studio_delegation_id,p_source,p_deployment,p_revision))
$fn$;
-- The effect path also locks the SOURCE grant's own delegation, even when it
-- differs from the signed effect delegation. The immutable pointer is reread
-- under the Source row lock after acquiring Principal/Delegation/Purpose locks.
create function public.crm_lock_studio_service_source_grant(p_principal uuid,p_source uuid,p_deployment text,p_revision text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare source_delegation uuid; d public.crm_studio_service_delegations;
begin
  if session_user<>'novalure_app' or p_principal is null or p_source is null or p_deployment is null or p_revision is null then return false;end if;
  select s.studio_delegation_id into source_delegation from public.crm_studio_source_grants s
    where s.id=p_source and s.workload_id=p_principal and s.principal_kind='STUDIO_SERVICE';
  if not found or source_delegation is null then return false;end if;
  select * into d from public.crm_lock_studio_service_delegation(p_principal,source_delegation,p_deployment,p_revision);
  if not found or d.effect_authority_class is distinct from 'STUDIO_READ' or not('crm.studio.source.read'=any(d.scopes)) then return false;end if;
  perform s.id from public.crm_studio_source_grants s where s.id=p_source and s.workload_id=p_principal
    and s.principal_kind='STUDIO_SERVICE' and s.studio_delegation_id=d.id and s.workspace_id=d.workspace_id
    and s.crm_project_id=d.project_id and s.receiver_project=d.receiver_project and s.deployment_id=p_deployment and s.revision=p_revision
    and s.revoked_at is null and s.expires_at>clock_timestamp() for share;
  if not found then return false;end if;
  return public.crm_studio_service_source_grant_matches(p_principal,p_source,p_deployment,p_revision);
end $fn$;
create function public.crm_record_studio_service_nonce(p_grant uuid,p_nonce uuid,p_requesthash text,p_expires bigint)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare d public.crm_studio_service_delegations; checked public.crm_studio_service_delegations; inserted boolean;
begin
  if session_user<>'novalure_app' or p_grant is null or p_nonce is null or p_requesthash is null or p_requesthash!~'^[a-f0-9]{64}$'
    or p_expires is null or p_expires<=floor(extract(epoch from clock_timestamp())) or p_expires>floor(extract(epoch from clock_timestamp()))+300 then return false;end if;
  select * into d from public.crm_studio_service_delegations where id=p_grant;
  if not found then return false;end if;
  select * into checked from public.crm_lock_studio_service_delegation(d.workload_id,d.id,d.receiver_deployment_id,d.receiver_revision);
  if not found or checked.actor_user_id is distinct from nullif(current_setting('app.actor_id',true),'')::uuid
    or checked.workspace_id is distinct from nullif(current_setting('app.tenant_id',true),'')::uuid then return false;end if;
  insert into public.crm_studio_service_nonces(grant_id,nonce,workspace_id,actor_user_id,request_hash,expires_at)
    values(checked.id,p_nonce,checked.workspace_id,checked.actor_user_id,p_requesthash,least(to_timestamp(p_expires::double precision),checked.expires_at))
    on conflict(grant_id,nonce) do nothing returning true into inserted;
  return coalesce(inserted,false);
end $fn$;
create function public.crm_record_studio_service_event(p_grant uuid,p_nonce uuid,p_action text,p_requesthash text,p_audit uuid,p_outcome text)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare d public.crm_studio_service_delegations;
begin
  if session_user<>'novalure_app' or p_audit is null or p_outcome is null or p_outcome not in('SUCCESS','NOT_FOUND','REJECTED') then return false;end if;
  select * into d from public.crm_studio_service_delegations where id=p_grant;
  if not found then return false;end if;
  select * into d from public.crm_lock_studio_service_delegation(d.workload_id,d.id,d.receiver_deployment_id,d.receiver_revision);
  if not found or p_action is null or not(p_action=any(d.scopes))
    or d.actor_user_id is distinct from nullif(current_setting('app.actor_id',true),'')::uuid
    or d.workspace_id is distinct from nullif(current_setting('app.tenant_id',true),'')::uuid
    or not exists(select 1 from public.crm_studio_service_nonces n where n.grant_id=p_grant and n.nonce=p_nonce
      and n.workspace_id=d.workspace_id and n.actor_user_id=d.actor_user_id and n.request_hash=p_requesthash and n.expires_at>clock_timestamp()) then return false;end if;
  insert into public.crm_studio_service_events(grant_id,nonce,workspace_id,actor_user_id,action,request_hash,audit_reference,outcome)
    values(p_grant,p_nonce,d.workspace_id,d.actor_user_id,p_action,p_requesthash,p_audit,p_outcome);
  return true;
end $fn$;
revoke all on function public.crm_guard_studio_service_registration(),public.crm_keep_studio_service_metadata(),public.crm_bind_studio_service_delegation(),
  public.crm_bind_studio_service_source_grant() from public,novalure_app,novalure_tenant_app;
revoke all on function public.crm_authenticate_studio_service_workload(text,text,text,text,text,uuid,text),
  public.crm_read_studio_service_delegation(uuid,uuid,text,text),public.crm_lock_studio_service_delegation(uuid,uuid,text,text),
  public.crm_studio_service_source_grant_matches(uuid,uuid,uuid,text,text),public.crm_studio_service_source_grant_matches(uuid,uuid,text,text),
  public.crm_lock_studio_service_source_grant(uuid,uuid,text,text),
  public.crm_record_studio_service_nonce(uuid,uuid,text,bigint),public.crm_record_studio_service_event(uuid,uuid,text,text,uuid,text) from public,novalure_app;
grant execute on function public.crm_authenticate_studio_service_workload(text,text,text,text,text,uuid,text),
  public.crm_read_studio_service_delegation(uuid,uuid,text,text),public.crm_lock_studio_service_delegation(uuid,uuid,text,text),
  public.crm_studio_service_source_grant_matches(uuid,uuid,uuid,text,text),public.crm_studio_service_source_grant_matches(uuid,uuid,text,text),
  public.crm_lock_studio_service_source_grant(uuid,uuid,text,text),
  public.crm_record_studio_service_nonce(uuid,uuid,text,bigint),public.crm_record_studio_service_event(uuid,uuid,text,text,uuid,text) to novalure_tenant_app;

-- UNAPPLIED. Second stage as the EXISTING protected Sales metadata owner.
-- Requires studio_owner_test_proof.sql then evelyn_studio_source_prepare.sql.
-- No seed, activation, credential, grant, new role or original-owner change.
set local lock_timeout='5s';
do $guard$
begin
  if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
    or not exists(select 1 from pg_roles where rolname=current_user
      and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or not exists(select 1 from pg_attribute where attrelid='public.studio_enquiry_transfers'::regclass
      and attname='owner_test_verification' and not attisdropped and atttypid='jsonb'::regtype)
    or to_regprocedure('public.crm_authenticate_autonomous_workload(text,text,text,text,text,uuid,text)') is null
  then raise exception 'STUDIO_SOURCE_METADATA_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create sequence public.crm_studio_source_seq as bigint cache 1;
create function public.crm_studio_source_sequence() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $body$
begin
  if tg_op='INSERT' then
    if new.state<>'reserved' or new.source_seq is not null then
      raise exception 'STUDIO_SOURCE_RESERVATION_REQUIRED' using errcode='42501';end if;
  elsif new.source_seq is distinct from old.source_seq then
    raise exception 'STUDIO_SOURCE_SEQUENCE_IMMUTABLE' using errcode='42501';
  elsif old.state='reserved' and new.state='accepted' then
    perform pg_advisory_xact_lock(hashtextextended('studio-enquiry-media-quota:'||new.workspace_id::text,0));
    new.source_seq:=nextval('public.crm_studio_source_seq'::regclass);
    insert into public.crm_studio_source_receipts(workspace_id,operation_id,revision,payload_hash,lead_id,submission_id,
      accepted_at,source_seq,synthetic_test,owner_test_verification)
    values(new.workspace_id,new.operation_id,new.revision,new.payload_hash,new.lead_id,new.submission_id,
      new.accepted_at,new.source_seq,(new.snapshot_text::jsonb->>'syntheticTest')::boolean,new.owner_test_verification);
  end if;
  return new;
end $body$;
create table public.crm_studio_source_receipts(
  workspace_id uuid not null,operation_id uuid not null,revision integer not null check(revision>0),
  payload_hash text not null check(payload_hash~'^[a-f0-9]{64}$'),lead_id uuid not null,submission_id uuid not null,
  accepted_at timestamptz not null,source_seq bigint not null unique check(source_seq>0),
  synthetic_test boolean not null,owner_test_verification jsonb,
  primary key(workspace_id,operation_id)
);
create table public.crm_studio_source_activation(
  singleton boolean primary key default true check(singleton),
  profile text not null check(profile='production'),
  database_project text not null,database_branch text not null,
  starts_after bigint not null check(starts_after>=0),activated_at timestamptz not null,
  cursor_key bytea not null check(octet_length(cursor_key)=32)
);
create table public.crm_studio_source_grants(
  id uuid primary key,profile text not null check(profile='production'),workload_id uuid not null,
  workspace_id uuid not null check(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'),
  crm_project_id uuid not null check(crm_project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'),
  receiver_project text not null check(receiver_project='prj_R32Okl6AHijTohvuKmryuTLjWMsk'),
  deployment_id text not null check(deployment_id~'^dpl_[A-Za-z0-9]+$'),revision text not null check(revision~'^[a-f0-9]{40}$'),
  credential_hash text not null unique check(credential_hash~'^[a-f0-9]{64}$'),
  authority_reference text not null check(length(btrim(authority_reference)) between 1 and 200),
  expires_at timestamptz not null check(isfinite(expires_at)),revoked_at timestamptz,
  owner_test_operation_id uuid,owner_test_revision integer,owner_test_payload_hash text,owner_test_expires_at timestamptz,
  check((owner_test_operation_id is null and owner_test_revision is null and owner_test_payload_hash is null and owner_test_expires_at is null)
    or(owner_test_operation_id is not null and owner_test_revision is not null and owner_test_revision>0
      and owner_test_payload_hash is not null and owner_test_payload_hash~'^[a-f0-9]{64}$'
      and owner_test_expires_at is not null and isfinite(owner_test_expires_at) and owner_test_expires_at<=expires_at))
);
do $policies$
declare t text;
begin
  foreach t in array array['crm_studio_source_activation','crm_studio_source_grants','crm_studio_source_receipts'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('alter table public.%I force row level security',t);
    execute format('create policy studio_source_owner on public.%I to crm_website_sales_metadata_owner using(true) with check(true)',t);
    execute format('revoke all on public.%I from public,novalure_app,novalure_tenant_app',t);
  end loop;
end $policies$;
create function public.crm_studio_source_activate() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $body$
begin
  if tg_op<>'INSERT' then raise exception 'STUDIO_SOURCE_ACTIVATION_IMMUTABLE' using errcode='42501';end if;
  new.database_project:=current_setting('neon.project_id',true);new.database_branch:=current_setting('neon.branch_id',true);
  if current_database()<>'neondb' or new.profile<>'production'
    or new.database_project is distinct from 'misty-cloud-70835427'
    or new.database_branch is distinct from 'br-spring-night-alyu48yp'
  then raise exception 'STUDIO_SOURCE_ACTIVATION_TARGET' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended('studio-enquiry-media-quota:8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101',0));
  select case when is_called then last_value else 0 end into new.starts_after from public.crm_studio_source_seq;
  new.activated_at:=clock_timestamp();new.cursor_key:=public.gen_random_bytes(32);return new;
end $body$;
create trigger crm_studio_source_activate before insert or update or delete on public.crm_studio_source_activation
  for each row execute function public.crm_studio_source_activate();
create trigger crm_studio_source_keep_activation before truncate on public.crm_studio_source_activation
  for each statement execute function public.crm_studio_source_activate();
create function public.crm_studio_source_revoke() returns trigger
language plpgsql set search_path=pg_catalog as $body$
begin
  if tg_op<>'UPDATE' or old.revoked_at is not null or new.revoked_at is null
    or(to_jsonb(new)-'revoked_at') is distinct from(to_jsonb(old)-'revoked_at')
  then raise exception 'STUDIO_SOURCE_GRANT_IMMUTABLE' using errcode='42501';end if;
  new.revoked_at:=clock_timestamp();return new;
end $body$;
create trigger crm_studio_source_revoke before update or delete on public.crm_studio_source_grants
  for each row execute function public.crm_studio_source_revoke();
create trigger crm_studio_source_keep_grants before truncate on public.crm_studio_source_grants
  for each statement execute function public.crm_studio_source_revoke();
-- Receipt updates/deletes/truncation have no legitimate SOURCE operation.
create function public.crm_studio_source_keep_receipt() returns trigger
language plpgsql set search_path=pg_catalog as $body$
begin raise exception 'STUDIO_SOURCE_RECEIPT_IMMUTABLE' using errcode='42501';end $body$;
create trigger crm_studio_source_keep_receipts before update or delete on public.crm_studio_source_receipts
  for each row execute function public.crm_studio_source_keep_receipt();
create trigger crm_studio_source_no_receipt_truncate before truncate on public.crm_studio_source_receipts
  for each statement execute function public.crm_studio_source_keep_receipt();

create function public.crm_studio_source_position(p_profile text,p_workload uuid,p_deployment text,p_revision text,
  p_credential_hash text,p_cursor text,p_last bigint default null)
returns table(grant_id uuid,after_seq bigint,next_cursor text)
language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
declare a public.crm_studio_source_activation;g public.crm_studio_source_grants;position bigint;prefix text;tag text;
begin
  if p_profile<>'production' or session_user<>'novalure_app' or current_database()<>'neondb'
    or current_setting('app.tenant_id',true) is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
    or current_setting('app.actor_id',true) is distinct from '6122a6da-e7f4-47fa-bc55-e296bb01af62'
    or current_setting('transaction_read_only')<>'on' then return;end if;
  select * into a from public.crm_studio_source_activation where profile=p_profile
    and database_project=current_setting('neon.project_id',true) and database_branch=current_setting('neon.branch_id',true);
  if not found then return;end if;
  select * into g from public.crm_studio_source_grants where profile=p_profile and workload_id=p_workload
    and deployment_id=p_deployment and revision=p_revision and credential_hash=p_credential_hash
    and revoked_at is null and expires_at>clock_timestamp();
  if not found then return;end if;
  prefix:='studio-source-v1:'||p_workload::text||':'||g.id::text||':';position:=a.starts_after;
  if p_cursor is not null then
    if p_cursor!~'^(0|[1-9][0-9]{0,18})\.[a-f0-9]{64}$' then return;end if;
    begin position:=split_part(p_cursor,'.',1)::bigint;exception when numeric_value_out_of_range then return;end;
    tag:=encode(public.hmac(convert_to(prefix||position::text,'UTF8'),a.cursor_key,'sha256'),'hex');
    if position<a.starts_after or tag<>split_part(p_cursor,'.',2) then return;end if;
  end if;
  if p_last is not null and p_last<=position then return;end if;
  return query select g.id,position,case when p_last is not null then p_last::text||'.'||
    encode(public.hmac(convert_to(prefix||p_last::text,'UTF8'),a.cursor_key,'sha256'),'hex') end;
end $body$;

-- Read-only attestation of the one original admitted Owner-Test. The stored
-- ingress proof is not an issuer approval and never authorizes an effect.
create function public.crm_studio_source_owner_test_proof(p_workload uuid,p_grant uuid,p_operation uuid,p_revision integer,
  p_payload_hash text,p_lead uuid,p_submission uuid,p_accepted_at timestamptz) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
declare g public.crm_studio_source_grants;t record;v jsonb;boundary bigint;now_ms bigint;
begin
  if session_user<>'novalure_app' or current_setting('app.tenant_id',true) is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
    or nullif(current_setting('app.actor_id',true),'') is null then return null;end if;
  select starts_after into boundary from public.crm_studio_source_activation where profile='production'
    and database_project=current_setting('neon.project_id',true) and database_branch=current_setting('neon.branch_id',true);
  if not found then return null;end if;
  select * into g from public.crm_studio_source_grants where id=p_grant and workload_id=p_workload and profile='production'
    and revoked_at is null and expires_at>clock_timestamp() and owner_test_expires_at>clock_timestamp()
    and owner_test_operation_id=p_operation and owner_test_revision=p_revision and owner_test_payload_hash=p_payload_hash;
  if not found then return null;end if;
  select accepted_at,owner_test_verification into t from public.crm_studio_source_receipts
    where workspace_id=g.workspace_id and operation_id=p_operation and revision=p_revision and payload_hash=p_payload_hash
      and lead_id=p_lead and submission_id=p_submission and source_seq>boundary and synthetic_test
      and date_trunc('milliseconds',accepted_at)=p_accepted_at;
  if not found or t.owner_test_verification is null then return null;end if;
  v:=t.owner_test_verification;now_ms:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if(v->>'verifiedAtMs')::bigint<floor(extract(epoch from t.accepted_at)*1000)::bigint
    or(v->>'verifiedAtMs')::bigint>now_ms then return null;end if;
  return jsonb_build_object('operationId',p_operation,'revision',p_revision,'payloadHash',p_payload_hash,
    'workspaceId',g.workspace_id,'crmProjectId',g.crm_project_id,'formId','0f98b9fd-d300-4a34-a14c-54a1a61b2415',
    'leadId',p_lead,'submissionId',p_submission,'acceptedAt',to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'sourceGrantId',g.id,'proofId',v->>'proofId','status','VERIFIED_ACTIVE','authorityReference',v->>'authorityReference',
    'verifiedAtMs',(v->>'verifiedAtMs')::bigint,'expiresAtMs',least(
      floor(extract(epoch from g.owner_test_expires_at)*1000)::bigint,floor(extract(epoch from g.expires_at)*1000)::bigint));
end $body$;

create function public.crm_studio_source_candidates(p_workload uuid,p_grant uuid,p_after bigint,p_limit integer)
returns table(operation_id uuid,revision integer,payload_hash text,workspace_id uuid,lead_id uuid,submission_id uuid,
  accepted_at timestamptz,source_seq bigint,synthetic_test boolean)
language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
declare g public.crm_studio_source_grants;boundary bigint;
begin
  if p_limit is null or p_limit<1 or p_limit>26 or p_after is null or p_after<0
    or session_user<>'novalure_app' or current_setting('transaction_read_only')<>'on'
    or current_setting('app.tenant_id',true) is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
    or current_setting('app.actor_id',true) is distinct from '6122a6da-e7f4-47fa-bc55-e296bb01af62' then return;end if;
  select a.starts_after into boundary from public.crm_studio_source_activation a where a.profile='production'
    and a.database_project=current_setting('neon.project_id',true) and a.database_branch=current_setting('neon.branch_id',true);
  if not found or p_after<boundary then return;end if;
  select * into g from public.crm_studio_source_grants where id=p_grant and workload_id=p_workload
    and revoked_at is null and expires_at>clock_timestamp();
  if not found then return;end if;
  return query select r.operation_id,r.revision,r.payload_hash,r.workspace_id,r.lead_id,r.submission_id,r.accepted_at,r.source_seq,r.synthetic_test
    from public.crm_studio_source_receipts r where r.workspace_id=g.workspace_id and r.source_seq>p_after
      and((g.owner_test_operation_id is null and not r.synthetic_test)
        or public.crm_studio_source_owner_test_proof(p_workload,p_grant,r.operation_id,r.revision,
        r.payload_hash,r.lead_id,r.submission_id,date_trunc('milliseconds',r.accepted_at)) is not null)
    order by r.source_seq limit p_limit;
end $body$;

create function public.crm_studio_source_transfer_matches(p_workload uuid,p_grant uuid,p_workspace uuid,p_project uuid,
  p_operation uuid,p_revision integer,p_payload_hash text,p_lead uuid,p_submission uuid,p_deployment text,p_receiver_revision text,
  p_submission_mode text,p_accepted_at timestamptz default null)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
declare g public.crm_studio_source_grants;t record;boundary bigint;
begin
  if p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
    or p_project is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    or p_workspace is distinct from nullif(current_setting('app.tenant_id',true),'')::uuid
    or nullif(current_setting('app.actor_id',true),'') is null or session_user<>'novalure_app' then return false;end if;
  select starts_after into boundary from public.crm_studio_source_activation where profile='production'
    and database_project=current_setting('neon.project_id',true) and database_branch=current_setting('neon.branch_id',true);
  if not found then return false;end if;
  select * into g from public.crm_studio_source_grants where id=p_grant and workload_id=p_workload and profile='production'
    and workspace_id=p_workspace and crm_project_id=p_project and deployment_id=p_deployment and revision=p_receiver_revision
    and revoked_at is null for share;
  if not found or g.expires_at<=clock_timestamp() then return false;end if;
  select synthetic_test,accepted_at into t from public.crm_studio_source_receipts where workspace_id=p_workspace
    and operation_id=p_operation and revision=p_revision and payload_hash=p_payload_hash and lead_id=p_lead and submission_id=p_submission
    and source_seq>boundary
    and p_accepted_at is not null and date_trunc('milliseconds',accepted_at)=p_accepted_at;
  if not found then return false;end if;
  return(g.owner_test_operation_id is null and p_submission_mode='live' and not t.synthetic_test) or
    (p_submission_mode='test' and public.crm_studio_source_owner_test_proof(p_workload,p_grant,p_operation,p_revision,p_payload_hash,p_lead,p_submission,
      date_trunc('milliseconds',t.accepted_at)) is not null);
end $body$;
revoke all on sequence public.crm_studio_source_seq from public,novalure_app,novalure_tenant_app;
revoke all on function public.crm_studio_source_activate(),public.crm_studio_source_revoke(),public.crm_studio_source_sequence(),
  public.crm_studio_source_keep_receipt()
  from public,novalure_app,novalure_tenant_app;
revoke all on function public.crm_studio_source_position(text,uuid,text,text,text,text,bigint),
  public.crm_studio_source_candidates(uuid,uuid,bigint,integer),
  public.crm_studio_source_owner_test_proof(uuid,uuid,uuid,integer,text,uuid,uuid,timestamptz),
  public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamptz) from public,novalure_app;
grant execute on function public.crm_studio_source_position(text,uuid,text,text,text,text,bigint),
  public.crm_studio_source_candidates(uuid,uuid,bigint,integer),
  public.crm_studio_source_owner_test_proof(uuid,uuid,uuid,integer,text,uuid,uuid,timestamptz),
  public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamptz) to novalure_tenant_app;
-- Only the original table owner can attach the trigger in the final stage.
do $trigger_lease$
declare original_owner name;
begin
  select pg_get_userbyid(relowner) into strict original_owner from pg_class where oid='public.studio_enquiry_transfers'::regclass;
  execute format('grant execute on function public.crm_studio_source_sequence() to %I',original_owner);
end $trigger_lease$;

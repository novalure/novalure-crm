-- INACTIVE. DBA only, one transaction after bd_sales_service_pair.sql.
-- Requires a separately approved, dedicated NOLOGIN owner. No role creation,
-- membership, LOGIN, BYPASSRLS, table ownership or runtime SET path here.
-- DBA must exclude inherited/public privileges, SET/ADMIN paths and other
-- objects of this owner and validate effective RLS before allowing execution.
-- As DBA, prepare only the following column ACLs for that owner.
do $guard$
begin
  if not exists (select from pg_catalog.pg_roles where rolname='bd_sales_mandate_lock_owner'
      and not (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
    or exists (select from pg_catalog.pg_auth_members where member='bd_sales_mandate_lock_owner'::regrole)
    or pg_has_role('novalure_tenant_app','bd_sales_mandate_lock_owner','MEMBER')
    or pg_has_role('novalure_app','bd_sales_mandate_lock_owner','MEMBER')
  then raise exception 'unqualified mandate lock owner'; end if;
end $guard$;

-- Only for independently attested, isolated DBA administration. ADMIN can
-- delegate: absence of SET/INHERIT alone is not an authorization boundary.
-- bd_sales.dba_oid must be supplied by the protected installation host.
create table bd_sales_private.lock_admin_pin (
  singleton boolean primary key default true check(singleton),
  edge oid not null, dba oid not null, lock_owner oid not null
);
revoke all on bd_sales_private.lock_admin_pin from public,bd_sales_mandate_lock_owner;
grant select on bd_sales_private.lock_admin_pin to bd_sales_mandate_lock_owner;
do $admin$
declare binding pg_auth_members%rowtype;
begin
  select * into strict binding from pg_catalog.pg_auth_members
    where roleid='bd_sales_mandate_lock_owner'::regrole;
  if current_user<>session_user or current_user<>'neondb_owner'
     or binding.member is distinct from current_setting('bd_sales.dba_oid',true)::oid
     or binding.member<>session_user::regrole::oid or binding.grantor<>10
     or not binding.admin_option or binding.set_option or binding.inherit_option
     or exists(select from pg_auth_members where roleid=binding.member)
     or not exists(select from pg_roles where oid=binding.member and rolcreaterole and not rolsuper)
  then raise exception 'unattested mandate administrator'; end if;
  insert into bd_sales_private.lock_admin_pin(edge,dba,lock_owner)
    values(binding.oid,binding.member,binding.roleid);
end $admin$;

-- Installation administrator owns this private, non-business allowlist.
-- Refuse pre-existing grants so the inverse cannot remove earlier rights.
create table bd_sales_private.lock_profile_pin (
  relation oid primary key, columns_allowed text[] not null, using_expression text
);
revoke all on bd_sales_private.lock_profile_pin from public,bd_sales_mandate_lock_owner;
insert into bd_sales_private.lock_profile_pin(relation,columns_allowed) values
  ('public.auth_sessions'::regclass,'{id,workspace_id,workspace_user_id,auth_identity_id,mfa_verified_at,revoked_at,expires_at}'),
  ('public.auth_identities'::regclass,'{id,identity_purpose,credential_state,disabled_at}'),
  ('public.workspace_users'::regclass,'{id,workspace_id,auth_identity_id,role,status}'),
  ('public.crm_command_receipts'::regclass,'{id,workspace_id,project_id,actor_user_id,operation,response,audit_reference,correlation_id,data_classification,data_purpose,request_hash}'),
  ('public.audit_logs'::regclass,'{id,workspace_id,project_id,actor_user_id,action,entity_type,after}'),
  ('public.workspaces'::regclass,'{id,operating_model}'),
  ('public.projects'::regclass,'{id,workspace_id,status,division,data_classification,data_purpose}');
do $baseline$
declare actor oid := 'bd_sales_mandate_lock_owner'::regrole;
begin
  if exists(select from bd_sales_private.lock_profile_pin where
    has_any_column_privilege(actor,relation,'SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege(actor,relation,'DELETE,TRUNCATE,TRIGGER'))
  then raise exception 'preexisting lock access'; end if;
end $baseline$;
grant select on bd_sales_private.lock_profile_pin to bd_sales_mandate_lock_owner;

grant select(id,workspace_id,workspace_user_id,auth_identity_id,mfa_verified_at,revoked_at,expires_at),update(id)
  on public.auth_sessions to bd_sales_mandate_lock_owner;
grant select(id,identity_purpose,credential_state,disabled_at),update(id)
  on public.auth_identities to bd_sales_mandate_lock_owner;
grant select(id,workspace_id,auth_identity_id,role,status),update(id)
  on public.workspace_users to bd_sales_mandate_lock_owner;
grant select(id,workspace_id,project_id,actor_user_id,operation,response,audit_reference,correlation_id,
  data_classification,data_purpose,request_hash),update(id)
  on public.crm_command_receipts to bd_sales_mandate_lock_owner;
grant select(id,workspace_id,project_id,actor_user_id,action,entity_type,after),update(id)
  on public.audit_logs to bd_sales_mandate_lock_owner;
grant select(id,operating_model),update(id) on public.workspaces to bd_sales_mandate_lock_owner;
grant select(id,workspace_id,status,division,data_classification,data_purpose),update(id)
  on public.projects to bd_sales_mandate_lock_owner;

-- UPDATE(id) is a real column privilege. Require an effective restrictive
-- write barrier even if another permissive UPDATE policy applies.
-- Do not enable/disable RLS globally. Scope the permissive row path to this pair.
-- Misty 2a204ed0. Four shared identity tables have no RLS. Never change
-- their global policies. Only the three static, scoped functions can exercise
-- these privileges. Deny real updates even if they affect zero rows.
-- Install as the table administrator, not the lock owner. No dynamic runtime SQL.
create function bd_sales_private.reject_lock_update() returns trigger
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $deny$
begin
  if current_user::regrole::oid=tg_argv[0]::oid then
    raise exception 'BD_SALES_LOCK_WRITE_DENIED';
  end if;
  return null;
end $deny$;
revoke all on function bd_sales_private.reject_lock_update() from public;
do $install$
declare rel text;
begin
  foreach rel in array array['auth_sessions','auth_identities','workspace_users','workspaces'] loop
    execute format('create trigger bd_pair_no_update before update on public.%I
      for each statement execute function bd_sales_private.reject_lock_update(%L)',
      rel,'bd_sales_mandate_lock_owner'::regrole::oid::text);
    execute format('alter table public.%I enable always trigger bd_pair_no_update',rel);
  end loop;
end $install$;

create policy bd_pair_lock on public.crm_command_receipts for all to bd_sales_mandate_lock_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and operation='bd_sales.pair.authorize') with check(false);
create policy bd_pair_lock on public.audit_logs for all to bd_sales_mandate_lock_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    and action='bd_sales.pair.authorize') with check(false);
create policy bd_pair_lock on public.projects for all to bd_sales_mandate_lock_owner
  using(workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2') with check(false);

do $barrier$
declare rel text; predicate text; old_path text := pg_catalog.current_setting('search_path');
begin
  perform pg_catalog.set_config('search_path','pg_catalog,pg_temp',true);
  foreach rel in array array['crm_command_receipts','audit_logs','projects'] loop
    -- Copy the exact scoped USING expression as a restrictive upper bound.
    -- Absence of RLS is a stop, never enable it on shared tables here.
    select pg_catalog.pg_get_expr(p.polqual,c.oid) into strict predicate
      from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid=p.polrelid
      where c.oid=format('public.%I',rel)::regclass and c.relrowsecurity and c.relforcerowsecurity
        and c.relowner<>'bd_sales_mandate_lock_owner'::regrole
        and p.polname='bd_pair_lock' and p.polpermissive;
    update bd_sales_private.lock_profile_pin set using_expression=predicate
      where relation=format('public.%I',rel)::regclass;
    execute format('create policy bd_pair_lock_limit on public.%I as restrictive for all
      to bd_sales_mandate_lock_owner using (%s) with check(false)',rel,predicate);
  end loop;
  perform pg_catalog.set_config('search_path',old_path,true);
end $barrier$;

-- DBA supplies schema USAGE and transaction-only creation rights, removed before commit.
grant bd_sales_mandate_lock_owner to neondb_owner with set true, inherit false, admin false granted by neondb_owner;
set local role bd_sales_mandate_lock_owner;
-- The installer must remove temporary role memberships and schema CREATE
-- before commit. No role, even a non-inheriting login, may SET to this owner.
create function bd_sales_private.require_lock_profile() returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $profile$
declare actor oid := current_user::regrole::oid; rel text; tab oid;
begin
  if actor <> 'bd_sales_mandate_lock_owner'::regrole or
     not exists(select from pg_roles where oid=actor and not
       (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreaterole or rolcreatedb or rolreplication))
     or has_table_privilege(actor,'bd_sales_private.lock_admin_pin','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
     or has_any_column_privilege(actor,'bd_sales_private.lock_admin_pin','INSERT,UPDATE')
     or not exists(select from bd_sales_private.lock_admin_pin pin
       join pg_auth_members m on m.oid=pin.edge and m.member=pin.dba and m.roleid=pin.lock_owner
       join pg_roles d on d.oid=pin.dba
       where pin.lock_owner=actor and d.rolname='neondb_owner' and d.rolcreaterole and not d.rolsuper
         and m.grantor=10 and m.admin_option and not m.set_option and not m.inherit_option
         and not exists(select from pg_auth_members x where x.member=actor or x.roleid=pin.dba
           or (x.roleid=actor and x.oid<>pin.edge)))
     or has_table_privilege(actor,'bd_sales_private.lock_profile_pin','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
     or has_any_column_privilege(actor,'bd_sales_private.lock_profile_pin','INSERT,UPDATE')
     or has_schema_privilege(actor,'public','CREATE')
     or has_schema_privilege(actor,'bd_sales_private','CREATE')
  then raise exception 'unavailable mandate owner'; end if;
  foreach rel in array array['auth_sessions','auth_identities','workspace_users','workspaces',
                              'projects','crm_command_receipts','audit_logs'] loop
    tab := ('public.'||rel)::regclass;
    if not exists(select from pg_class where oid=tab and relowner<>actor and relkind='r')
      or has_table_privilege(actor,tab,'SELECT,INSERT,DELETE,TRUNCATE,TRIGGER,UPDATE')
      or not has_column_privilege(actor,tab,'id','UPDATE')
      or not exists(select from bd_sales_private.lock_profile_pin pin where pin.relation=tab
        and pin.columns_allowed=array(select attname::text from pg_attribute
          where attrelid=tab and attnum>0 and not attisdropped and has_column_privilege(actor,tab,attnum,'SELECT')
          order by array_position(pin.columns_allowed,attname::text)))

      or has_any_column_privilege(actor,tab,'INSERT')
      or exists(select from pg_attribute where attrelid=tab and attnum>0 and not attisdropped
                and attname<>'id' and has_column_privilege(actor,tab,attnum,'UPDATE'))
    then raise exception 'unexpected mandate privileges'; end if;
    if rel in ('projects','crm_command_receipts','audit_logs') then
      if not row_security_active(tab) or not exists(select from pg_class where oid=tab and relforcerowsecurity)
         or not exists(select from pg_policy where polrelid=tab and polname='bd_pair_lock_limit'
           and not polpermissive and polroles=array[actor] and polcmd='*'
           and pg_get_expr(polwithcheck,tab)='false'
           and pg_get_expr(polqual,tab)=(select using_expression from bd_sales_private.lock_profile_pin where relation=tab))
      then raise exception 'inactive mandate policy'; end if;
    elsif exists(select from pg_class where oid=tab and relrowsecurity) or not exists(
      select from pg_trigger where tgrelid=tab and tgname='bd_pair_no_update' and not tgisinternal
        and tgenabled='A' and tgtype=18 and tgqual is null and tgattr::text='' and tgnargs=1
        and tgargs=convert_to(actor::text,'UTF8')||decode('00','hex')
        and tgfoid='bd_sales_private.reject_lock_update()'::regprocedure)
    then raise exception 'inactive mandate write guard'; end if;
  end loop;
end $profile$;
revoke all on function bd_sales_private.require_lock_profile() from public;

-- Only the isolated pair definer can invoke this fixed owner check.
-- Return still needs a current MFA session even if the project is inactive.
create function bd_sales_private.lock_pair_session(p_session uuid,p_action text,p_reference uuid,p_digest text)
returns timestamptz language plpgsql volatile security definer
set search_path=pg_catalog,pg_temp set row_security=on as $pairlock$
declare session_end timestamptz;
begin
  perform bd_sales_private.require_lock_profile();
  if p_action is null or p_action not in ('PROVISION','RETURN')
    or current_setting('app.tenant_id')::uuid is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
    or current_setting('transaction_isolation')<>'read committed'
  then raise exception 'BD_SALES_OPERATOR';end if;
  if p_action='PROVISION' then
    if p_session is not null then raise exception 'BD_SALES_NO_SESSION_INPUT';end if;
    select s.id into strict p_session from public.crm_command_receipts r
      join public.auth_sessions s on s.workspace_id=r.workspace_id and s.workspace_user_id=r.actor_user_id
        and encode(sha256(convert_to(s.id::text,'UTF8')),'hex')=r.response->>'sessionDigest'
      where r.id=p_reference and r.actor_user_id=current_setting('app.actor_id')::uuid
        and r.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
        and r.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
        and r.operation='bd_sales.pair.authorize' and r.response->>'originalDigest'=p_digest
      for share of s,r;
  end if;
  select s.expires_at into strict session_end
    from public.auth_sessions s join public.workspace_users u on u.id=s.workspace_user_id
      and u.workspace_id=s.workspace_id and u.auth_identity_id=s.auth_identity_id
    join public.auth_identities i on i.id=u.auth_identity_id
    join public.workspaces w on w.id=u.workspace_id
    where s.id=p_session and s.workspace_id=current_setting('app.tenant_id')::uuid and u.id=current_setting('app.actor_id')::uuid
      and u.role='owner' and u.status='active' and w.operating_model='novalure_internal'
      and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null
      and s.revoked_at is null and s.mfa_verified_at<=clock_timestamp() and s.expires_at>clock_timestamp()
    for share of s,u,i,w;
  if p_action='PROVISION' then
    perform 1 from public.crm_command_receipts r where r.id=p_reference
      and r.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
      and r.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
      and r.actor_user_id=current_setting('app.actor_id')::uuid
      and r.operation='bd_sales.pair.authorize' and r.response->>'originalDigest'=p_digest
      and r.response->>'sessionDigest'=encode(sha256(convert_to(p_session::text,'UTF8')),'hex') for share;
    if not found then raise exception 'BD_SALES_OWNER_SESSION';end if;
    perform 1 from public.projects where workspace_id=current_setting('app.tenant_id')::uuid and id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
      and status='Aktiv' and division='REAL_ESTATE_GROWTH' and data_classification='NOVALURE_INTERNAL'
      and data_purpose='crm_sales' for share;
    if not found then raise exception 'BD_SALES_TARGET';end if;
  end if;
  perform bd_sales_private.require_lock_profile();
  if session_end is null or session_end<=clock_timestamp() then raise exception 'BD_SALES_OWNER_EXPIRED';end if;
  return session_end;
end $pairlock$;
revoke all on function bd_sales_private.lock_pair_session(uuid,text,uuid,text) from public;
grant execute on function bd_sales_private.lock_pair_session(uuid,text,uuid,text) to bd_sales_pair_owner;

create function public.bd_sales_lock_owner_session(p_session uuid,p_identity uuid,p_until timestamptz)
returns timestamptz language plpgsql volatile security definer set search_path=pg_catalog,pg_temp set row_security=on as $fn$
declare valid_to timestamptz;
begin
  perform bd_sales_private.require_lock_profile();
  select s.expires_at into strict valid_to
    from public.auth_sessions s
    join public.auth_identities i on i.id=s.auth_identity_id
    join public.workspace_users u on u.auth_identity_id=i.id and u.id=s.workspace_user_id and u.workspace_id=s.workspace_id
    join public.workspaces w on w.id=u.workspace_id
    join public.projects p on p.workspace_id=w.id and p.id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
    where s.id=p_session and i.id=p_identity and w.id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
      and w.id=nullif(current_setting('app.tenant_id',true),'')::uuid and w.operating_model='novalure_internal'
      and u.id=nullif(current_setting('app.actor_id',true),'')::uuid and u.role='owner' and u.status='active'
      and s.revoked_at is null and s.mfa_verified_at<=clock_timestamp()
      and i.credential_state='active' and i.disabled_at is null and i.identity_purpose='human'
      and p.status='Aktiv' and p.division='REAL_ESTATE_GROWTH'
      and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'
    for share of s,u,i,w,p;
  if (isfinite(p_until) and p_until<=valid_to and p_until>clock_timestamp()) is not true then raise exception 'invalid mandate time'; end if;
  perform bd_sales_private.require_lock_profile();
  if p_until<=clock_timestamp() then raise exception 'expired mandate'; end if;
  return clock_timestamp();
end $fn$;
revoke all on function public.bd_sales_lock_owner_session(uuid,uuid,timestamptz) from public;
grant execute on function public.bd_sales_lock_owner_session(uuid,uuid,timestamptz) to novalure_tenant_app;

create function bd_sales_private.lock_original(p_ref uuid,p_actor uuid,p_until text,p_digest text)
returns table(original text,digest text,audit uuid,correlation uuid,session_digest text)
language plpgsql volatile security definer set search_path=pg_catalog,pg_temp set row_security=on as $fn$
begin
  perform bd_sales_private.require_lock_profile();
  return query
  select r.response->>'original',r.response->>'originalDigest',r.audit_reference,r.correlation_id,r.response->>'sessionDigest'
  from public.crm_command_receipts r
  join public.audit_logs a on a.id=r.audit_reference and a.workspace_id=r.workspace_id
    and a.project_id=r.project_id and a.actor_user_id=r.actor_user_id and a.action=r.operation
  join public.auth_sessions s on s.workspace_id=r.workspace_id and s.workspace_user_id=r.actor_user_id
    and encode(sha256(convert_to(s.id::text,'UTF8')),'hex')=r.response->>'sessionDigest'
  join public.workspace_users u on u.id=s.workspace_user_id and u.workspace_id=s.workspace_id
    and u.auth_identity_id=s.auth_identity_id and u.role='owner' and u.status='active'
  join public.auth_identities i on i.id=u.auth_identity_id and i.identity_purpose='human'
    and i.credential_state='active' and i.disabled_at is null
  join public.workspaces w on w.id=u.workspace_id and w.operating_model='novalure_internal'
  join public.projects p on p.workspace_id=w.id and p.id=r.project_id and p.status='Aktiv'
    and p.division='REAL_ESTATE_GROWTH' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'
  where r.id=p_ref and r.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
    and r.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2' and r.actor_user_id=p_actor
    and r.operation='bd_sales.pair.authorize' and r.data_classification='NOVALURE_INTERNAL'
    and r.data_purpose='crm_sales' and a.entity_type='crm_command'
    and a.after->>'commandId'=r.id::text and a.after->>'requestHash'=r.request_hash
    and a.after->>'correlationId'=r.correlation_id::text and a.after->'actor'->>'actorType'='HUMAN'
    and a.after->'actor'->>'userId'=r.actor_user_id::text
    and s.mfa_verified_at<=clock_timestamp() and s.revoked_at is null
    and s.expires_at>=p_until::timestamptz and p_until::timestamptz>clock_timestamp()
    and r.response->>'validUntil'=p_until and r.response->>'originalDigest'=p_digest
    and encode(sha256(convert_to(r.response->>'original','UTF8')),'hex')=p_digest
    and a.after->>'purpose'='crm_sales' and a.after->>'dataClassification'='NOVALURE_INTERNAL'
  for share of r,a,s,u,i,w,p;
  -- RETURN QUERY buffers rows until function exit. Discard them on expiry.
  if not found then raise exception 'unavailable mandate'; end if;
  perform bd_sales_private.require_lock_profile();
  if (isfinite(p_until::timestamptz) and p_until::timestamptz>clock_timestamp()) is not true then
    raise exception 'unavailable or expired mandate';
  end if;
end;
$fn$;
revoke all on function bd_sales_private.lock_original(uuid,uuid,text,text) from public,novalure_tenant_app,novalure_app;
do $acl$
begin
  if exists (
    select from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) e
    where p.oid in ('bd_sales_private.lock_pair_session(uuid,text,uuid,text)'::regprocedure,
                    'public.bd_sales_lock_owner_session(uuid,uuid,timestamptz)'::regprocedure,
                    'bd_sales_private.lock_original(uuid,uuid,text,text)'::regprocedure,
                    'bd_sales_private.require_lock_profile()'::regprocedure,
                    'bd_sales_private.reject_lock_update()'::regprocedure)
      and e.grantee<>p.proowner and not (
        p.oid='bd_sales_private.lock_pair_session(uuid,text,uuid,text)'::regprocedure
        and e.grantee='bd_sales_pair_owner'::regrole and not e.is_grantable) and not (
        p.oid='public.bd_sales_lock_owner_session(uuid,uuid,timestamptz)'::regprocedure
        and e.grantee='novalure_tenant_app'::regrole and not e.is_grantable)
  ) then raise exception 'unexpected mandate function privilege'; end if;
end $acl$;
reset role;
revoke bd_sales_mandate_lock_owner from neondb_owner granted by neondb_owner restrict;
do $restored$
begin
  if not exists(select from bd_sales_private.lock_admin_pin p join pg_auth_members m
    on m.oid=p.edge and m.roleid=p.lock_owner and m.member=p.dba
    where m.admin_option and not m.set_option and not m.inherit_option and m.grantor=10
      and p.dba=session_user::regrole::oid and not exists(select from pg_auth_members x
        where x.roleid=m.roleid and x.oid<>m.oid))
  then raise exception 'mandate admin lease drift'; end if;
end $restored$;
-- No registrar EXECUTE here. DBA must attest the independent mandate registrar,
-- restrict default ACLs, verify no app access to lock_original and no inherited
-- membership of the lock owner. No SET path may remain for any runtime role.

-- DBA-owned inverse guard. No business rows. Preserve the digest separately
-- in the protected release record before commit. Later ACL changes require
-- reconciliation rather than an automatic downgrade.
create view bd_sales_private.lock_install_state as
with items as (
  select 'relation' kind,c.oid id,jsonb_build_array(c.relname,c.relowner,c.relacl,
    c.relrowsecurity,c.relforcerowsecurity,
    (select jsonb_agg(jsonb_build_array(attnum,attname,atttypid,attacl) order by attnum)
       from pg_catalog.pg_attribute where attrelid=c.oid and attnum>0 and not attisdropped)) item
  from pg_catalog.pg_class c where c.oid in (select relation from bd_sales_private.lock_profile_pin)
    or c.oid='bd_sales_private.lock_profile_pin'::regclass
  union all
  select 'trigger',oid,jsonb_build_array(tgrelid,tgenabled,tgfoid,pg_catalog.pg_get_triggerdef(oid))
    from pg_catalog.pg_trigger where tgname='bd_pair_no_update'
      and tgrelid in (select relation from bd_sales_private.lock_profile_pin)
  union all
  select 'policy',oid,to_jsonb(p) from pg_catalog.pg_policy p
    where polname in ('bd_pair_lock','bd_pair_lock_limit')
      and polrelid in (select relation from bd_sales_private.lock_profile_pin)
  union all
  select 'function',oid,jsonb_build_array(proowner,proacl,pg_catalog.pg_get_functiondef(oid))
    from pg_catalog.pg_proc where oid in ('public.bd_sales_lock_owner_session(uuid,uuid,timestamptz)'::regprocedure,
      'bd_sales_private.lock_original(uuid,uuid,text,text)'::regprocedure,
      'bd_sales_private.reject_lock_update()'::regprocedure,'bd_sales_private.require_lock_profile()'::regprocedure)
  union all
  select 'identity',r.installed_oid,to_jsonb(r) from bd_sales_private.identity_restore r
  union all
  select 'pair_trigger',t.oid,jsonb_build_array(t.tgrelid,t.tgfoid,t.tgenabled,pg_get_triggerdef(t.oid))
    from pg_trigger t where t.tgfoid='bd_sales_private.guard_pair()'::regprocedure
  union all
  select 'private_object',c.oid,jsonb_build_array(c.relname,c.relowner,c.relacl,c.relrowsecurity)
    from pg_class c where c.relnamespace='bd_sales_private'::regnamespace and c.relkind='r'
  union all
  select 'private_function',f.oid,jsonb_build_array(f.proowner,f.proacl,pg_get_functiondef(f.oid))
    from pg_proc f where f.pronamespace='bd_sales_private'::regnamespace and f.prokind='f'
  union all
  select 'metadata',c.oid,jsonb_build_array(c.relowner,c.relrowsecurity,c.relforcerowsecurity,coalesce(c.relacl,acldefault('r',c.relowner)),
    (select jsonb_agg(jsonb_build_array(attnum,attname,attacl) order by attnum)
       from pg_attribute where attrelid=c.oid and attnum>0 and not attisdropped),
    (select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p where polrelid=c.oid))
  from pg_class c where c.oid in ('public.crm_autonomous_workloads'::regclass,
    'public.crm_autonomous_access_grants'::regclass,'public.project_pipeline_permissions'::regclass)
  union all
  select 'metadata_edge',m.oid,to_jsonb(m) from pg_auth_members m
    where m.roleid=to_regrole('crm_autonomous_metadata_owner')
  union all
  select 'admin',p.edge,to_jsonb(p)||to_jsonb(m) from bd_sales_private.lock_admin_pin p
    join pg_auth_members m on p.edge=m.oid
  union all
  select 'pin',relation,to_jsonb(p) from bd_sales_private.lock_profile_pin p
)
select encode(sha256(convert_to(jsonb_agg(jsonb_build_array(kind,id,item) order by kind collate "C",id)::text,
  'UTF8')),'hex') as digest from items;
revoke all on bd_sales_private.lock_install_state from public;
-- Capture under the same search path as the inverse.
set local search_path=pg_catalog,pg_temp;
select digest as bd_sales_install_digest from bd_sales_private.lock_install_state;

-- DRAFT ONLY. No runtime EXECUTE or change to existing policy/function owners.
-- Protected host authority and provider fence are not established here.
do $guard$
declare meta oid:=to_regrole('crm_website_sales_metadata_owner'); t text; p record;
begin
 if current_user<>session_user or meta is null or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=meta)
   or exists(select 1 from pg_auth_members where roleid=meta and member<>current_user::regrole)
   or exists(select 1 from pg_database where datname=current_database() and datdba=meta)
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER') or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or not has_schema_privilege(current_user,'public','CREATE') then
   raise exception 'SECRETARIAT_HOLD_RIGHTS_OWNER_REQUIRED' using errcode='42501';end if;
 foreach t in array array['booking_channel_sessions','booking_channel_operations','booking_reservations','booking_channel_rate_buckets'] loop
   if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
   then raise exception 'SECRETARIAT_HOLD_TABLE_PROFILE_DENIED' using errcode='42501';end if;
   if has_table_privilege(meta,'public.'||t,'DELETE,TRUNCATE,TRIGGER') then
     raise exception 'SECRETARIAT_HOLD_EXISTING_WRITE_DENIED' using errcode='42501';end if;
 end loop;
 foreach t in array array['booking_channel_sessions','booking_channel_operations','booking_reservations'] loop
   if exists(select 1 from pg_policy x where x.polrelid=to_regclass('public.'||t) and x.polcmd in('*','r','w')
     and (0=any(x.polroles) or meta=any(x.polroles))
     and not coalesce((x.polname in('secretariat_pilot_read','secretariat_pilot_lock','secretariat_executor_read','secretariat_executor_lock')
       and x.polroles=ARRAY[meta] and x.polpermissive
       and ((x.polname like '%_read' and x.polcmd='r' and x.polwithcheck is null)
         or (x.polname like '%_lock' and x.polcmd='w' and x.polwithcheck is not null and pg_get_expr(x.polwithcheck,x.polrelid)='false'))),false))
   then raise exception 'SECRETARIAT_HOLD_POLICY_PROFILE_DENIED' using errcode='42501';end if;
   if (select count(*) from pg_policy x where x.polrelid=to_regclass('public.'||t)
      and x.polname in('secretariat_pilot_read','secretariat_pilot_lock','secretariat_executor_read','secretariat_executor_lock')
      and x.polroles=ARRAY[meta] and x.polpermissive)<>4 then
      raise exception 'SECRETARIAT_HOLD_POLICY_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
 for p in select * from (values
   ('booking_channel_sessions','secretariat_pilot_read','85721c919b5747d88690ef577876f1f99ce999b07d0572a079ac78856f454da4'),
   ('booking_channel_sessions','secretariat_pilot_lock','85721c919b5747d88690ef577876f1f99ce999b07d0572a079ac78856f454da4'),
   ('booking_channel_sessions','secretariat_executor_read','aac582f4215efce16970444bafd29e62caddd3e317f70ed7f40510f4511a3e16'),
   ('booking_channel_sessions','secretariat_executor_lock','aac582f4215efce16970444bafd29e62caddd3e317f70ed7f40510f4511a3e16'),
   ('booking_channel_operations','secretariat_pilot_read','1636cc43ab62a1637c4117310050db7724f55b6fa86f0d625a74038c5997c6ef'),
   ('booking_channel_operations','secretariat_pilot_lock','1636cc43ab62a1637c4117310050db7724f55b6fa86f0d625a74038c5997c6ef'),
   ('booking_channel_operations','secretariat_executor_read','11b1947587091609f3d95278d98bac5502d9e640a8e9cbe9ac3d69253a8649e5'),
   ('booking_channel_operations','secretariat_executor_lock','11b1947587091609f3d95278d98bac5502d9e640a8e9cbe9ac3d69253a8649e5'),
   ('booking_reservations','secretariat_pilot_read','921e9aa7e2d34a4fea3d393a39c9ab69f16f2fdae0c130a21aca01d21799a15e'),
   ('booking_reservations','secretariat_pilot_lock','921e9aa7e2d34a4fea3d393a39c9ab69f16f2fdae0c130a21aca01d21799a15e'),
   ('booking_reservations','secretariat_executor_read','fc1386467b68a4bd20c1ca7b47572cae6de7d8f712ff976a4e3d57710f18baf9'),
   ('booking_reservations','secretariat_executor_lock','fc1386467b68a4bd20c1ca7b47572cae6de7d8f712ff976a4e3d57710f18baf9')) v(tbl,nm,digest) loop
   if not exists(select 1 from pg_policy x where x.polrelid=to_regclass('public.'||p.tbl) and x.polname=p.nm
     and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(x.polqual,x.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=p.digest)
   then raise exception 'SECRETARIAT_HOLD_POLICY_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
 if exists(select 1 from pg_attribute a where a.attrelid='public.booking_channel_sessions'::regclass and a.attnum>0 and not a.attisdropped
     and a.attname<>'id' and has_column_privilege(meta,a.attrelid,a.attnum,'UPDATE'))
   or exists(select 1 from pg_attribute a where a.attrelid='public.booking_channel_operations'::regclass and a.attnum>0 and not a.attisdropped
     and (has_column_privilege(meta,a.attrelid,a.attnum,'INSERT') or (a.attname<>'id' and has_column_privilege(meta,a.attrelid,a.attnum,'UPDATE'))))
   or exists(select 1 from pg_policy x where x.polrelid='public.booking_channel_operations'::regclass and x.polcmd in('*','a')
     and (0=any(x.polroles) or meta=any(x.polroles))) then
   raise exception 'SECRETARIAT_HOLD_EXISTING_WRITE_DENIED' using errcode='42501';end if;
 if (select count(*) from pg_policy x where x.polrelid='public.booking_channel_rate_buckets'::regclass
     and (0=any(x.polroles) or meta=any(x.polroles)))<>3 then raise exception 'SECRETARIAT_HOLD_BUDGET_PROFILE_DENIED' using errcode='42501';end if;
 for p in select * from (values
  ('secretariat_issuer_budget_read','r','64c6ec848514427db00f81d3c822190f72904c914981da1e9f681aa986c485af',null::text),
  ('secretariat_issuer_budget_insert','a',null::text,'a7453fcb3ccee15e9f592f5cdce12801f45a7e14ceef2bd021177faa0110e78f'),
  ('secretariat_issuer_budget_update','w','64c6ec848514427db00f81d3c822190f72904c914981da1e9f681aa986c485af','990ba76de93ea016ee704df3a0fb0350043bfe45a05bdca0c6f93b683f489cba')) v(nm,cmd,qhash,chash) loop
  if not exists(select 1 from pg_policy x where x.polrelid='public.booking_channel_rate_buckets'::regclass and x.polname=p.nm and x.polcmd=p.cmd::"char"
    and x.polroles=ARRAY[meta] and x.polpermissive
    and (case when x.polqual is null then null else encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(x.polqual,x.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') end) is not distinct from p.qhash
    and (case when x.polwithcheck is null then null else encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(x.polwithcheck,x.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex') end) is not distinct from p.chash)
  then raise exception 'SECRETARIAT_HOLD_BUDGET_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
 if not exists(select 1 from pg_trigger tg join pg_proc f on f.oid=tg.tgfoid where tg.tgrelid='public.booking_channel_rate_buckets'::regclass
   and tg.tgname='secretariat_issuer_budget_guard' and not tg.tgisinternal and tg.tgenabled='O' and tg.tgtype=19
   and tg.tgqual is null and tg.tgnargs=0 and octet_length(tg.tgargs)=0 and tg.tgattr=''::int2vector
   and tg.tgconstraint=0 and tg.tgoldtable is null and tg.tgnewtable is null
   and f.proowner=current_user::regrole and f.prokind='f' and not f.prosecdef and not f.proleakproof
   and f.provolatile='v' and f.proparallel='u' and f.pronargs=0 and f.prorettype='trigger'::regtype
   and f.prolang=(select oid from pg_language where lanname='plpgsql')
   and f.proconfig=ARRAY['search_path=pg_catalog, public']
   and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee<>f.proowner)
   and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='f2e044b45b50c4d4b658eefed4345062f74933d95b93d85efc72a13bcccb4af3')
 then raise exception 'SECRETARIAT_HOLD_BUDGET_PROFILE_DENIED' using errcode='42501';end if;
 -- Other UPDATE triggers, including statement and AFTER triggers, may alter
 -- values or cause effects under their own identity. Reject unknown ones.
 if exists(select 1 from pg_trigger tg where not tg.tgisinternal and tg.tgenabled<>'D' and (tg.tgtype::integer & 16)=16
   and (tg.tgrelid='public.booking_channel_sessions'::regclass
     or (tg.tgrelid='public.booking_channel_rate_buckets'::regclass and tg.tgname<>'secretariat_issuer_budget_guard'))) then
   raise exception 'SECRETARIAT_HOLD_OTHER_TRIGGER_DENIED' using errcode='42501';end if;
 -- Claim INSERTs must not acquire unreviewed side effects from any enabled
 -- row, statement, constraint, replica or deferred INSERT trigger either.
 if exists(select 1 from pg_trigger tg where not tg.tgisinternal and tg.tgenabled<>'D' and (tg.tgtype::integer & 4)=4
   and tg.tgrelid in('public.booking_channel_operations'::regclass,'public.booking_channel_rate_buckets'::regclass)) then
   raise exception 'SECRETARIAT_HOLD_OTHER_TRIGGER_DENIED' using errcode='42501';end if;
 -- Remaining guards, grants and policies are absent pending qualification.
 raise exception 'SECRETARIAT_HOLD_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;

grant select(ip_hash,request_count,hold_count),update(request_count,hold_count)
 on public.booking_channel_sessions to crm_website_sales_metadata_owner;
grant select(core_key,error_code),insert(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
 on public.booking_channel_operations to crm_website_sales_metadata_owner;
grant select(expires_at) on public.booking_reservations to crm_website_sales_metadata_owner;

-- Protect the pre-existing UPDATE(id) lock privilege when the new permissive
-- UPDATE policy is added. Only a single increment of one counter is allowed.
create function public.crm_secretariat_booking_hold_counter_guard() returns trigger
language plpgsql set search_path=pg_catalog as $fn$
begin
 if current_user='crm_website_sales_metadata_owner' then
  if (to_jsonb(new)-ARRAY['request_count','hold_count']) is distinct from (to_jsonb(old)-ARRAY['request_count','hold_count'])
   or not ((new.request_count=old.request_count+1 and new.hold_count=old.hold_count and new.request_count<=200)
     or (new.hold_count=old.hold_count+1 and new.request_count=old.request_count and new.hold_count<=6)) then
    raise exception 'SECRETARIAT_HOLD_COUNTER_DENIED' using errcode='42501';end if;
 end if;
 return new;
end $fn$;
revoke all on function public.crm_secretariat_booking_hold_counter_guard() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_hold_counter_guard() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
   where f.oid='public.crm_secretariat_booking_hold_counter_guard()'::regprocedure and a.grantee<>f.proowner) then
   raise exception 'SECRETARIAT_HOLD_COUNTER_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_hold_counter_guard before update on public.booking_channel_sessions
 for each row execute function public.crm_secretariat_booking_hold_counter_guard();

-- GUC values narrow this stage but do not authenticate the database caller.
-- Same-transaction nonce existence is required; the protected host must have
-- verified the corresponding OIDC identity and exact signature separately.
do $policies$
declare scope text:=$scope$g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
 and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
 and g.id::text=current_setting('app.secretariat_hold_grant',true)
 and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
 and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp()
 and n.grant_id=g.id and n.decision_hash=d.decision_hash and n.nonce::text=current_setting('app.secretariat_hold_nonce',true)
 and n.transaction_id=pg_current_xact_id() and n.expires_at>clock_timestamp()
 and current_setting('app.secretariat_hold_body_hash',true)~'^[a-f0-9]{64}$'$scope$;
 session_scope text; operation_scope text; budget_scope text;
begin
 session_scope:=format($fmt$exists(select 1 from public.crm_secretariat_booking_pilot_grants g
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id
  join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=g.id
  where %s and b.session_id=booking_channel_sessions.id and booking_channel_sessions.id::text=current_setting('app.secretariat_hold_session',true)
   and booking_channel_sessions.workspace_id=g.workspace_id and booking_channel_sessions.organizer_id=g.organizer_id
   and booking_channel_sessions.publication_id=g.publication_id and booking_channel_sessions.assignment_id=g.appointment_type_id
   and booking_channel_sessions.publication_revision=g.publication_revision and booking_channel_sessions.channel='chat'
   and booking_channel_sessions.revoked_at is null and booking_channel_sessions.expires_at>clock_timestamp())$fmt$,scope);
 execute format('create policy secretariat_hold_session_update on public.booking_channel_sessions for update to crm_website_sales_metadata_owner using(%s) with check(%s)',session_scope,session_scope);
 operation_scope:=format($fmt$action='hold' and state='attempting' and booking_id is null and consent_at is null
  and request_hash=current_setting('app.secretariat_hold_body_hash',true)
  and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
   join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=g.id
   join public.booking_channel_sessions s on s.id=b.session_id
   where %s and booking_channel_operations.session_id=s.id and s.id::text=current_setting('app.secretariat_hold_session',true)
    and booking_channel_operations.workspace_id=g.workspace_id and booking_channel_operations.organizer_id=g.organizer_id
    and booking_channel_operations.client_key=g.hold_key and s.revoked_at is null and s.expires_at>clock_timestamp())$fmt$,scope);
 execute format('create policy secretariat_hold_operation_insert on public.booking_channel_operations for insert to crm_website_sales_metadata_owner with check(%s)',operation_scope);
 budget_scope:=format($fmt$kind='hold' and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id
  join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=g.id
  join public.booking_channel_sessions s on s.id=b.session_id
  where %s and s.id::text=current_setting('app.secretariat_hold_session',true)
   and s.revoked_at is null and s.expires_at>clock_timestamp()
   and booking_channel_rate_buckets.publication_id=g.publication_id and booking_channel_rate_buckets.ip_hash=s.ip_hash)$fmt$,scope);
 execute format('create policy secretariat_hold_budget_read on public.booking_channel_rate_buckets for select to crm_website_sales_metadata_owner using(%s)',budget_scope);
 execute format('create policy secretariat_hold_budget_insert on public.booking_channel_rate_buckets for insert to crm_website_sales_metadata_owner with check((%s) and attempts=1 and window_started_at>=clock_timestamp()-interval ''5 seconds'' and window_started_at<=clock_timestamp())',budget_scope);
 execute format('create policy secretariat_hold_budget_update on public.booking_channel_rate_buckets for update to crm_website_sales_metadata_owner using(%s) with check((%s) and attempts between 1 and 21)',budget_scope,budget_scope);
end $policies$;

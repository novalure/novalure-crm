-- DRAFT ONLY. Original-owner stage for narrowly scoped session issuance.
-- Does not grant runtime EXECUTE or change an existing function/owner. Review
-- the extra trigger and exact privileges on the actual target before any use.
do $guard$
declare meta oid:=to_regrole('crm_website_sales_metadata_owner'); t text;
begin
 if current_user<>session_user or meta is null or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=meta)
   or exists(select 1 from pg_auth_members where roleid=meta and member<>current_user::regrole)
   or exists(select 1 from pg_database where datname=current_database() and datdba=meta)
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER') or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or to_regclass('public.crm_secretariat_booking_session_issuances') is null
 then raise exception 'SECRETARIAT_ISSUER_RIGHTS_OWNER_REQUIRED' using errcode='42501';end if;
 foreach t in array array['booking_publications','booking_channel_rate_buckets','booking_channel_sessions'] loop
   if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole
     and relrowsecurity and relforcerowsecurity) then raise exception 'SECRETARIAT_ISSUER_TABLE_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
 foreach t in array array['booking_publications','booking_channel_rate_buckets'] loop
   if exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||t) and a.attnum>0 and not a.attisdropped
     and (has_column_privilege(meta,a.attrelid,a.attnum,'SELECT') or has_column_privilege(meta,a.attrelid,a.attnum,'INSERT')
       or has_column_privilege(meta,a.attrelid,a.attnum,'UPDATE')))
     or has_table_privilege(meta,'public.'||t,'DELETE,TRUNCATE,TRIGGER')
     or exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||t)
       and (0=any(p.polroles) or meta=any(p.polroles))) then
     raise exception 'SECRETARIAT_ISSUER_PREEXISTING_ACL_OR_POLICY' using errcode='42501';end if;
 end loop;
 if exists(select 1 from pg_attribute a where a.attrelid='public.booking_channel_sessions'::regclass and a.attnum>0 and not a.attisdropped
   and has_column_privilege(meta,a.attrelid,a.attnum,'INSERT'))
   or exists(select 1 from pg_policy p where p.polrelid='public.booking_channel_sessions'::regclass and p.polcmd in('*','a')
     and (0=any(p.polroles) or meta=any(p.polroles))) then
   raise exception 'SECRETARIAT_ISSUER_PREEXISTING_SESSION_INSERT' using errcode='42501';end if;
end $guard$;

grant select(id,workspace_id,enabled,config,revision),update(id) on public.booking_publications to crm_website_sales_metadata_owner;
create policy secretariat_issuer_publication_read on public.booking_publications for select to crm_website_sales_metadata_owner using(
 exists(select 1 from public.crm_secretariat_booking_pilot_grants g join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  where g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
    and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp()
    and g.workspace_id=booking_publications.workspace_id and g.publication_id=booking_publications.id));
create policy secretariat_issuer_publication_lock on public.booking_publications for update to crm_website_sales_metadata_owner using(
 exists(select 1 from public.crm_secretariat_booking_pilot_grants g join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  where g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
    and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp()
    and g.workspace_id=booking_publications.workspace_id and g.publication_id=booking_publications.id)) with check(false);

grant select(publication_id,ip_hash,kind,window_started_at,attempts),insert(publication_id,ip_hash,kind,window_started_at,attempts),
 update(window_started_at,attempts) on public.booking_channel_rate_buckets to crm_website_sales_metadata_owner;
do $budget_policies$
declare scoped text:=$expr$kind='session' and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  where g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
    and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
    and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp() and g.publication_id=booking_channel_rate_buckets.publication_id
    and booking_channel_rate_buckets.ip_hash=current_setting('app.secretariat_verified_ip_hash',true)
    and booking_channel_rate_buckets.ip_hash~'^[a-f0-9]{64}$')$expr$;
begin
 execute format('create policy secretariat_issuer_budget_read on public.booking_channel_rate_buckets for select to crm_website_sales_metadata_owner using(%s)',scoped);
 execute format('create policy secretariat_issuer_budget_insert on public.booking_channel_rate_buckets for insert to crm_website_sales_metadata_owner with check((%s) and attempts=1 and window_started_at>=clock_timestamp()-interval ''5 seconds'' and window_started_at<=clock_timestamp())',scoped);
 execute format('create policy secretariat_issuer_budget_update on public.booking_channel_rate_buckets for update to crm_website_sales_metadata_owner using(%s) with check((%s) and attempts between 1 and 13)',scoped,scoped);
end $budget_policies$;
-- For metadata-owner updates, enforce monotonic budget behavior even though
-- UPDATE on these two columns is required for ON CONFLICT. Other roles retain
-- their previous values and privileges; the trigger does not grant access.
create function public.crm_secretariat_booking_budget_guard() returns trigger
language plpgsql set search_path=pg_catalog,public as $fn$
begin
 if current_user='crm_website_sales_metadata_owner' then
   if new.publication_id is distinct from old.publication_id or new.ip_hash is distinct from old.ip_hash or new.kind is distinct from old.kind then
     raise exception 'SECRETARIAT_ISSUER_BUDGET_DENIED' using errcode='42501';end if;
   if old.window_started_at<clock_timestamp()-interval '1 hour' then
     if new.attempts<>1 or new.window_started_at<clock_timestamp()-interval '5 seconds' or new.window_started_at>clock_timestamp() then
       raise exception 'SECRETARIAT_ISSUER_BUDGET_DENIED' using errcode='42501';end if;
   elsif new.attempts<>old.attempts+1 or new.window_started_at is distinct from old.window_started_at then
     raise exception 'SECRETARIAT_ISSUER_BUDGET_DENIED' using errcode='42501';end if;
 end if;
 return new;
end $fn$;
revoke all on function public.crm_secretariat_booking_budget_guard() from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_booking_budget_guard() from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_booking_budget_guard()'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner) then
   raise exception 'SECRETARIAT_ISSUER_BUDGET_GUARD_ACL_DENIED' using errcode='42501';end if;
end $acl$;
create trigger secretariat_issuer_budget_guard before update on public.booking_channel_rate_buckets
 for each row execute function public.crm_secretariat_booking_budget_guard();

grant insert(id,workspace_id,organizer_id,publication_id,assignment_id,publication_revision,token_hash,ip_hash,origin,channel,language,binding_id,relation,expires_at)
 on public.booking_channel_sessions to crm_website_sales_metadata_owner;
create policy secretariat_issuer_session_insert on public.booking_channel_sessions for insert to crm_website_sales_metadata_owner with check(
 channel='chat' and language='en' and origin='trusted:chat' and request_count=0 and hold_count=0 and revoked_at is null
 and relation->>'operationId'~'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
  join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
  join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id and n.decision_hash=d.decision_hash
  where g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
   and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp() and g.appointment_kind='teams'
   and booking_channel_sessions.workspace_id=g.workspace_id and booking_channel_sessions.organizer_id=g.organizer_id and booking_channel_sessions.publication_id=g.publication_id
   and booking_channel_sessions.publication_revision=g.publication_revision and booking_channel_sessions.assignment_id=g.appointment_type_id and booking_channel_sessions.binding_id=g.id::text
   and booking_channel_sessions.relation=jsonb_build_object('source','secretariat_pilot','sourceId',g.id::text,'operationId',booking_channel_sessions.relation->>'operationId')
   and booking_channel_sessions.ip_hash=current_setting('app.secretariat_verified_ip_hash',true)
   and booking_channel_sessions.ip_hash~'^[a-f0-9]{64}$'
   and booking_channel_sessions.expires_at>clock_timestamp() and booking_channel_sessions.expires_at<=g.expires_at and booking_channel_sessions.expires_at<=clock_timestamp()+interval '30 minutes'
   and n.transaction_id=pg_current_xact_id() and n.expires_at>clock_timestamp()
   and n.request_hash=encode(public.digest(convert_to('{"action":"session","body":{"operationId":"'||(booking_channel_sessions.relation->>'operationId')||'","sessionId":"'||booking_channel_sessions.id::text||'","tokenHash":"'||booking_channel_sessions.token_hash||'"}}','UTF8'),'sha256'),'hex')));
-- No session UPDATE/DELETE, executor membership, or runtime EXECUTE granted.

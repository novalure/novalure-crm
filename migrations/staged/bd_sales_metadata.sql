-- Operator section inside the single installer transaction only, never standalone.
-- Immediately before lines 237-240 of the unmodified service-pair script.
-- The installation transaction has already qualified SET to the private owner.
reset role;
set local search_path=pg_catalog,pg_temp;
do $before$
declare e pg_auth_members%rowtype;
begin
 if session_user<>'neondb_owner' or current_user<>session_user
    or session_user::regrole::oid<>16387 or current_database()<>'neondb'
    or current_setting('neon.project_id')<>'misty-cloud-70835427'
    or current_setting('neon.branch_id')<>'br-spring-night-alyu48yp'
    or 'crm_autonomous_metadata_owner'::regrole::oid<>42266448
    or 'bd_sales_private_owner'::regrole::oid<>42270725
    or 'bd_sales_pair_owner'::regrole::oid<>42270727
    or pg_is_in_recovery() or current_setting('row_security')<>'on'
    or current_setting('bd_sales.install_xid',true) is distinct from pg_current_xact_id()::text
    or not exists(select from pg_proc where oid='bd_sales_private.guard_pair()'::regprocedure
      and prosecdef and proowner=42270725)
    or has_schema_privilege(42266448::oid,'bd_sales_private','USAGE')
    or has_function_privilege(42266448::oid,'bd_sales_private.guard_pair()','EXECUTE')
    or exists(select from pg_roles where oid in (42266448,42270725,42270727)
      and (rolcanlogin or rolbypassrls or rolsuper or rolcreaterole or rolcreatedb))
    or (select count(*) from pg_class where oid in
      ('public.crm_autonomous_workloads'::regclass,'public.crm_autonomous_access_grants'::regclass)
      and relkind='r' and relowner=42266448 and relrowsecurity and relforcerowsecurity)<>2
 then raise exception 'BD395_METADATA_SCOPE'; end if;
 select * into strict e from pg_auth_members where roleid=42266448;
 if e.member<>16387 or e.grantor<>10 or not e.admin_option or e.set_option or e.inherit_option
 then raise exception 'BD395_METADATA_EDGE';end if;
 perform set_config('bd_sales.original_metadata_edge',to_jsonb(e)::text,true);
end $before$;
set local role bd_sales_private_owner;
grant usage on schema bd_sales_private to crm_autonomous_metadata_owner;
grant execute on function bd_sales_private.guard_pair() to crm_autonomous_metadata_owner;
reset role;
grant crm_autonomous_metadata_owner to neondb_owner with set true, inherit false, admin false granted by neondb_owner;
set local role crm_autonomous_metadata_owner;
-- Only inside 799160cf installation. Private pair owner only. begin_read stays inaccessible.
-- The private owner grants metadata owner transient SELECT for policy parsing only.
reset role;
set local role bd_sales_private_owner;
do $before$
begin
 if has_any_column_privilege('crm_autonomous_metadata_owner','bd_sales_private.actor_pair','SELECT')
    or current_setting('bd_sales.install_xid',true) is distinct from pg_current_xact_id()::text
    or exists(select from pg_roles where oid=42270727 and (rolcanlogin or rolsuper or rolbypassrls or rolinherit))
 then raise exception 'PAIR_SCOPE';end if;
end $before$;
grant select(singleton,worker,recipient) on bd_sales_private.actor_pair to crm_autonomous_metadata_owner;
reset role;
set local role crm_autonomous_metadata_owner;
do $pre$
begin
 if has_any_column_privilege('bd_sales_pair_owner','public.crm_autonomous_workloads','SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege('bd_sales_pair_owner','public.crm_autonomous_workloads','DELETE,TRUNCATE,TRIGGER')
    or exists(select from pg_policy where polrelid='public.crm_autonomous_workloads'::regclass
      and polcmd in ('*','r') and (0=any(polroles) or 42270727=any(polroles)))
 then raise exception 'PAIR_PRIOR_VISIBILITY'; end if;
end $pre$;
create policy bd395_pair_read on public.crm_autonomous_workloads for select to bd_sales_pair_owner using (workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and (identity_id='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY' or exists(select 1 from bd_sales_private.actor_pair b where b.singleton and actor_user_id in (b.worker,b.recipient))));
create policy bd395_pair_limit on public.crm_autonomous_workloads as restrictive for select to bd_sales_pair_owner using (workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and (identity_id='EVELYN_CRM_BD_SALES_INTERNAL_IDENTITY' or exists(select 1 from bd_sales_private.actor_pair b where b.singleton and actor_user_id in (b.worker,b.recipient))));
grant select(identity_id,actor_user_id,disabled,revoked_at) on public.crm_autonomous_workloads to bd_sales_pair_owner;
do $pre$
begin
 if has_any_column_privilege('bd_sales_pair_owner','public.crm_autonomous_access_grants','SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege('bd_sales_pair_owner','public.crm_autonomous_access_grants','DELETE,TRUNCATE,TRIGGER')
    or exists(select from pg_policy where polrelid='public.crm_autonomous_access_grants'::regclass
      and polcmd in ('*','r') and (0=any(polroles) or 42270727=any(polroles)))
 then raise exception 'PAIR_PRIOR_VISIBILITY'; end if;
end $pre$;
create policy bd395_pair_read on public.crm_autonomous_access_grants for select to bd_sales_pair_owner using (workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2' and exists(select 1 from bd_sales_private.actor_pair b where b.singleton and actor_user_id in (b.worker,b.recipient)));
create policy bd395_pair_limit on public.crm_autonomous_access_grants as restrictive for select to bd_sales_pair_owner using (workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101' and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2' and exists(select 1 from bd_sales_private.actor_pair b where b.singleton and actor_user_id in (b.worker,b.recipient)));
grant select(actor_user_id,disabled,revoked_at) on public.crm_autonomous_access_grants to bd_sales_pair_owner;
reset role;
set local role bd_sales_private_owner;
revoke select(singleton,worker,recipient) on bd_sales_private.actor_pair from crm_autonomous_metadata_owner restrict;
reset role;
set local role crm_autonomous_metadata_owner;
create trigger bd_sales_workload_guard after insert or update or delete on public.crm_autonomous_workloads
  for each row execute function bd_sales_private.guard_pair();
create trigger bd_sales_grant_guard after insert or update or delete on public.crm_autonomous_access_grants
  for each row execute function bd_sales_private.guard_pair();
reset role;
revoke crm_autonomous_metadata_owner from neondb_owner granted by neondb_owner restrict;
set local role bd_sales_private_owner;
revoke execute on function bd_sales_private.guard_pair() from crm_autonomous_metadata_owner restrict;
revoke usage on schema bd_sales_private from crm_autonomous_metadata_owner restrict;
reset role;
do $after$
declare e pg_auth_members%rowtype;
begin
 select * into strict e from pg_auth_members where roleid=42266448;
 if to_jsonb(e) is distinct from current_setting('bd_sales.original_metadata_edge')::jsonb
    or pg_has_role(session_user,42266448::oid,'SET')
    or has_schema_privilege(42266448::oid,'bd_sales_private','USAGE')
    or has_function_privilege(42266448::oid,'bd_sales_private.guard_pair()','EXECUTE')
    or (select count(*) from pg_trigger where tgfoid='bd_sales_private.guard_pair()'::regprocedure
      and not tgisinternal and tgenabled='O' and tgtype=29
      and (tgrelid,tgname) in (('public.crm_autonomous_workloads'::regclass,'bd_sales_workload_guard'::name),
      ('public.crm_autonomous_access_grants'::regclass,'bd_sales_grant_guard'::name)))<>2
 then raise exception 'BD395_METADATA_RESTORE';end if;
end $after$;
-- No commit. Independent installer must bind both trigger OIDs, definitions,
-- owner edges, scoped visibility and the original inverse before commit.
-- Manual follow-up to evelyn_workspace_task_list_access.sql. Execute only
-- inside the operator's transaction under the existing metadata-owner lease.
-- No role, grant, policy, owner, data or automatic migration registration changes.
set local lock_timeout = '5s';

do $boundary$
begin
  if current_user <> 'crm_autonomous_metadata_owner'
    or pg_has_role('novalure_app', current_user, 'MEMBER')
    or pg_has_role('novalure_tenant_app', current_user, 'MEMBER')
    or not exists (
      select 1 from pg_catalog.pg_roles r where r.rolname=current_user
        and not (r.rolcanlogin or r.rolinherit or r.rolsuper or r.rolbypassrls
          or r.rolcreatedb or r.rolcreaterole or r.rolreplication)
    )
    or (select count(*) from pg_catalog.pg_class c
      where c.oid=any(array[
        'public.crm_autonomous_workloads'::regclass,
        'public.crm_workspace_task_access_grants'::regclass,
        'public.crm_workspace_task_access_events'::regclass
      ]) and c.relkind='r' and c.relowner=current_user::regrole
        and c.relrowsecurity and c.relforcerowsecurity) <> 3
  then
    raise exception 'MARKETING_REVIEW_INSTALLER_DENIED' using errcode='42501';
  end if;
end $boundary$;

lock table public.crm_workspace_task_access_events in access exclusive mode;

do $original$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attname='operation'
    where c.conrelid='public.crm_workspace_task_access_events'::regclass
      and c.conname='crm_workspace_task_access_events_operation_check'
      and c.contype='c' and c.convalidated and c.conislocal
      and c.coninhcount=0 and not c.connoinherit
      and not c.condeferrable and not c.condeferred
      and not a.attisdropped and a.attnotnull and a.atttypid='pg_catalog.text'::regtype
      and c.conkey=array[a.attnum]::smallint[]
      and pg_catalog.pg_get_constraintdef(c.oid,false)=
        'CHECK ((operation = ANY (ARRAY[''CountOpenTasks''::text, ''ReadTaskStatus''::text, ''UpdateTaskStatus''::text, ''ListOpenTasks''::text])))'
  ) then
    raise exception 'MARKETING_REVIEW_ORIGINAL_CHECK_DRIFT' using errcode='42501';
  end if;
end $original$;

alter table public.crm_workspace_task_access_events
  drop constraint crm_workspace_task_access_events_operation_check;
alter table public.crm_workspace_task_access_events
  add constraint crm_workspace_task_access_events_operation_check
  check(operation in ('CountOpenTasks','ReadTaskStatus','UpdateTaskStatus','ListOpenTasks','ReadMarketingReview'));

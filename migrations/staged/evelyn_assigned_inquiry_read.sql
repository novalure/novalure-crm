-- Manual metadata-owner stage. One independently approved pin, no role or data grants.
set local lock_timeout='5s';
set local statement_timeout='45s';
set local search_path=pg_catalog,public;
do $stage$
declare
 pin text := current_setting('novalure.assigned_inquiry_pin',true);
 original text;
begin
 if current_user<>'crm_autonomous_metadata_owner' or session_user=current_user
   or not pg_has_role(session_user,current_user,'SET')
   or not exists(select 1 from pg_roles where rolname=current_user and not rolcanlogin
     and not rolsuper and not rolbypassrls and not rolinherit)
   or not exists(select 1 from pg_class where oid='public.leads'::regclass and relowner=session_user::regrole)
   or pin is null or pin !~ '^[0-9a-f]{64}$'
 then raise exception 'INQUIRY_INSTALLER_REQUIRED' using errcode='42501';end if;
 if not exists(select 1 from pg_class c join pg_policy p on p.polrelid=c.oid
    where c.oid='public.property_inquiries'::regclass and c.relrowsecurity and c.relforcerowsecurity
      and p.polname='web_property_inquiries_read' and p.polcmd='r'
      and 'novalure_tenant_app'::regrole=any(p.polroles))
    or not has_table_privilege('novalure_tenant_app','public.property_inquiries','SELECT')
 then raise exception 'INQUIRY_RLS_REQUIRED' using errcode='42501';end if;
 lock table public.crm_autonomous_access_grants in access exclusive mode;
 select pg_get_expr(conbin,conrelid) into strict original from pg_constraint
   where conrelid='public.crm_autonomous_access_grants'::regclass and conname='autonomous_core_task_only'
   and contype='c' and convalidated and conislocal;
 if exists(select from public.crm_autonomous_access_grants where entity<>'Task')
 then raise exception 'INQUIRY_BASELINE_INVALID';end if;
 execute format($ddl$
   alter table public.crm_autonomous_access_grants add constraint autonomous_core_task_or_assigned_inquiry check (
    (entity='Task' and (%s)) or
    (entity='BuyerLead' and department_id='REAL_ESTATE_OPERATIONS'
      and contract_version='crm-autonomous-access-v2' and lifecycle_mode='EXISTING'
      and delegation_kind='DEPARTMENT' and parent_grant_id is null
      and agent_id ~ '^property-inquiry-v1[.][0-9a-f]{64}$'
      and scopes=array['crm.leads.read']::text[] and read_fields=array['type']::text[]
      and write_fields='{}'::text[] and related_resources='{}'::jsonb
      and expires_at is not null and expires_at<=not_before+interval '24 hours'
      and encode(sha256(convert_to(concat_ws('/',id,workload_id,workspace_id,actor_user_id,
        project_id,source_id,task_id,agent_id,delegation_public_key,
        (extract(epoch from expires_at)*1000)::bigint),'UTF8')),'hex')=%L)
   )$ddl$,original,pin);
 alter table public.crm_autonomous_access_grants drop constraint autonomous_core_task_only;
end
$stage$;

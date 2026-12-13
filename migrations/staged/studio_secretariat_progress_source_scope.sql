-- STAGED, UNAPPLIED. Narrow read/lock predicate for a possible separate
-- progress owner. It does not issue progress, confirm an Owner decision,
-- authorize a booking or change a production role/function.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
      (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_booking_pilot_grants') is null
   or to_regprocedure('public.crm_lock_studio_service_source_grant(uuid,uuid,text,text)') is null
   or to_regprocedure('public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamp with time zone)') is null
 then raise exception 'SECRETARIAT_PROGRESS_SOURCE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_progress_source_scope(p_grant uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants; p public.crm_studio_service_principals;
 s public.crm_studio_source_grants; d public.crm_studio_service_delegations;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed' or p_grant is null
   or nullif(current_setting('app.actor_id',true),'') is null then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant
   and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   and workspace_id::text=current_setting('app.tenant_id',true) for share;
 if not found or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() then return false;end if;
 select * into p from public.crm_studio_service_principals where id=g.principal_id for share;
 if not found or p.workspace_id is distinct from g.workspace_id or p.actor_user_id is distinct from g.actor_user_id
   or p.revoked_at is not null or p.disabled or p.kill_switch_active or p.not_before>clock_timestamp() or p.expires_at<=clock_timestamp()
 then return false;end if;
 select * into s from public.crm_studio_source_grants where id=g.source_grant_id and workload_id=p.id for share;
 if not found or s.studio_delegation_id is null or s.workspace_id is distinct from g.workspace_id
   or s.crm_project_id is distinct from g.project_id or s.deployment_id is distinct from g.receiver_deployment_id
   or s.revision is distinct from g.receiver_revision or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 then return false;end if;
 select * into d from public.crm_studio_service_delegations where id=s.studio_delegation_id and workload_id=p.id for share;
 if not found or d.workspace_id is distinct from g.workspace_id or d.project_id is distinct from g.project_id
   or d.actor_user_id is distinct from g.actor_user_id or d.effect_authority_class is distinct from 'STUDIO_READ'
   or ('crm.studio.source.read'=any(d.scopes)) is not true or d.revoked_at is not null or d.disabled
   or d.not_before>clock_timestamp() or d.expires_at<=clock_timestamp() then return false;end if;
 if public.crm_lock_studio_service_source_grant(p.id,s.id,g.receiver_deployment_id,g.receiver_revision) is not true
   or public.crm_studio_source_transfer_matches(p.id,s.id,g.workspace_id,g.project_id,g.original_operation_id,
     g.original_revision,g.original_payload_hash,g.original_lead_id,g.original_submission_id,
     g.receiver_deployment_id,g.receiver_revision,'test',g.original_accepted_at) is not true then return false;end if;
 return g.expires_at>clock_timestamp() and p.expires_at>clock_timestamp() and s.expires_at>clock_timestamp() and d.expires_at>clock_timestamp();
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_progress_source_scope(uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('crm_secretariat_progress_owner') is not null then
   execute 'revoke all on function public.crm_secretariat_progress_source_scope(uuid) from crm_secretariat_progress_owner';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_progress_source_scope(uuid)'::regprocedure and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
   raise exception 'SECRETARIAT_PROGRESS_SOURCE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

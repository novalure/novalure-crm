-- STAGED, UNAPPLIED: synthetic Follow-up qualification under the separately
-- scoped Executor identity. No runtime EXECUTE, role, host or booking effect.
-- Source and Organizer checks remain independent and transaction-bound.
do $guard$
begin
  if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
    or not exists(select 1 from pg_roles where rolname=current_user and not
      (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or not has_schema_privilege(current_user,'public','CREATE')
    or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
    or to_regprocedure('public.crm_secretariat_booking_executor_organizer(uuid,uuid,text)') is null
    or to_regprocedure('public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)') is null
  then raise exception 'SECRETARIAT_EXECUTOR_QUALIFIED_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

create function public.crm_secretariat_executor_qualified_source(p_principal uuid,p_grant uuid,p_delegation uuid,
 p_decision_hash text,p_command_bytes text,p_receipt uuid,p_not_after bigint) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g public.crm_secretariat_booking_pilot_grants;d public.crm_studio_service_delegations;c jsonb;o jsonb;
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or current_setting('transaction_isolation')<>'read committed'
   or p_principal is null or p_grant is null or p_delegation is null or p_receipt is null or p_not_after is null
   or p_decision_hash is null or p_decision_hash !~ '^[a-f0-9]{64}$'
   or p_command_bytes is null or octet_length(p_command_bytes)>16384
   or clock_timestamp()>=to_timestamp(p_not_after::double precision)
   or public.crm_secretariat_booking_executor_source(p_grant,p_decision_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_decision_hash) is not true then return false;end if;
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_grant and principal_id=p_principal for share;
 if not found or g.workspace_id::text is distinct from current_setting('app.tenant_id',true)
   or g.actor_user_id::text is distinct from current_setting('app.actor_id',true) then return false;end if;
 c:=p_command_bytes::jsonb;o:=c->'original';
 if (o->>'operationId')::uuid is distinct from g.original_operation_id
   or (o->>'revision')::integer is distinct from g.original_revision
   or o->>'payloadHash' is distinct from g.original_payload_hash
   or (o->>'leadId')::uuid is distinct from g.original_lead_id
   or (o->>'submissionId')::uuid is distinct from g.original_submission_id
   or (o->>'acceptedAt')::timestamptz is distinct from g.original_accepted_at then return false;end if;
 -- Source-read and Follow-up authority can be separate delegations, but both
 -- remain bound to the same current principal, actor, project and receiver.
 select * into d from public.crm_studio_service_delegations where id=p_delegation and workload_id=p_principal for share;
 if not found or d.workspace_id is distinct from g.workspace_id or d.project_id is distinct from g.project_id
   or d.actor_user_id is distinct from g.actor_user_id or d.form_id is distinct from '0f98b9fd-d300-4a34-a14c-54a1a61b2415'::uuid
   or d.effect_authority_class is distinct from 'STUDIO_READ' or ('crm.studio.intake.confirm'=any(d.scopes)) is not true
   or d.receiver_deployment_id is distinct from g.receiver_deployment_id or d.receiver_revision is distinct from g.receiver_revision
   or d.revoked_at is not null or d.disabled or d.not_before>clock_timestamp() or d.expires_at<=clock_timestamp() then return false;end if;
 perform 1 from public.form_submissions fs where fs.id=g.original_submission_id and fs.workspace_id=g.workspace_id
   and fs.project_id=g.project_id and fs.form_id=d.form_id and fs.lead_id=g.original_lead_id
   and fs.contact_id=g.original_contact_id and fs.mode='test' for share;
 if not found then return false;end if;
 if public.crm_secretariat_followup_receipt_matches(p_command_bytes,g.workspace_id,g.project_id,g.original_operation_id,
   g.original_lead_id,g.original_submission_id,g.original_contact_id,p_receipt,p_not_after) is not true then return false;end if;
 -- Recheck time-limited authority after the shared receipt/Lead/Task locks.
 if d.revoked_at is not null or d.disabled or d.not_before>clock_timestamp() or d.expires_at<=clock_timestamp()
   or clock_timestamp()>=to_timestamp(p_not_after::double precision)
   or public.crm_secretariat_booking_executor_source(p_grant,p_decision_hash,p_principal) is not true
   or public.crm_secretariat_booking_executor_organizer(p_principal,p_grant,p_decision_hash) is not true then return false;end if;
 -- The passed receipt is only a lookup reference. Neither this grant nor the
 -- existing Owner decision binds the persisted progress receipt ID, so matching
 -- it to the later Owner/progress decision is not yet possible.
 -- Keep denying even if a future operator accidentally grants EXECUTE.
 return false;
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_executor_qualified_source(uuid,uuid,uuid,text,text,uuid,bigint)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_executor_qualified_source(uuid,uuid,uuid,text,text,uuid,bigint) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_executor_qualified_source(uuid,uuid,uuid,text,text,uuid,bigint)'::regprocedure
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
   raise exception 'SECRETARIAT_EXECUTOR_QUALIFIED_ACL_DENIED' using errcode='42501';end if;
end $acl$;

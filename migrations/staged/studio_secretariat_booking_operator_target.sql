-- Install under the existing temporary metadata-owner lease. No runtime grant.
do $install$
begin
 if session_user <> 'neondb_owner' or current_user <> 'crm_website_sales_metadata_owner' then
   raise exception 'SECRETARIAT_OPERATOR_LEASE_REQUIRED' using errcode='42501';
 end if;
end $install$;

create function public.crm_secretariat_register_test_target(
 p_grant uuid, p_original uuid, p_original_revision bigint, p_payload_hash text,
 p_contact uuid, p_recipient_digest text, p_operator_reference uuid
) returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $body$
declare
 g public.crm_secretariat_booking_pilot_grants;
 target public.crm_secretariat_booking_test_targets;
 deadline timestamptz;
begin
 if session_user <> 'neondb_owner' or current_user <> 'crm_website_sales_metadata_owner'
   or current_setting('session_replication_role') <> 'origin' or p_operator_reference is null then
   raise exception 'SECRETARIAT_OPERATOR_LEASE_REQUIRED' using errcode='42501';
 end if;
 select * into strict g from public.crm_secretariat_booking_pilot_grants
 where id=p_grant and workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
   and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2' and appointment_kind='teams'
   and original_operation_id=p_original and original_revision=p_original_revision and original_payload_hash=p_payload_hash
   and target_contact_id=p_contact and test_recipient_digest=p_recipient_digest
   and revoked_at is null and not_before<=clock_timestamp() and expires_at>clock_timestamp() for share;
 select least(g.expires_at,s.expires_at,s.owner_test_expires_at,d.expires_at,p.expires_at) into strict deadline
 from public.crm_studio_source_grants s
 join public.crm_studio_service_delegations d on d.id=s.studio_delegation_id and d.workload_id=s.workload_id
 join public.crm_studio_service_principals p on p.id=s.workload_id
 where s.id=g.source_grant_id and s.workload_id=g.principal_id and s.workspace_id=g.workspace_id
   and s.crm_project_id=g.project_id and s.principal_kind='STUDIO_SERVICE' and s.deployment_id=g.receiver_deployment_id
   and s.revision=g.receiver_revision and s.owner_test_operation_id=p_original and s.owner_test_revision=p_original_revision
   and s.owner_test_payload_hash=p_payload_hash and s.owner_test_expires_at>clock_timestamp() and s.revoked_at is null
   and d.workspace_id=g.workspace_id and d.project_id=g.project_id and d.actor_user_id=g.actor_user_id
   and d.effect_authority_class='STUDIO_READ' and 'crm.studio.source.read'=any(d.scopes)
   and d.revoked_at is null and not d.disabled and d.not_before<=clock_timestamp()
   and p.workspace_id=g.workspace_id and p.actor_user_id=g.actor_user_id and p.revoked_at is null
   and not p.disabled and not p.kill_switch_active and p.not_before<=clock_timestamp() for share of s,d,p;
 if deadline<=clock_timestamp() then raise exception 'SECRETARIAT_TARGET_EXPIRED'; end if;
 insert into public.crm_secretariat_booking_test_targets
   (grant_id,target_contact_id,recipient_digest,operator_reference,not_before,expires_at)
 values(g.id,p_contact,p_recipient_digest,p_operator_reference,clock_timestamp(),deadline)
 on conflict(grant_id) do nothing;
 select * into strict target from public.crm_secretariat_booking_test_targets
 where grant_id=g.id and target_contact_id=p_contact and recipient_digest=p_recipient_digest
   and operator_reference=p_operator_reference and purpose='SYNTHETIC_INTERNAL_TEST'
   and revoked_at is null and not_before<=clock_timestamp() for share;
 if target.expires_at>deadline or target.expires_at<=clock_timestamp() then raise exception 'SECRETARIAT_TARGET_EXPIRED'; end if;
 return target.operator_reference;
end $body$;
revoke all on function public.crm_secretariat_register_test_target(uuid,uuid,bigint,text,uuid,text,uuid)
 from public,novalure_app,novalure_tenant_app;

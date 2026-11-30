-- UNAPPLIED. Existing service-identity owner, finite existing CREATE/SET lease.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' then raise exception 'SERVICE_PROJECT_WRITE_PURPOSE_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_service_project_permission_snapshot(p_session uuid,p_project uuid,p_target uuid,p_write boolean)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare ws uuid:=nullif(current_setting('app.tenant_id',true),'')::uuid;
 actor uuid:=nullif(current_setting('app.actor_id',true),'')::uuid;
 target record; permission record; binding jsonb; version integer:=0; authority text:=null;
begin
 if ws is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
  or actor is null or p_session is null or p_project is null or p_target is null
 then raise exception 'SERVICE_PROJECT_WRITE_SCOPE_DENIED' using errcode='42501';end if;
 perform member.id from public.workspace_users member
  join public.auth_identities identity on identity.id=member.auth_identity_id
  join public.auth_sessions session on session.workspace_user_id=member.id and session.workspace_id=member.workspace_id and session.auth_identity_id=identity.id
  join public.workspaces workspace on workspace.id=member.workspace_id
  where member.id=actor and member.workspace_id=ws and member.status='active' and member.role='owner'
   and workspace.operating_model='novalure_internal' and identity.identity_purpose='human' and identity.credential_state='active'
   and session.id=p_session and session.revoked_at is null and session.expires_at>clock_timestamp() and session.mfa_verified_at is not null
  for share of member,session,workspace;
 if not found then raise exception 'SERVICE_PROJECT_WRITE_PERSONAL_OWNER_REQUIRED' using errcode='42501';end if;
 perform id from public.projects where workspace_id=ws and id=p_project and division='WEB_DESIGN'
  and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales' for share;
 if not found then raise exception 'SERVICE_PROJECT_WRITE_PROJECT_DENIED' using errcode='42501';end if;
 select member.status,identity.service_authority_reference into target
  from public.workspace_users member join public.auth_identities identity on identity.id=member.auth_identity_id
  where member.id=p_target and member.workspace_id=ws and member.role='agent' and member.product_role='novalure_operator'
   and member.status in('active','suspended') and identity.identity_purpose='website_sales_service' and identity.credential_state='disabled'
   and identity.service_actor_user_id=member.id and identity.service_workspace_id=member.workspace_id
  for share of member,identity;
 if not found then raise exception 'SERVICE_PROJECT_WRITE_NONINTERACTIVE_MEMBER_REQUIRED' using errcode='42501';end if;
 if p_write then
  select id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata into permission
   from public.project_pipeline_permissions where workspace_id=ws and project_id=p_project and user_id=p_target for update;
 else
  select id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata into permission
   from public.project_pipeline_permissions where workspace_id=ws and project_id=p_project and user_id=p_target for share;
 end if;
 if not found or permission.can_read is not true or permission.can_move_deals is not false
  or permission.can_close_deals is not false or permission.can_reopen_deals is not false
  or jsonb_typeof(permission.metadata) is distinct from 'object'
 then raise exception 'SERVICE_PROJECT_WRITE_ORIGINAL_PERMISSION_REQUIRED' using errcode='42501';end if;
 binding:=permission.metadata->'websiteSalesServiceProjectWrite';
 if binding is null then
  if permission.can_edit_deals is not false then raise exception 'SERVICE_PROJECT_WRITE_UNBOUND_PROFILE' using errcode='42501';end if;
 else
  if jsonb_typeof(binding) is distinct from 'object' or (select count(*) from jsonb_object_keys(binding))<>6
   or binding->>'contractVersion' is distinct from 'website-sales-service-project-write-v1'
   or binding->>'permissionId' is distinct from permission.id::text
   or jsonb_typeof(binding->'version') is distinct from 'number' or (binding->>'version') !~ '^[1-9][0-9]{0,8}$'
   or jsonb_typeof(binding->'canEditDeals') is distinct from 'boolean'
   or (binding->>'canEditDeals')::boolean is distinct from permission.can_edit_deals
   or binding->>'serviceAuthorityReference' is distinct from target.service_authority_reference
   or jsonb_typeof(binding->'authorityReference') is distinct from 'string'
   or length(btrim(binding->>'authorityReference')) not between 1 and 200
  then raise exception 'SERVICE_PROJECT_WRITE_METADATA_DRIFT' using errcode='42501';end if;
  version:=(binding->>'version')::integer; authority:=binding->>'authorityReference';
 end if;
 return jsonb_build_object('permissionId',permission.id,'serviceActorId',p_target,'workspaceId',ws,'projectId',p_project,
  'identityPurpose','website_sales_service','credentialState','disabled','memberStatus',target.status,
  'serviceAuthorityReference',target.service_authority_reference,'version',version,'authorityReference',authority,
  'canRead',true,'canEditDeals',permission.can_edit_deals,'canMoveDeals',false,'canCloseDeals',false,'canReopenDeals',false);
end $fn$;
create function public.crm_read_service_project_permission(p_session uuid,p_project uuid,p_target uuid)
returns jsonb language sql volatile security definer set search_path=pg_catalog,public as $fn$
 select public.crm_service_project_permission_snapshot(p_session,p_project,p_target,false)
$fn$;
create function public.crm_set_service_project_write(p_session uuid,p_project uuid,p_target uuid,p_permission uuid,
 p_expected integer,p_service_authority text,p_edit boolean,p_authority text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare original jsonb; ws uuid:=nullif(current_setting('app.tenant_id',true),'')::uuid; next_version integer; changed uuid;
begin
 if p_permission is null or p_expected is null or p_expected<0 or p_expected>999999998 or p_edit is null
  or p_authority is null or length(btrim(p_authority)) not between 1 and 200 or p_service_authority is null
 then raise exception 'SERVICE_PROJECT_WRITE_INPUT_DENIED' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-website-sales-registration:EVELYN_WEBSITE_SALES_INTERNAL_IDENTITY',0));
 original:=public.crm_service_project_permission_snapshot(p_session,p_project,p_target,true);
 if (original->>'permissionId')::uuid<>p_permission or original->>'serviceAuthorityReference' is distinct from p_service_authority
 then raise exception 'SERVICE_PROJECT_WRITE_ORIGINAL_BINDING_DENIED' using errcode='42501';end if;
 if (original->>'version')::integer<>p_expected then raise exception 'SERVICE_PROJECT_WRITE_VERSION_CONFLICT' using errcode='40001';end if;
 if p_edit then
  if original->>'memberStatus'<>'active' then raise exception 'SERVICE_PROJECT_WRITE_ACTIVE_MEMBER_REQUIRED' using errcode='42501';end if;
  if (original->>'canEditDeals')::boolean is false then
   perform public.crm_assert_service_project_write_grants_retired(ws,p_project,p_target);
  end if;
 end if;
 next_version:=p_expected+1;
 update public.project_pipeline_permissions set can_edit_deals=p_edit,
  metadata=jsonb_set(metadata,'{websiteSalesServiceProjectWrite}',jsonb_build_object(
   'contractVersion','website-sales-service-project-write-v1','version',next_version,'canEditDeals',p_edit,
   'serviceAuthorityReference',p_service_authority,'authorityReference',btrim(p_authority),'permissionId',p_permission),true)
  where workspace_id=ws and project_id=p_project and user_id=p_target and id=p_permission
   and can_read and not can_move_deals and not can_close_deals and not can_reopen_deals returning id into changed;
 if changed is null then raise exception 'SERVICE_PROJECT_WRITE_UNCONFIRMED' using errcode='40001';end if;
 return public.crm_service_project_permission_snapshot(p_session,p_project,p_target,false);
end $fn$;
revoke all on function public.crm_service_project_permission_snapshot(uuid,uuid,uuid,boolean),
 public.crm_read_service_project_permission(uuid,uuid,uuid),public.crm_set_service_project_write(uuid,uuid,uuid,uuid,integer,text,boolean,text) from public;
grant execute on function public.crm_read_service_project_permission(uuid,uuid,uuid),
 public.crm_set_service_project_write(uuid,uuid,uuid,uuid,integer,text,boolean,text) to novalure_tenant_app;
-- Installer returns to the original owner and restores BOTH exact original
-- creator edges and schema CREATE/SET profiles before COMMIT. No inner COMMIT.

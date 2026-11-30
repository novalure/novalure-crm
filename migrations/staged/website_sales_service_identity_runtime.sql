-- UNAPPLIED. Run as crm_website_sales_service_identity_owner within the original
-- bounded operator transaction/CREATE+SET lease. No inner COMMIT or runtime membership.
do $guard$ begin
 if current_user<>'crm_website_sales_service_identity_owner' then raise exception 'SERVICE_IDENTITY_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;

create function public.crm_guard_service_auth_identity() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
begin
 if tg_op='DELETE' then
  if old.identity_purpose='website_sales_service' then raise exception 'SERVICE_IDENTITY_IMMUTABLE' using errcode='42501';end if;
  return old;
 end if;
 if tg_op='UPDATE' then
  if row(new.identity_purpose,new.service_actor_user_id,new.service_workspace_id,new.service_authority_reference)
    is distinct from row(old.identity_purpose,old.service_actor_user_id,old.service_workspace_id,old.service_authority_reference)
  then raise exception 'SERVICE_IDENTITY_PURPOSE_IMMUTABLE' using errcode='42501';end if;
  if old.identity_purpose='website_sales_service' and row(new.id,new.normalized_email,new.display_email)
    is distinct from row(old.id,old.normalized_email,old.display_email)
  then raise exception 'SERVICE_IDENTITY_BINDING_IMMUTABLE' using errcode='42501';end if;
 end if;
 if new.identity_purpose='website_sales_service' then
  if (tg_op='INSERT' and current_user<>'crm_website_sales_service_identity_owner')
    or new.credential_state is distinct from 'disabled' or new.disabled_at is null
    or new.password_hash is not null or new.password_changed_at is not null
    or new.mfa_secret_ciphertext is not null or new.mfa_enabled_at is not null
  then raise exception 'SERVICE_IDENTITY_NONINTERACTIVE_REQUIRED' using errcode='42501';end if;
 end if;
 return new;
end $fn$;

create function public.crm_guard_service_workspace_member() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
declare v_identity record;
begin
 if tg_op in('UPDATE','DELETE') then
  select identity_purpose into strict v_identity from public.auth_identities where id=old.auth_identity_id;
  if v_identity.identity_purpose='website_sales_service' then
   if tg_op='DELETE' then raise exception 'SERVICE_MEMBER_IMMUTABLE' using errcode='42501';end if;
   if row(new.id,new.workspace_id,new.auth_identity_id,new.email,new.name,new.role,new.product_role)
     is distinct from row(old.id,old.workspace_id,old.auth_identity_id,old.email,old.name,old.role,old.product_role)
     or (new.status is distinct from old.status and not(old.status='active' and new.status='suspended'))
   then raise exception 'SERVICE_MEMBER_HUMAN_MUTATION_DENIED' using errcode='42501';end if;
  end if;
  if tg_op='DELETE' then return old;end if;
 end if;
 select identity_purpose,service_actor_user_id,service_workspace_id into strict v_identity
  from public.auth_identities where id=new.auth_identity_id;
 if v_identity.identity_purpose='website_sales_service' then
  if (tg_op='INSERT' and current_user<>'crm_website_sales_service_identity_owner')
   or new.id is distinct from v_identity.service_actor_user_id or new.workspace_id is distinct from v_identity.service_workspace_id
   or new.role is distinct from 'agent' or new.product_role is distinct from 'novalure_operator'
   or new.status not in('active','suspended') or new.password_hash is not null
  then raise exception 'SERVICE_MEMBER_PURPOSE_SCOPE_DENIED' using errcode='42501';end if;
 end if;
 return new;
end $fn$;

-- Lexical name is after the unchanged assign_workspace_user_auth_identity trigger.
create trigger zz_service_auth_purpose_guard before insert or update or delete on public.auth_identities
 for each row execute function public.crm_guard_service_auth_identity();
create trigger zz_service_member_purpose_guard before insert or update or delete on public.workspace_users
 for each row execute function public.crm_guard_service_workspace_member();

create function public.crm_provision_website_sales_service_actor(p_auth_session uuid,p_project uuid,p_email text,p_name text,p_authority text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare v_workspace uuid:=nullif(current_setting('app.tenant_id',true),'')::uuid;
 v_actor uuid:=nullif(current_setting('app.actor_id',true),'')::uuid;
 v_email text:=lower(btrim(p_email)); v_new_identity uuid:=gen_random_uuid(); v_new_actor uuid:=gen_random_uuid();
begin
 if v_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_project is null or p_auth_session is null or v_actor is null
   or v_email is null or length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
   or p_name is null or length(btrim(p_name)) not between 2 and 160
   or p_authority is null or length(btrim(p_authority)) not between 1 and 200
 then raise exception 'SERVICE_PROVISION_INPUT_OR_WORKSPACE_DENIED' using errcode='42501';end if;
 perform member.id from public.workspace_users member
  join public.auth_identities identity on identity.id=member.auth_identity_id
  join public.auth_sessions session on session.workspace_user_id=member.id and session.workspace_id=member.workspace_id and session.auth_identity_id=identity.id
  join public.workspaces workspace on workspace.id=member.workspace_id
  where member.workspace_id=v_workspace and member.id=v_actor and member.role='owner' and member.status='active'
   and workspace.operating_model='novalure_internal' and identity.identity_purpose='human' and identity.credential_state='active'
   and session.id=p_auth_session and session.revoked_at is null and session.expires_at>clock_timestamp() and session.mfa_verified_at is not null
  for share of member,session,workspace;
 if not found then raise exception 'SERVICE_PROVISION_PERSONAL_OWNER_REQUIRED' using errcode='42501';end if;
 perform id from public.projects where workspace_id=v_workspace and id=p_project and division='WEB_DESIGN'
  and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales' for share;
 if not found then raise exception 'SERVICE_PROVISION_PROJECT_SCOPE_DENIED' using errcode='42501';end if;
 -- Advisory lock orders cooperative provisioning; the original global UNIQUE also
 -- rejects concurrent ordinary invitations. Never adopt a conflicting identity.
 perform pg_advisory_xact_lock(hashtextextended('crm-service-auth-email:'||v_email,0));
 if exists(select 1 from public.auth_identities where normalized_email=v_email)
 then raise exception 'SERVICE_PROVISION_EMAIL_CONFLICT' using errcode='23505';end if;
 insert into public.auth_identities(id,normalized_email,display_email,credential_state,disabled_at,identity_purpose,
  service_actor_user_id,service_workspace_id,service_authority_reference)
 values(v_new_identity,v_email,v_email,'disabled',clock_timestamp(),'website_sales_service',v_new_actor,v_workspace,btrim(p_authority));
 insert into public.workspace_users(id,workspace_id,auth_identity_id,name,email,status,role,product_role)
 values(v_new_actor,v_workspace,v_new_identity,btrim(p_name),v_email,'active','agent','novalure_operator');
 insert into public.project_pipeline_permissions(id,workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata)
 values(gen_random_uuid(),v_workspace,p_project,v_new_actor,true,false,false,false,false,'{}'::jsonb);
 return jsonb_build_object('id',v_new_actor,'authIdentityId',v_new_identity,'workspaceId',v_workspace,'projectId',p_project,
  'identityPurpose','website_sales_service','credentialState','disabled','canRead',true,'canEditDeals',false,
  'canMoveDeals',false,'canCloseDeals',false,'canReopenDeals',false,'workloadRegistered',false,'grantRegistered',false);
end $fn$;

create function public.crm_lock_website_sales_service_actor(p_workspace uuid,p_actor uuid,p_delegated boolean) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 -- This private helper also runs in the original authentication bootstrap,
 -- before queryAuthenticationRows has an app.tenant_id. Only the metadata owner
 -- can invoke it; canonical workspace and exact persisted member/identity pins remain.
 if p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid then return false;end if;
 perform identity.id from public.auth_identities identity join public.workspace_users member
  on member.auth_identity_id=identity.id
  where member.id=p_actor and member.workspace_id=p_workspace and member.status='active' and member.role='agent'
   and ((member.product_role='novalure_operator' and identity.identity_purpose='website_sales_service' and identity.credential_state='disabled'
     and identity.service_actor_user_id=member.id and identity.service_workspace_id=member.workspace_id)
    or (p_delegated and identity.identity_purpose='human' and identity.credential_state='active'
     and member.product_role in('novalure_operator','novalure_sales')))
  for share of member;
 return found;
end $fn$;
-- Existing rows receive their legacy marker only through the following ALTER
-- COLUMN cutover, before this trigger exists. No INSERT/UPDATE can choose it.
create function public.crm_guard_website_sales_workload_profile() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
begin
 if (tg_op='INSERT' and new.service_actor_profile is distinct from 'noninteractive_v1')
  or (tg_op='UPDATE' and new.service_actor_profile is distinct from old.service_actor_profile)
 then raise exception 'SERVICE_WORKLOAD_PROFILE_IMMUTABLE' using errcode='42501';end if;
 return new;
end $fn$;
revoke all on function public.crm_guard_service_auth_identity(),public.crm_guard_service_workspace_member(),
 public.crm_provision_website_sales_service_actor(uuid,uuid,text,text,text),public.crm_lock_website_sales_service_actor(uuid,uuid,boolean),
 public.crm_guard_website_sales_workload_profile() from public;
grant execute on function public.crm_provision_website_sales_service_actor(uuid,uuid,text,text,text) to novalure_tenant_app;
grant execute on function public.crm_lock_website_sales_service_actor(uuid,uuid,boolean),public.crm_guard_website_sales_workload_profile()
 to crm_website_sales_metadata_owner;

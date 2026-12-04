-- UNAPPLIED. Existing non-login Purpose owner in the same bounded SET/CREATE lease.
do $guard$ begin
  if current_user<>'crm_website_sales_service_identity_owner' or current_user=session_user
    or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
    or (select count(*) from pg_proc where oid in('public.crm_guard_service_auth_identity()'::regprocedure,'public.crm_guard_service_workspace_member()'::regprocedure) and proowner=current_user::regrole)<>2
  then raise exception 'STUDIO_SERVICE_PURPOSE_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create or replace function public.crm_guard_service_auth_identity() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
begin
  if tg_op='DELETE' then
    if old.identity_purpose='website_sales_service' then raise exception 'SERVICE_IDENTITY_IMMUTABLE' using errcode='42501';end if;
    return old;
  end if;
  if tg_op='UPDATE' then
    if row(new.identity_purpose,new.service_actor_user_id,new.service_workspace_id,new.service_authority_reference,new.service_project_id)
      is distinct from row(old.identity_purpose,old.service_actor_user_id,old.service_workspace_id,old.service_authority_reference,old.service_project_id)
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
create or replace function public.crm_guard_service_workspace_member() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $fn$
declare i record;
begin
  if tg_op in('UPDATE','DELETE') then
    select identity_purpose into strict i from public.auth_identities where id=old.auth_identity_id;
    if i.identity_purpose='website_sales_service' then
      if tg_op='DELETE' then raise exception 'SERVICE_MEMBER_IMMUTABLE' using errcode='42501';end if;
      if row(new.id,new.workspace_id,new.auth_identity_id,new.email,new.name,new.role,new.product_role)
        is distinct from row(old.id,old.workspace_id,old.auth_identity_id,old.email,old.name,old.role,old.product_role)
        or(new.status is distinct from old.status and not(old.status='active' and new.status='suspended'))
      then raise exception 'SERVICE_MEMBER_HUMAN_MUTATION_DENIED' using errcode='42501';end if;
    end if;
    if tg_op='DELETE' then return old;end if;
  end if;
  select identity_purpose,service_actor_user_id,service_workspace_id,service_project_id into strict i
    from public.auth_identities where id=new.auth_identity_id;
  if i.identity_purpose='website_sales_service' then
    if (tg_op='INSERT' and current_user<>'crm_website_sales_service_identity_owner')
      or new.id is distinct from i.service_actor_user_id or new.workspace_id is distinct from i.service_workspace_id
      or new.role is distinct from 'agent' or new.product_role is distinct from
        (case when i.service_project_id is null then 'novalure_operator' else 'project_sales_member' end)
      or(i.service_project_id is not null and i.service_project_id is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid)
      or new.status is null or new.status not in('active','suspended') or new.password_hash is not null
    then raise exception 'SERVICE_MEMBER_PURPOSE_SCOPE_DENIED' using errcode='42501';end if;
  end if;
  return new;
end $fn$;
-- The existing Owner project-grant writer must not turn this purpose into general access.
create function public.crm_guard_studio_service_permission() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $fn$
declare old_project uuid; binding record;
begin
  if tg_op='UPDATE' then
    select i.service_project_id into old_project from public.auth_identities i join public.workspace_users m on m.auth_identity_id=i.id
      where m.id=old.user_id and i.identity_purpose='website_sales_service';
    if old_project is not null and row(new.id,new.workspace_id,new.project_id,new.user_id)
      is distinct from row(old.id,old.workspace_id,old.project_id,old.user_id)
    then raise exception 'STUDIO_SERVICE_PROJECT_BINDING_IMMUTABLE' using errcode='42501';end if;
  end if;
  select i.service_project_id,i.service_workspace_id into binding from public.auth_identities i
    join public.workspace_users m on m.auth_identity_id=i.id where m.id=new.user_id
      and i.identity_purpose='website_sales_service' and i.service_project_id is not null;
  if found and(new.project_id is distinct from binding.service_project_id or new.workspace_id is distinct from binding.service_workspace_id
    or new.can_edit_deals is distinct from false or new.can_move_deals is distinct from false
    or new.can_close_deals is distinct from false or new.can_reopen_deals is distinct from false)
  then raise exception 'STUDIO_SERVICE_PROJECT_READ_ONLY' using errcode='42501';end if;
  return new;
end $fn$;
create trigger zz_studio_service_permission_guard before insert or update on public.project_pipeline_permissions
  for each row execute function public.crm_guard_studio_service_permission();
create function public.crm_studio_service_actor_matches(p_workspace uuid,p_actor uuid,p_project uuid,p_lock boolean default false)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
  if p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
    or p_project is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid or p_actor is null or p_lock is null then return false;end if;
  if p_lock then
    perform m.id from public.workspace_users m join public.auth_identities i on i.id=m.auth_identity_id
      join public.workspaces w on w.id=m.workspace_id join public.projects p on p.workspace_id=m.workspace_id and p.id=p_project
      join public.forms f on f.workspace_id=p.workspace_id and f.project_id=p.id and f.id='0f98b9fd-d300-4a34-a14c-54a1a61b2415'::uuid and f.status='aktiv'
      join public.project_pipeline_permissions g on g.workspace_id=m.workspace_id and g.project_id=p.id and g.user_id=m.id
      where m.workspace_id=p_workspace and m.id=p_actor and m.status='active' and m.role='agent' and m.product_role='project_sales_member'
        and i.identity_purpose='website_sales_service' and i.credential_state='disabled' and i.service_actor_user_id=m.id
        and i.service_workspace_id=m.workspace_id and i.service_project_id=p.id and w.operating_model='novalure_internal'
        and p.status='Aktiv' and p.division='REAL_ESTATE_GROWTH' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'
        and g.can_read and not(g.can_edit_deals or g.can_move_deals or g.can_close_deals or g.can_reopen_deals)
      for share of m,w,p,g,f;
  else
    perform m.id from public.workspace_users m join public.auth_identities i on i.id=m.auth_identity_id
      join public.workspaces w on w.id=m.workspace_id join public.projects p on p.workspace_id=m.workspace_id and p.id=p_project
      join public.forms f on f.workspace_id=p.workspace_id and f.project_id=p.id and f.id='0f98b9fd-d300-4a34-a14c-54a1a61b2415'::uuid and f.status='aktiv'
      join public.project_pipeline_permissions g on g.workspace_id=m.workspace_id and g.project_id=p.id and g.user_id=m.id
      where m.workspace_id=p_workspace and m.id=p_actor and m.status='active' and m.role='agent' and m.product_role='project_sales_member'
        and i.identity_purpose='website_sales_service' and i.credential_state='disabled' and i.service_actor_user_id=m.id
        and i.service_workspace_id=m.workspace_id and i.service_project_id=p.id and w.operating_model='novalure_internal'
        and p.status='Aktiv' and p.division='REAL_ESTATE_GROWTH' and p.data_classification='NOVALURE_INTERNAL' and p.data_purpose='crm_sales'
        and g.can_read and not(g.can_edit_deals or g.can_move_deals or g.can_close_deals or g.can_reopen_deals);
  end if;
  return found;
end $fn$;
create function public.crm_provision_studio_service_actor(p_auth_session uuid,p_project uuid,p_email text,p_name text,p_authority text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare ws uuid:=nullif(current_setting('app.tenant_id',true),'')::uuid; actor uuid:=nullif(current_setting('app.actor_id',true),'')::uuid;
  mail text:=lower(btrim(p_email)); new_identity uuid:=gen_random_uuid(); new_actor uuid:=gen_random_uuid();
begin
  if ws is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
    or p_project is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid or actor is null or p_auth_session is null
    or mail is null or length(mail)>254 or mail !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or p_name is null or length(btrim(p_name)) not between 2 and 160
    or p_authority is null or length(btrim(p_authority)) not between 1 and 200
  then raise exception 'STUDIO_SERVICE_PROVISION_INPUT_DENIED' using errcode='42501';end if;
  perform m.id from public.workspace_users m join public.auth_identities i on i.id=m.auth_identity_id
    join public.auth_sessions s on s.workspace_user_id=m.id and s.workspace_id=m.workspace_id and s.auth_identity_id=i.id
    join public.workspaces w on w.id=m.workspace_id
    where m.workspace_id=ws and m.id=actor and m.role='owner' and m.status='active' and w.operating_model='novalure_internal'
      and i.identity_purpose='human' and i.credential_state='active' and s.id=p_auth_session
      and s.revoked_at is null and s.expires_at>clock_timestamp() and s.mfa_verified_at is not null for share of m,s,w;
  if not found then raise exception 'STUDIO_SERVICE_PERSONAL_OWNER_REQUIRED' using errcode='42501';end if;
  perform id from public.projects where workspace_id=ws and id=p_project and status='Aktiv' and division='REAL_ESTATE_GROWTH'
    and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales' for share;
  if not found then raise exception 'STUDIO_SERVICE_PROJECT_SCOPE_DENIED' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended('crm-service-auth-email:'||mail,0));
  if exists(select 1 from public.auth_identities where normalized_email=mail)
  then raise exception 'SERVICE_PROVISION_EMAIL_CONFLICT' using errcode='23505';end if;
  insert into public.auth_identities(id,normalized_email,display_email,credential_state,disabled_at,identity_purpose,
    service_actor_user_id,service_workspace_id,service_authority_reference,service_project_id)
    values(new_identity,mail,mail,'disabled',clock_timestamp(),'website_sales_service',new_actor,ws,btrim(p_authority),p_project);
  insert into public.workspace_users(id,workspace_id,auth_identity_id,name,email,status,role,product_role)
    values(new_actor,ws,new_identity,btrim(p_name),mail,'active','agent','project_sales_member');
  insert into public.project_pipeline_permissions(id,workspace_id,project_id,user_id,can_read,can_edit_deals,can_move_deals,can_close_deals,can_reopen_deals,metadata)
    values(gen_random_uuid(),ws,p_project,new_actor,true,false,false,false,false,'{}'::jsonb);
  return jsonb_build_object('id',new_actor,'authIdentityId',new_identity,'workspaceId',ws,'projectId',p_project,
    'identityPurpose','website_sales_service','credentialState','disabled','serviceProjectId',p_project,'productRole','project_sales_member',
    'canRead',true,'canEditDeals',false,'canMoveDeals',false,'canCloseDeals',false,'canReopenDeals',false,'workloadRegistered',false,'grantRegistered',false);
end $fn$;
revoke all on function public.crm_guard_studio_service_permission(),public.crm_studio_service_actor_matches(uuid,uuid,uuid,boolean),
  public.crm_provision_studio_service_actor(uuid,uuid,text,text,text) from public,novalure_app,novalure_tenant_app;
grant execute on function public.crm_provision_studio_service_actor(uuid,uuid,text,text,text) to novalure_tenant_app;
grant execute on function public.crm_studio_service_actor_matches(uuid,uuid,uuid,boolean) to crm_website_sales_metadata_owner;

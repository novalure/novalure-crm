-- DRAFT ONLY. Adds no table privilege or write capability. If ever installed,
-- this policy lets the existing tenant runtime read its own narrowly scoped
-- internal review task only when the normal project access check also passes.
-- Installation, task insertion, owner authentication and UI still require
-- independent authorization and qualification; this file is not applied.
do $guard$
begin
 if current_user=session_user
   or current_user<>(select pg_get_userbyid(relowner) from pg_class where oid='public.tasks'::regclass)
   or not exists(select 1 from pg_class where oid='public.tasks'::regclass and relrowsecurity and relforcerowsecurity)
   or to_regrole('novalure_tenant_app') is null
   or to_regprocedure('public.crm_project_access(uuid,uuid,boolean)') is null
 then raise exception 'SECRETARIAT_REVIEW_TASK_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create policy secretariat_session_review_owner_read on public.tasks for select to novalure_tenant_app
 using (
   workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   and data_classification='NOVALURE_INTERNAL' and data_purpose='secretariat_session_review'
   and contact_id is null and lead_id is null
   and owner_user_id=nullif(current_setting('app.actor_id',true),'')::uuid
   and public.crm_project_access(workspace_id,project_id,false)
 );
-- Restrictive policies are combined with *all* applicable permissive policies.
-- Thus another SELECT policy cannot widen this purpose, and SELECT visibility
-- cannot combine with another write policy to mutate review tasks. They do not
-- constrain other purposes or independently authorize an operation.
create policy secretariat_session_review_read_fence on public.tasks as restrictive for select to novalure_tenant_app
 using (
   data_purpose is distinct from 'secretariat_session_review' or (
     workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
     and project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
     and data_classification='NOVALURE_INTERNAL' and contact_id is null and lead_id is null
     and owner_user_id=nullif(current_setting('app.actor_id',true),'')::uuid
     and public.crm_project_access(workspace_id,project_id,false)
   )
 );
create policy secretariat_session_review_insert_fence on public.tasks as restrictive for insert to novalure_tenant_app
 with check(data_purpose is distinct from 'secretariat_session_review');
create policy secretariat_session_review_update_fence on public.tasks as restrictive for update to novalure_tenant_app
 using(data_purpose is distinct from 'secretariat_session_review')
 with check(data_purpose is distinct from 'secretariat_session_review');
create policy secretariat_session_review_delete_fence on public.tasks as restrictive for delete to novalure_tenant_app
 using(data_purpose is distinct from 'secretariat_session_review');

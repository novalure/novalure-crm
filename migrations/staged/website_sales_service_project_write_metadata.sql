-- UNAPPLIED. Existing metadata owner, in its finite existing CREATE/SET lease.
do $guard$ begin
 if current_user<>'crm_website_sales_metadata_owner' then raise exception 'SERVICE_PROJECT_WRITE_METADATA_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_assert_service_project_write_grants_retired(p_workspace uuid,p_project uuid,p_actor uuid)
returns void language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid or p_project is null or p_actor is null
 then raise exception 'SERVICE_PROJECT_WRITE_SCOPE_DENIED' using errcode='42501';end if;
 -- Caller holds the same registration advisory lock as the existing registrar.
 -- Even disabled/future/expired write grants must be explicitly retired before
 -- a false->true permission change; this action never reactivates an old grant.
 if exists(select 1 from public.crm_website_sales_machine_grants g
  where g.workspace_id=p_workspace and g.project_id=p_project and g.actor_user_id=p_actor and g.revoked_at is null
   and not(g.scopes <@ array['crm.website-sales.read','crm.website-sales.studio.read','crm.website-sales.lifecycle.read',
    'crm.website-sales.autonomy.read','crm.website-sales.conversation.read','crm.website-sales.enablement.read',
    'crm.website-sales.commerce.read','crm.website-sales.advisory.read']::text[]))
 then raise exception 'SERVICE_WRITE_GRANTS_MUST_BE_RETIRED' using errcode='42501';end if;
end $fn$;
revoke all on function public.crm_assert_service_project_write_grants_retired(uuid,uuid,uuid) from public;
grant execute on function public.crm_assert_service_project_write_grants_retired(uuid,uuid,uuid)
 to crm_website_sales_service_identity_owner;
-- No workload/grant row, original lock function or its EXECUTE ACL is changed.

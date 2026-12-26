-- DRAFT ONLY. Original user/identity-table owner phase. That existing owner
-- may have BYPASSRLS; no existing owner or ACL is changed. The new function
-- is a bounded boolean gate, not a human confirmation or task authorization.
do $guard$
declare owner_id oid:=current_user::regrole;meta oid:=to_regrole('crm_website_sales_metadata_owner');
 scope oid:=to_regprocedure('public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)');
begin
 if current_user<>session_user or meta is null or scope is null or current_user='crm_website_sales_metadata_owner'
   or not has_schema_privilege(current_user,'public','CREATE') or pg_has_role(meta,owner_id,'MEMBER')
   or not exists(select 1 from pg_proc where oid=scope and proowner=meta and prosecdef
      and proconfig=array['search_path=pg_catalog, public'] and has_function_privilege(owner_id,oid,'EXECUTE'))
   or exists(select 1 from pg_roles r where r.oid not in(owner_id,meta) and not r.rolsuper and pg_has_role(r.oid,owner_id,'MEMBER'))
   or exists(select 1 from pg_roles r where r.oid not in(owner_id,meta) and not r.rolsuper and pg_has_role(r.oid,meta,'MEMBER'))
   or not exists(select 1 from pg_class where oid='public.workspace_users'::regclass and relowner=owner_id and not relrowsecurity and not relforcerowsecurity)
   or not exists(select 1 from pg_class where oid='public.auth_identities'::regclass and relowner=owner_id and not relrowsecurity and not relforcerowsecurity)
 then raise exception 'SECRETARIAT_REVIEW_OWNER_GATE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_session_review_owner_gate(p_principal uuid,p_review uuid,p_booking uuid,
 p_hash text,p_session uuid,p_operation uuid,p_owner uuid,p_identity uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if session_user<>'novalure_secretariat_booking_executor'
   or public.crm_secretariat_session_review_owner_scope(p_principal,p_review,p_booking,p_hash,p_session,p_operation,p_owner,p_identity) is not true
 then return false;end if;
 lock table public.workspace_users,public.auth_identities in access share mode;
 if exists(select 1 from pg_catalog.pg_class where oid in('public.workspace_users'::regclass,'public.auth_identities'::regclass)
   and (relowner<>current_user::regrole or relrowsecurity or relforcerowsecurity)) then return false;end if;
 -- Restrict to a current human workspace owner/admin whose role also makes the
 -- existing project-access check true. These rows remain locked to commit.
 perform 1 from public.workspace_users u join public.auth_identities i on i.id=u.auth_identity_id
   where u.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid and u.id=p_owner and i.id=p_identity
     and u.status='active' and u.role in('owner','admin') and u.product_role<>'external_partner'
     and i.identity_purpose='human' and i.credential_state='active' and i.disabled_at is null for share of u,i;
 if not found or public.crm_secretariat_session_review_owner_scope(p_principal,p_review,p_booking,p_hash,p_session,p_operation,p_owner,p_identity) is not true
 then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)
 from public,novalure_app,novalure_tenant_app;
do $acl$
declare target oid:='public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)'::regprocedure;
 meta oid:=to_regrole('crm_website_sales_metadata_owner');
begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 grant execute on function public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) to crm_website_sales_metadata_owner;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid=target and a.grantee not in(p.proowner,meta)) then
   raise exception 'SECRETARIAT_REVIEW_OWNER_GATE_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- No direct executor grant. Hash/ACL pinning, scope/runtime privileges, host
-- authentication, concurrent revocation and task/nonce tests remain open.

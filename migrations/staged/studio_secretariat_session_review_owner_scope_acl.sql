-- DRAFT ONLY. Metadata-owner phase; temporary installation authority must be
-- independently reviewed. Only the exact existing user-table owner receives
-- this scope EXECUTE; it is not a runtime or task-write grant.
do $acl$
declare owner_id oid; meta oid:=current_user::regrole; target oid:=to_regprocedure('public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)');
begin
 select relowner into owner_id from pg_class where oid='public.workspace_users'::regclass;
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user or target is null or owner_id is null or owner_id=meta
   or owner_id<>(select relowner from pg_class where oid='public.auth_identities'::regclass)
   or pg_has_role(meta,owner_id,'MEMBER')
   or not exists(select 1 from pg_proc where oid=target and proowner=meta and prosecdef and proconfig=array['search_path=pg_catalog, public'])
   or exists(select 1 from pg_roles r where r.oid not in(owner_id,meta,session_user::regrole) and not r.rolsuper and pg_has_role(r.oid,owner_id,'MEMBER'))
   or exists(select 1 from pg_roles r where r.oid not in(owner_id,meta,session_user::regrole) and not r.rolsuper and pg_has_role(r.oid,meta,'MEMBER'))
 then raise exception 'SECRETARIAT_REVIEW_SCOPE_ACL_DENIED' using errcode='42501';end if;
 execute format('grant execute on function public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) to %I',pg_get_userbyid(owner_id));
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid=target and a.grantee not in(meta,owner_id)) then
   raise exception 'SECRETARIAT_REVIEW_SCOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

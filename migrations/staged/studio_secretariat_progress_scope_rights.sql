-- STAGED, UNAPPLIED. No role is created here. Only a separate, pre-existing
-- NOLOGIN progress owner may receive these narrow function rights after its
-- complete target profile and personal-session gate are independently proven.
do $guard$
declare r oid:=to_regrole('crm_secretariat_progress_owner');
begin
 if current_user<>session_user or r is null
   or not exists(select 1 from pg_roles where oid=r and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=r)
   or exists(select 1 from pg_roles x where x.oid<>session_user::regrole and x.oid<>r and not x.rolsuper and pg_has_role(x.oid,r,'MEMBER'))
   or to_regprocedure('public.crm_secretariat_progress_source_scope(uuid)') is null
   or to_regprocedure('public.crm_lock_active_member(uuid,uuid)') is null
   or to_regprocedure('public.crm_lock_active_session(uuid,uuid)') is null
   or to_regprocedure('public.crm_lock_project_access(uuid,uuid,boolean)') is null
 then raise exception 'SECRETARIAT_PROGRESS_SCOPE_RIGHTS_PROFILE_DENIED' using errcode='42501';end if;
 raise exception 'SECRETARIAT_PROGRESS_SCOPE_RIGHTS_NOT_QUALIFIED' using errcode='42501';
end $guard$;
grant execute on function public.crm_lock_active_member(uuid,uuid),public.crm_lock_active_session(uuid,uuid),
  public.crm_lock_project_access(uuid,uuid,boolean) to crm_secretariat_progress_owner;

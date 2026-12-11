-- DRAFT ONLY. Private envelope retains a session deadline even for an empty
-- list. Host still must authenticate the cookie, apply its normal MFA rules,
-- check DB time before/after confirmed COMMIT and remove validUntil from UI.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regprocedure('public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)') is null
  or to_regprocedure('public.crm_booking_refresh_owner_list(uuid,uuid,uuid)') is null
  or not exists(select 1 from pg_proc f join pg_language l on l.oid=f.prolang join pg_class t on t.oid='public.workspace_users'::regclass
   where f.oid='public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)'::regprocedure and f.proowner=t.relowner
    and f.prosecdef and not f.proisstrict and f.provolatile='v' and f.proparallel='u' and f.prorettype='timestamptz'::regtype
    and not f.proretset and f.pronargdefaults=0 and f.provariadic=0 and l.lanname='plpgsql'
    and f.proconfig=array['search_path=pg_catalog, public']::text[] and has_function_privilege(current_user,f.oid,'EXECUTE')
    and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')
     ='177b5e1f78d4ed8a0d096bb830ab5df7e80c506e4abfc3a6774062e11856e6a6'
    and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole)))
  or not exists(select 1 from pg_proc f join pg_language l on l.oid=f.prolang
   where f.oid='public.crm_booking_refresh_owner_list(uuid,uuid,uuid)'::regprocedure and f.proowner=current_user::regrole
    and f.prosecdef and not f.proisstrict and f.provolatile='v' and f.proparallel='u' and f.prorettype='record'::regtype
    and f.proretset and f.pronargdefaults=0 and f.provariadic=0 and l.lanname='plpgsql'
    and f.proconfig=array['search_path=pg_catalog, public']::text[]
    and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')
     ='9ab6c07ec1c125437d1f7b7ef352e8db1d5c4d9116045bd3361f045ce6653241'
    and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee<>f.proowner))
  or exists(select 1 from pg_roles r join pg_class t on t.oid='public.workspace_users'::regclass
   where r.oid not in(current_user::regrole,session_user::regrole,t.relowner) and not r.rolsuper
    and (pg_has_role(r.oid,t.relowner,'MEMBER') or has_function_privilege(r.oid,
      'public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)','EXECUTE')
     or has_function_privilege(r.oid,'public.crm_booking_refresh_owner_list(uuid,uuid,uuid)','EXECUTE'))) then
  raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_INSTALLER_DENIED' using errcode='42501';end if;
 -- Exact target policy profiles and authenticated Host remain open.
 raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_owner_list_envelope(p_workspace uuid,p_owner uuid,p_session uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare raw_deadline timestamptz; deadline timestamptz; all_match boolean; items jsonb;
begin
 raw_deadline:=public.crm_booking_refresh_owner_session_gate(p_workspace,p_owner,p_session);
 if raw_deadline is null or not isfinite(raw_deadline) then raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_DENIED' using errcode='42501';end if;
 deadline:=date_trunc('milliseconds',raw_deadline);
 if deadline<=clock_timestamp() then raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_DENIED' using errcode='42501';end if;
 select coalesce(jsonb_agg(jsonb_build_object('taskId',r.task_id,'workspaceId',r.workspace_id,
  'ownerUserId',r.owner_user_id,'connectionId',r.connection_id,'refreshAttemptId',r.refresh_attempt_id,
  'purpose',r.purpose,'status',r.status,'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  order by r.created_at,r.task_id),'[]'::jsonb),coalesce(bool_and(r.valid_until=raw_deadline),true)
 into items,all_match from public.crm_booking_refresh_owner_list(p_workspace,p_owner,p_session) r;
 if not all_match or deadline<=clock_timestamp()
  or public.crm_booking_refresh_owner_session_gate(p_workspace,p_owner,p_session) is distinct from raw_deadline then
  raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_DENIED' using errcode='42501';end if;
 return jsonb_build_object('items',items,'validUntil',to_char(deadline at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $fn$;
revoke all on function public.crm_booking_refresh_owner_list_envelope(uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_owner_list_envelope(uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_owner_list_envelope(uuid,uuid,uuid)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_owner_list_envelope(uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_OWNER_ENVELOPE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

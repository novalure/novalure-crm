-- DRAFT ONLY. Private, purpose-limited source for a future authenticated
-- personal Owner UI. Inputs are not a cookie or authentication proof; no
-- runtime EXECUTE is granted. Commit-deadline handling remains required.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or to_regprocedure('public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)') is null
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
    and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or exists(select 1 from pg_roles r join pg_class t on t.oid='public.workspace_users'::regclass
    where r.oid not in(current_user::regrole,session_user::regrole,t.relowner) and not r.rolsuper
     and (pg_has_role(r.oid,t.relowner,'MEMBER') or has_function_privilege(r.oid,
      'public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)','EXECUTE')))
  or not exists(select 1 from pg_proc f join pg_language l on l.oid=f.prolang join pg_class t on t.oid='public.workspace_users'::regclass
   where f.oid='public.crm_booking_refresh_owner_session_gate(uuid,uuid,uuid)'::regprocedure
    and f.proowner=t.relowner and f.prosecdef and not f.proisstrict and f.provolatile='v' and f.proparallel='u'
    and f.prorettype='timestamptz'::regtype and f.pronargdefaults=0 and f.provariadic=0
    and l.lanname='plpgsql' and f.proconfig=array['search_path=pg_catalog, public']::text[]
    and has_function_privilege(current_user,f.oid,'EXECUTE')
    and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')
     ='060330608926a0e4f0f1c46d6848bf916d704c4e95054b55b3fe926e01be09d4'
    and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,current_user::regrole)))
  or to_regclass('public.crm_secretariat_booking_refresh_attempts') is null then
  raise exception 'BOOKING_REFRESH_OWNER_LIST_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_REFRESH_OWNER_LIST_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_owner_list(p_workspace uuid,p_owner uuid,p_session uuid)
returns table(task_id uuid,workspace_id uuid,owner_user_id uuid,connection_id uuid,refresh_attempt_id uuid,
 purpose text,status text,created_at timestamptz,valid_until timestamptz)
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare a record; t record; cnt integer:=0; deadline timestamptz;
begin
 deadline:=public.crm_booking_refresh_owner_session_gate(p_workspace,p_owner,p_session);
 if deadline is null or deadline<=clock_timestamp() then
  raise exception 'BOOKING_REFRESH_OWNER_LIST_DENIED' using errcode='42501';end if;
 for a in select q.id,q.connection_id,q.review_task_id from public.crm_secretariat_booking_refresh_attempts q
  where q.workspace_id=p_workspace and q.organizer_id=p_owner and q.phase='REVIEW'
  order by q.started_at,q.id limit 101 for share of q loop
  cnt:=cnt+1;if cnt>100 then raise exception 'BOOKING_REFRESH_OWNER_LIST_TOO_LARGE' using errcode='42501';end if;
  perform set_config('app.booking_refresh_owner_id',p_owner::text,true);
  perform set_config('app.booking_refresh_attempt_id',a.id::text,true);
  perform set_config('app.booking_refresh_review_task_id',a.review_task_id::text,true);
  perform set_config('app.booking_refresh_connection_id',a.connection_id::text,true);
  perform c.id from public.booking_calendar_connections c where c.id=a.connection_id
   and c.workspace_id=p_workspace and c.user_id=p_owner and c.provider='microsoft' for share of c;
  if not found then raise exception 'BOOKING_REFRESH_OWNER_LIST_DENIED' using errcode='42501';end if;
  select x.id,x.workspace_id,x.owner_user_id,x.status,x.created_at into t from public.tasks x
   where x.id=a.review_task_id and x.workspace_id=p_workspace and x.owner_user_id=p_owner
    and x.project_id is null and x.contact_id is null and x.lead_id is null
    and x.data_classification='NOVALURE_INTERNAL' and x.data_purpose='secretariat_booking_refresh_review'
    and x.metadata=jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',a.id::text));
  if not found then raise exception 'BOOKING_REFRESH_OWNER_LIST_DENIED' using errcode='42501';end if;
  if t.status='open' then
   task_id:=t.id;workspace_id:=t.workspace_id;owner_user_id:=t.owner_user_id;connection_id:=a.connection_id;
   refresh_attempt_id:=a.id;purpose:='secretariat_booking_refresh_review';status:=t.status;created_at:=t.created_at;valid_until:=deadline;
   return next;
  end if;
 end loop;
 if public.crm_booking_refresh_owner_session_gate(p_workspace,p_owner,p_session) is distinct from deadline
  or deadline<=clock_timestamp() then
  raise exception 'BOOKING_REFRESH_OWNER_LIST_DENIED' using errcode='42501';end if;
end $fn$;
revoke all on function public.crm_booking_refresh_owner_list(uuid,uuid,uuid) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_owner_list(uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_owner_list(uuid,uuid,uuid)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_owner_list(uuid,uuid,uuid)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_OWNER_LIST_ACL_DENIED' using errcode='42501';end if;
end $acl$;

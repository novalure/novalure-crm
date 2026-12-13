-- DRAFT ONLY. Concrete neutral review/task transaction. The protected host
-- must verify OIDC and the Ed25519 signature over these exact bytes using the
-- locked key in this same transaction. SQL parameters are not proof. No
-- runtime EXECUTE, role creation, signer, route or provider call is supplied.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regprocedure('public.crm_booking_refresh_review_lock(uuid,uuid,uuid,uuid,bigint)') is null
  or to_regclass('public.crm_secretariat_booking_refresh_review_nonces') is null then
  raise exception 'BOOKING_REFRESH_REVIEW_REQUEST_INSTALLER_DENIED' using errcode='42501';end if;
 raise exception 'BOOKING_REFRESH_REVIEW_REQUEST_NOT_QUALIFIED' using errcode='42501';
end $guard$;
create function public.crm_booking_refresh_review_request(p_principal uuid,p_grant uuid,p_connection uuid,p_attempt uuid,
 p_nonce uuid,p_expires bigint,p_verified_key text,p_request_bytes text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record; a record; t record; actual_key text; task uuid; nonce_inserted boolean; result jsonb;
begin
 if p_principal is null or p_grant is null or p_connection is null or p_attempt is null or p_nonce is null
  or p_expires is null or p_verified_key is null or p_request_bytes is null or octet_length(p_request_bytes)>4096
  or p_request_bytes is distinct from '{"action":"refresh_review","body":{"connectionId":"'||p_connection::text
   ||'","refreshAttemptId":"'||p_attempt::text||'","reviewGrantId":"'||p_grant::text||'"}}' then
  raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 actual_key:=public.crm_booking_refresh_review_lock(p_principal,p_grant,p_connection,p_attempt,p_expires);
 if actual_key is null or actual_key is distinct from p_verified_key then
  raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 select workspace_id,actor_user_id,organizer_id into g from public.crm_secretariat_booking_refresh_review_grants
  where id=p_grant and principal_id=p_principal and connection_id=p_connection and attempt_id=p_attempt;
 select * into a from public.crm_secretariat_booking_refresh_attempts
  where id=p_attempt and workspace_id=g.workspace_id and organizer_id=g.organizer_id and connection_id=p_connection for update;
 if not found or a.phase not in('PENDING','REVIEW') then raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_booking_refresh_review_nonces(grant_id,nonce,request_hash,expires_at)
  values(p_grant,p_nonce,encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex'),to_timestamp(p_expires::double precision))
  on conflict(grant_id,nonce) do nothing returning true into nonce_inserted;
 if nonce_inserted is distinct from true then raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 task:=case when a.phase='REVIEW' then a.review_task_id else gen_random_uuid() end;
 if task is null then raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 perform set_config('app.booking_refresh_owner_id',a.organizer_id::text,true);
 perform set_config('app.booking_refresh_attempt_id',a.id::text,true);
 perform set_config('app.booking_refresh_review_task_id',task::text,true);
 perform set_config('app.booking_refresh_connection_id',a.connection_id::text,true);
 perform c.id from public.booking_calendar_connections c where c.id=a.connection_id
  and c.workspace_id=a.workspace_id and c.user_id=a.organizer_id and c.provider='microsoft' for share of c;
 if not found or public.crm_booking_refresh_review_lock(p_principal,p_grant,p_connection,p_attempt,p_expires) is distinct from p_verified_key then
  raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 if a.phase='PENDING' then
  insert into public.tasks(id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose)
   values(task,a.workspace_id,a.organizer_id,null,null,null,'Kalenderverbindung prüfen',
    jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',a.id::text)),
    'NOVALURE_INTERNAL','secretariat_booking_refresh_review');
  insert into public.audit_logs(workspace_id,actor_user_id,action,entity_type,entity_id,after)
   values(a.workspace_id,g.actor_user_id,'booking.calendar.refresh.review','task',task,jsonb_build_object('attemptId',a.id::text));
  update public.crm_secretariat_booking_refresh_attempts set phase='REVIEW',review_task_id=task where id=a.id and phase='PENDING';
  if not found then raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
  result:=jsonb_build_object('status','CREATED','taskId',task);
 else result:=jsonb_build_object('status','REPLAY','taskId',task);end if;
 select id,workspace_id,owner_user_id,project_id,contact_id,lead_id,title,metadata,data_classification,data_purpose,status into t
  from public.tasks where id=task;
 if not found or t.workspace_id is distinct from a.workspace_id or t.owner_user_id is distinct from a.organizer_id
  or t.project_id is not null or t.contact_id is not null or t.lead_id is not null
  or t.title is distinct from 'Kalenderverbindung prüfen' or t.data_classification is distinct from 'NOVALURE_INTERNAL'
  or t.status is distinct from 'open'
  or t.data_purpose is distinct from 'secretariat_booking_refresh_review'
  or t.metadata is distinct from jsonb_build_object('bookingRefreshReview',jsonb_build_object('attemptId',a.id::text))
  or public.crm_booking_refresh_review_lock(p_principal,p_grant,p_connection,p_attempt,p_expires) is distinct from p_verified_key then
  raise exception 'BOOKING_REFRESH_REVIEW_DENIED' using errcode='42501';end if;
 return result;
end $fn$;
revoke all on function public.crm_booking_refresh_review_request(uuid,uuid,uuid,uuid,uuid,bigint,text,text) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_review_request(uuid,uuid,uuid,uuid,uuid,bigint,text,text) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_review_request(uuid,uuid,uuid,uuid,uuid,bigint,text,text)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_review_request(uuid,uuid,uuid,uuid,uuid,bigint,text,text)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_REVIEW_REQUEST_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- OIDC/key provenance, actual signature verification, connection source,
-- exact RLS/trigger profile and uncertain-COMMIT recovery remain open.

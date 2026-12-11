-- DRAFT ONLY. This scope check is NOT owner authentication or task authority.
-- No runtime EXECUTE, role grant, task write, route or provider action.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_session_review_grants') is null
   or to_regclass('public.crm_secretariat_booking_session_issuances') is null
   or to_regprocedure('public.crm_secretariat_booking_executor_source(uuid,text,uuid)') is null
 then raise exception 'SECRETARIAT_REVIEW_SCOPE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_session_review_owner_scope(p_principal uuid,p_review uuid,p_booking uuid,
 p_hash text,p_session uuid,p_operation uuid,p_owner uuid,p_identity uuid) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare deadline timestamptz;
begin
 if session_user<>'novalure_secretariat_booking_executor' or p_principal is null or p_review is null
   or p_booking is null or p_hash is null or p_hash!~'^[a-f0-9]{64}$' or p_session is null or p_operation is null or p_owner is null or p_identity is null
   or public.crm_secretariat_booking_executor_source(p_booking,p_hash,p_principal) is not true then return false;end if;
 select r.expires_at into deadline from public.crm_secretariat_session_review_grants r
   join public.crm_secretariat_booking_pilot_grants g on g.id=r.booking_grant_id and g.principal_id=r.principal_id
   join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
   join public.crm_secretariat_booking_session_issuances i on i.grant_id=g.id
   join public.crm_secretariat_booking_pilot_sessions b on b.grant_id=g.id and b.session_id=i.session_id
   join public.booking_channel_sessions s on s.id=i.session_id and s.token_hash=i.token_hash
   where r.id=p_review and r.booking_grant_id=p_booking and r.principal_id=p_principal and r.decision_hash=p_hash
     and r.session_id=p_session and r.operation_id=p_operation and d.owner_user_id=p_owner and d.owner_identity_id=p_identity and d.decision_hash=p_hash
     and i.operation_id=p_operation and s.id=p_session and s.workspace_id=g.workspace_id
     and s.organizer_id=g.organizer_id and s.publication_id=g.publication_id
     and s.publication_revision=g.publication_revision and s.assignment_id=g.appointment_type_id and s.channel='chat'
     and s.binding_id=g.id::text and s.relation->>'source'='secretariat_pilot'
     and s.relation->>'sourceId'=g.id::text and s.relation->>'operationId'=p_operation::text
     and r.revoked_at is null and r.not_before<=clock_timestamp()
     and r.expires_at>clock_timestamp() for share of r,g,d,i,b,s;
 if not found or deadline<=clock_timestamp()
   or public.crm_secretariat_booking_executor_source(p_booking,p_hash,p_principal) is not true
   or deadline<=clock_timestamp() then return false;end if;
 return true;
end $fn$;
revoke all on function public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)'::regprocedure and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or has_function_privilege(r.oid,
       'public.crm_secretariat_session_review_owner_scope(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)','EXECUTE')))
 then raise exception 'SECRETARIAT_REVIEW_SCOPE_ACL_UNSAFE' using errcode='42501';end if;
end $acl$;
-- The reused source guard requires the original Booking/Source grant to remain
-- current; expired or revoked grants therefore cannot use this draft recovery.
-- A separate gate under the real user-table owner must authenticate and lock
-- the *same* owner, and an independently verified host must prove signature,
-- key separation and atomic nonce/task/receipt/audit. Neither exists here.

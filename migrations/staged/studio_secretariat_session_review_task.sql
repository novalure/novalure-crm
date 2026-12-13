-- DRAFT ONLY. Concrete internal task transaction, intentionally inaccessible
-- to runtime roles. It requires a separately authenticated host that verifies
-- the review signature on these exact bytes and keeps the same transaction.
-- The SQL cannot authenticate OIDC or Ed25519 by itself. Task/receipt/audit
-- rights, positive RLS, host isolation and all concurrency checks are absent.
do $guard$
begin
 if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regclass('public.crm_secretariat_session_review_grants') is null
   or to_regclass('public.crm_secretariat_session_review_nonces') is null
   or to_regclass('public.crm_command_receipts') is null
   or to_regprocedure('public.crm_secretariat_session_review_owner_gate(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid)') is null
   or to_regprocedure('public.digest(bytea,text)') is null
 then raise exception 'SECRETARIAT_REVIEW_TASK_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_secretariat_session_review_request(p_principal uuid,p_review uuid,p_booking uuid,
 p_hash text,p_session uuid,p_operation uuid,p_nonce uuid,p_expires bigint,p_request_bytes text) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare request jsonb;body jsonb;g record;d record;review_key text;booking_key text;review_bytes bytea;booking_bytes bytea;
  nonce_inserted boolean;semantic text;key_hex text;effect_id uuid;task_id uuid;receipt_id uuid;audit_id uuid;existing record;result jsonb;
  now_epoch bigint:=floor(extract(epoch from clock_timestamp()));
begin
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
   or p_principal is null or p_review is null or p_booking is null
   or p_hash is null or p_hash!~'^[a-f0-9]{64}$' or p_session is null or p_operation is null or p_nonce is null
   or p_expires is null or p_expires<=now_epoch or p_expires>now_epoch+300
   or p_request_bytes is null or octet_length(p_request_bytes)>4096
 then raise exception 'SECRETARIAT_REVIEW_DENIED' using errcode='42501';end if;
 request:=p_request_bytes::jsonb;body:=request->'body';
 if jsonb_typeof(request) is distinct from 'object' or jsonb_typeof(body) is distinct from 'object'
   or (select array_agg(k order by k) from jsonb_object_keys(request) k) is distinct from array['action','body']::text[]
   or (select array_agg(k order by k) from jsonb_object_keys(body) k) is distinct from array['operationId','reviewGrantId','sessionId']::text[]
   or request->>'action' is distinct from 'session_review' or body->>'reviewGrantId' is distinct from p_review::text
   or body->>'operationId' is distinct from p_operation::text or body->>'sessionId' is distinct from p_session::text
 then raise exception 'SECRETARIAT_REVIEW_DENIED' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('secretariat-session-review:'||p_booking::text||':'||p_session::text,0));
 select * into g from public.crm_secretariat_booking_pilot_grants where id=p_booking for share;
 select * into d from public.crm_secretariat_booking_owner_decisions where grant_id=p_booking for share;
 select r.review_public_key,g.delegation_public_key into review_key,booking_key
   from public.crm_secretariat_session_review_grants r where r.id=p_review and r.booking_grant_id=p_booking
     and r.principal_id=p_principal and r.decision_hash=p_hash and r.session_id=p_session and r.operation_id=p_operation
     and r.revoked_at is null and r.not_before<=clock_timestamp() and r.expires_at>=to_timestamp(p_expires::double precision) for share of r;
 if not found or g.id is null or d.grant_id is null then raise exception 'SECRETARIAT_REVIEW_DENIED' using errcode='42501';end if;
 review_bytes:=decode(translate(review_key,'-_','+/')||'=','base64');
 booking_bytes:=decode(translate(booking_key,'-_','+/')||'=','base64');
 if octet_length(review_bytes)<>44 or octet_length(booking_bytes)<>44
   or translate(rtrim(encode(review_bytes,'base64'),'='),'+/','-_') is distinct from review_key
   or translate(rtrim(encode(booking_bytes,'base64'),'='),'+/','-_') is distinct from booking_key
   or substring(review_bytes from 1 for 12)<>decode('302a300506032b6570032100','hex')
   or substring(booking_bytes from 1 for 12)<>decode('302a300506032b6570032100','hex')
   or review_bytes=booking_bytes
   or public.crm_secretariat_session_review_owner_gate(p_principal,p_review,p_booking,p_hash,p_session,p_operation,d.owner_user_id,d.owner_identity_id) is not true
   or clock_timestamp()>=to_timestamp(p_expires::double precision)
 then raise exception 'SECRETARIAT_REVIEW_DENIED' using errcode='42501';end if;
 insert into public.crm_secretariat_session_review_nonces(grant_id,nonce,request_hash,expires_at)
 values(p_review,p_nonce,encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex'),to_timestamp(p_expires::double precision))
 on conflict(grant_id,nonce) do nothing returning true into nonce_inserted;
 if nonce_inserted is distinct from true then raise exception 'SECRETARIAT_REVIEW_NONCE_REPLAY' using errcode='42501';end if;
 semantic:=encode(public.digest(convert_to('secretariat-session-review-v1:'||p_booking::text||':'||p_session::text,'UTF8'),'sha256'),'hex');
 key_hex:=semantic;
 effect_id:=(substr(key_hex,1,8)||'-'||substr(key_hex,9,4)||'-4'||substr(key_hex,14,3)||'-'||
   substr('89ab',(strpos('0123456789abcdef',substr(key_hex,17,1))-1)%4+1,1)||substr(key_hex,18,3)||'-'||substr(key_hex,21,12))::uuid;
 select * into existing from public.crm_command_receipts where workspace_id=g.workspace_id and idempotency_key=effect_id::text;
 if found then
   if existing.project_id is distinct from g.project_id or existing.operation is distinct from 'secretariat.session.review'
     or existing.resource_id is distinct from p_session or existing.request_hash is distinct from semantic
     or existing.data_purpose is distinct from 'secretariat_session_review' then
     raise exception 'SECRETARIAT_REVIEW_CONFLICT' using errcode='23505';end if;
   task_id:=(existing.response->>'taskId')::uuid;
   perform 1 from public.tasks t where t.id=task_id and t.workspace_id=g.workspace_id and t.project_id=g.project_id
     and t.owner_user_id=d.owner_user_id and t.contact_id is null and t.lead_id is null
     and t.data_classification='NOVALURE_INTERNAL' and t.data_purpose='secretariat_session_review'
     and t.metadata#>>'{secretariatSessionReview,bookingGrantId}'=p_booking::text
     and t.metadata#>>'{secretariatSessionReview,sessionId}'=p_session::text for share of t;
   if not found then raise exception 'SECRETARIAT_REVIEW_CONFLICT' using errcode='23505';end if;
   result:=jsonb_build_object('status','REPLAY','taskId',task_id);
 else
   task_id:=public.gen_random_uuid();receipt_id:=public.gen_random_uuid();audit_id:=public.gen_random_uuid();
   insert into public.tasks(id,workspace_id,project_id,contact_id,lead_id,owner_user_id,title,metadata,data_classification,data_purpose)
   values(task_id,g.workspace_id,g.project_id,null,null,d.owner_user_id,'Interne Sessionprüfung',
     jsonb_build_object('secretariatSessionReview',jsonb_build_object('bookingGrantId',p_booking,'sessionId',p_session,'operationId',p_operation)),
     'NOVALURE_INTERNAL','secretariat_session_review');
   insert into public.audit_logs(id,workspace_id,project_id,actor_user_id,action,entity_type,entity_id,after)
   values(audit_id,g.workspace_id,g.project_id,g.actor_user_id,'secretariat.session.review','task',task_id,
     jsonb_build_object('bookingGrantId',p_booking,'sessionId',p_session));
   result:=jsonb_build_object('status','CREATED','taskId',task_id);
   insert into public.crm_command_receipts(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,
     request_hash,response,audit_reference,correlation_id,data_classification,data_purpose)
   values(receipt_id,g.workspace_id,g.project_id,g.actor_user_id,'secretariat.session.review',p_session,effect_id::text,
     semantic,result,audit_id,effect_id,'NOVALURE_INTERNAL','secretariat_session_review');
 end if;
 if clock_timestamp()>=to_timestamp(p_expires::double precision)
   or public.crm_secretariat_session_review_owner_gate(p_principal,p_review,p_booking,p_hash,p_session,p_operation,d.owner_user_id,d.owner_identity_id) is not true
 then raise exception 'SECRETARIAT_REVIEW_DENIED' using errcode='42501';end if;
 return result;
end $fn$;
revoke all on function public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid='public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text)'::regprocedure and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole and not r.rolsuper
     and (pg_has_role(r.oid,current_user::regrole,'MEMBER') or has_function_privilege(r.oid,
       'public.crm_secretariat_session_review_request(uuid,uuid,uuid,text,uuid,uuid,uuid,bigint,text)','EXECUTE')))
 then raise exception 'SECRETARIAT_REVIEW_TASK_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- No runtime EXECUTE or policies are granted by this stage.

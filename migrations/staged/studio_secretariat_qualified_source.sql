-- STAGED, UNAPPLIED: locked qualification evidence only, never booking authority.
-- Uses the existing Studio read delegation and immutable follow-up receipt.
-- No runtime EXECUTE is granted. Slot, recipient, organizer and effect require
-- separate authoritative checks at their own transaction/effect boundaries.
-- "Sufficient" is the stored Studio internal-follow-up outcome only. It is
-- not an independent appointment qualification or an expression of consent.
do $guard$
begin
 if current_user <> 'crm_website_sales_metadata_owner' or current_user = session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
      (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or to_regprocedure('public.crm_lock_studio_service_delegation(uuid,uuid,text,text)') is null
   or to_regprocedure('public.crm_lock_studio_service_source_grant(uuid,uuid,text,text)') is null
   or to_regprocedure('public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamp with time zone)') is null
   or to_regprocedure('public.crm_studio_exact_keys(jsonb,text[])') is null
   or to_regprocedure('public.crm_studio_followup_uuid(text,uuid)') is null
 then raise exception 'SECRETARIAT_QUALIFIED_SOURCE_INSTALLER_REQUIRED' using errcode='42501';end if;
end $guard$;

-- Internal shared receipt check. It does not authenticate a Studio or
-- executor caller; each caller must first check and lock its own live source
-- and service authority, then recheck them after this helper returns.
create function public.crm_secretariat_followup_receipt_identity_core(p_command_bytes text,p_workspace uuid,p_project uuid,
 p_operation uuid,p_lead uuid,p_submission uuid,p_contact uuid,p_receipt uuid,p_not_after bigint,p_expected_outcome text) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare c jsonb;o jsonb;q jsonb;receipt record;lead record;submission record;task record;
begin
 if current_setting('session_replication_role')<>'origin'
   or p_workspace is distinct from '8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   or p_project is distinct from 'f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   or current_setting('app.tenant_id',true) is distinct from p_workspace::text
   or nullif(current_setting('app.actor_id',true),'') is null
   or p_operation is null or p_lead is null or p_submission is null or p_contact is null or p_receipt is null or p_not_after is null
   or p_command_bytes is null or octet_length(p_command_bytes)>16384
   or clock_timestamp()>=to_timestamp(p_not_after::double precision) then return false;end if;
 c:=p_command_bytes::jsonb;o:=c->'original';q:=c->'qualification';
 if c->>'contractVersion' is distinct from 'crm-studio-followup-v1'
   or public.crm_studio_exact_keys(c,array['contractVersion','original','expectedLeadVersion','qualification']) is not true
   or public.crm_studio_exact_keys(o,array['operationId','revision','payloadHash','leadId','submissionId','acceptedAt']) is not true
   or public.crm_studio_exact_keys(q,array['outcome','summary','missingInformation']) is not true
   or p_expected_outcome is null or p_expected_outcome not in ('sufficient_for_internal_follow_up','needs_information')
   or q->>'outcome' is distinct from p_expected_outcome
   or jsonb_typeof(q->'summary') is distinct from 'string' or jsonb_typeof(q->'missingInformation') is distinct from 'array'
   or coalesce(o->>'revision','') !~ '^[1-9][0-9]{0,9}$' or coalesce(c->>'expectedLeadVersion','') !~ '^[1-9][0-9]{0,15}$'
   or coalesce(o->>'payloadHash','') !~ '^[a-f0-9]{64}$'
   or (o->>'operationId')::uuid is distinct from p_operation or (o->>'leadId')::uuid is distinct from p_lead
   or (o->>'submissionId')::uuid is distinct from p_submission then return false;end if;
 select fs.id into submission from public.form_submissions fs where fs.workspace_id=p_workspace and fs.project_id=p_project
   and fs.id=p_submission and fs.lead_id=p_lead and fs.contact_id=p_contact
   and (fs.mode='test' or (p_expected_outcome='sufficient_for_internal_follow_up' and fs.mode='live')) for share;
 if not found then return false;end if;
 -- SELECT takes ACCESS SHARE until transaction end, preventing concurrent DDL
 -- that would disable or replace the immutable-receipt trigger. Row locking
 -- would require UPDATE privilege that the existing metadata owner lacks.
 select r.request_hash,r.response into receipt from public.crm_command_receipts r where r.id=p_receipt and r.workspace_id=p_workspace and r.project_id=p_project
   and r.operation='studio.followup.confirm' and r.resource_id=p_lead
   and r.idempotency_key=public.crm_studio_followup_uuid('crm-studio-followup-v1:effect',p_operation)::text
   and r.request_hash=encode(public.digest(convert_to(p_command_bytes,'UTF8'),'sha256'),'hex');
 if not found or receipt.response->>'status' is distinct from 'COMMITTED'
   or receipt.response->'receipt'->>'receiptId' is distinct from p_receipt::text
   or receipt.response->'receipt'->'original' is distinct from o
   or receipt.response->'receipt'->>'commandDigest' is distinct from receipt.request_hash
   or receipt.response->'receipt'->>'leadVersion' is distinct from ((c->>'expectedLeadVersion')::bigint+1)::text
   then return false;end if;
 if not exists(select 1 from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid=t.tgfoid
   where t.tgrelid='public.crm_command_receipts'::regclass and t.tgname='crm_immutable_guard'
   and not t.tgisinternal and t.tgtype=58 and t.tgenabled in ('O','A')
   and p.oid=to_regprocedure('public.crm_reject_immutable_mutation()')
   and p.prosrc=E'\nbegin raise exception using errcode=''55000'',message=''CRM command receipts and domain events are immutable''; end '
   and p.proconfig=array['search_path=pg_catalog, public']) then return false;end if;
 select l.version,l.metadata into lead from public.leads l where l.workspace_id=p_workspace and l.project_id=p_project and l.id=p_lead
   and l.contact_id=p_contact and l.data_classification='NOVALURE_INTERNAL' and l.data_purpose='crm_sales' for share;
 if not found or lead.version is distinct from (c->>'expectedLeadVersion')::bigint+1
   or lead.metadata#>'{studioFollowup,original}' is distinct from o
   or lead.metadata#>'{studioFollowup,qualification}' is distinct from q
   or lead.metadata#>>'{studioFollowup,commandDigest}' is distinct from receipt.request_hash
   or lead.metadata#>>'{studioFollowup,nextTaskId}' is distinct from receipt.response->'receipt'->>'nextTaskId' then return false;end if;
 select t.id into task from public.tasks t where t.id=(receipt.response->'receipt'->>'nextTaskId')::uuid
   and t.workspace_id=p_workspace and t.project_id=p_project and t.lead_id=p_lead and t.contact_id=p_contact
   and t.data_classification='NOVALURE_INTERNAL' and t.data_purpose='crm_sales' for share;
 if not found or clock_timestamp()>=to_timestamp(p_not_after::double precision) then return false;end if;
 return true;
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_followup_receipt_identity_core(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,text)
 from public,novalure_app,novalure_tenant_app;

-- Fixed-outcome wrappers cannot turn a historical needs-information result
-- into qualification. The latter is a synthetic-test identity check only;
-- neither wrapper authenticates its caller or creates a test decision.
create function public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)
returns boolean language sql volatile security definer set search_path=pg_catalog,public
as 'select public.crm_secretariat_followup_receipt_identity_core($1,$2,$3,$4,$5,$6,$7,$8,$9,''sufficient_for_internal_follow_up'')';
create function public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)
returns boolean language sql volatile security definer set search_path=pg_catalog,public
as 'select public.crm_secretariat_followup_receipt_identity_core($1,$2,$3,$4,$5,$6,$7,$8,$9,''needs_information'')';
revoke all on function public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint),
 public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)
 from public,novalure_app,novalure_tenant_app;

create function public.crm_secretariat_qualified_source(p_principal uuid,p_delegation uuid,p_source uuid,
 p_deployment text,p_revision text,p_command_bytes text,p_receipt uuid,p_not_after bigint) returns boolean
language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare c jsonb;o jsonb;q jsonb;g record;submission record;
  ws constant uuid:='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101';
  project constant uuid:='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2';
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or current_setting('app.tenant_id',true) is distinct from ws::text
   or p_principal is null or p_delegation is null or p_source is null or p_receipt is null or p_not_after is null
   or p_command_bytes is null or octet_length(p_command_bytes)>16384
   or clock_timestamp()>=to_timestamp(p_not_after::double precision) then return false;end if;
 c:=p_command_bytes::jsonb;o:=c->'original';q:=c->'qualification';
 if c->>'contractVersion' is distinct from 'crm-studio-followup-v1'
   or public.crm_studio_exact_keys(c,array['contractVersion','original','expectedLeadVersion','qualification']) is not true
   or public.crm_studio_exact_keys(o,array['operationId','revision','payloadHash','leadId','submissionId','acceptedAt']) is not true
   or public.crm_studio_exact_keys(q,array['outcome','summary','missingInformation']) is not true
   or q->>'outcome' is distinct from 'sufficient_for_internal_follow_up'
   or jsonb_typeof(q->'summary') is distinct from 'string' or jsonb_typeof(q->'missingInformation') is distinct from 'array'
   or coalesce(o->>'revision','') !~ '^[1-9][0-9]{0,9}$' or coalesce(c->>'expectedLeadVersion','') !~ '^[1-9][0-9]{0,15}$'
   or coalesce(o->>'payloadHash','') !~ '^[a-f0-9]{64}$' then return false;end if;
 select * into g from public.crm_lock_studio_service_delegation(p_principal,p_delegation,p_deployment,p_revision);
 if not found or g.workspace_id is distinct from ws or g.project_id is distinct from project or g.effect_authority_class is distinct from 'STUDIO_READ'
   or g.actor_user_id::text is distinct from current_setting('app.actor_id',true)
   or ('crm.studio.intake.confirm'=any(g.scopes)) is not true
   or public.crm_lock_studio_service_source_grant(p_principal,p_source,p_deployment,p_revision) is not true then return false;end if;
 select fs.id,fs.lead_id,fs.contact_id,fs.mode into submission from public.form_submissions fs
   where fs.workspace_id=ws and fs.project_id=project and fs.form_id=g.form_id
     and fs.id=(o->>'submissionId')::uuid and fs.lead_id=(o->>'leadId')::uuid and fs.mode in ('live','test') for share;
 if not found or submission.contact_id is null or public.crm_studio_source_transfer_matches(p_principal,p_source,ws,project,
   (o->>'operationId')::uuid,(o->>'revision')::integer,o->>'payloadHash',(o->>'leadId')::uuid,submission.id,
   p_deployment,p_revision,submission.mode,(o->>'acceptedAt')::timestamptz) is not true then return false;end if;
 if public.crm_secretariat_followup_receipt_matches(p_command_bytes,ws,project,(o->>'operationId')::uuid,
   submission.lead_id,submission.id,submission.contact_id,p_receipt,p_not_after) is not true then return false;end if;
 -- Recheck time-limited authority after all locks. TRUE is only a matched
 -- source snapshot in this transaction; it permits no calendar operation.
 perform 1 from public.crm_lock_studio_service_delegation(p_principal,p_delegation,p_deployment,p_revision)
   where effect_authority_class='STUDIO_READ' and workspace_id=ws and project_id=project
     and actor_user_id::text=current_setting('app.actor_id',true) and 'crm.studio.intake.confirm'=any(scopes);
 if not found or public.crm_lock_studio_service_source_grant(p_principal,p_source,p_deployment,p_revision) is not true
   or public.crm_studio_source_transfer_matches(p_principal,p_source,ws,project,(o->>'operationId')::uuid,
     (o->>'revision')::integer,o->>'payloadHash',submission.lead_id,submission.id,p_deployment,p_revision,
     submission.mode,(o->>'acceptedAt')::timestamptz) is not true or clock_timestamp()>=to_timestamp(p_not_after::double precision)
   then return false;end if;
 return true;
exception when others then return false;
end $fn$;
revoke all on function public.crm_secretariat_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint)
 from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
   execute 'revoke all on function public.crm_secretariat_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint) from novalure_secretariat_booking_executor';
   execute 'revoke all on function public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) from novalure_secretariat_booking_executor';
   execute 'revoke all on function public.crm_secretariat_followup_receipt_identity_core(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,text) from novalure_secretariat_booking_executor';
   execute 'revoke all on function public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where p.oid in ('public.crm_secretariat_qualified_source(uuid,uuid,uuid,text,text,text,uuid,bigint)'::regprocedure,
     'public.crm_secretariat_followup_receipt_matches(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)'::regprocedure,
     'public.crm_secretariat_followup_receipt_identity_core(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint,text)'::regprocedure,
     'public.crm_secretariat_followup_test_needs_information(text,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bigint)'::regprocedure)
     and a.privilege_type='EXECUTE' and a.grantee<>p.proowner)
   or exists(select 1 from pg_roles r where r.oid<>current_user::regrole and r.oid<>session_user::regrole
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
   raise exception 'SECRETARIAT_QUALIFIED_SOURCE_ACL_DENIED' using errcode='42501';end if;
end $acl$;

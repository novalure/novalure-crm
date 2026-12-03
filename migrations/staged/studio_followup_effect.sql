-- UNAPPLIED. Existing protected Sales metadata owner, after Studio IAM stages.
-- One narrow original-intake effect; no general project-write or Deal authority.
set local lock_timeout='5s';
do $guard$
begin
  if current_user<>'crm_website_sales_metadata_owner' or current_user=session_user
    or to_regprocedure('public.crm_lock_studio_service_delegation(uuid,uuid,text,text)') is null
    or to_regprocedure('public.crm_lock_studio_service_source_grant(uuid,uuid,text,text)') is null
  then raise exception 'STUDIO_FOLLOWUP_METADATA_OWNER_REQUIRED' using errcode='42501';end if;
end $guard$;
create function public.crm_studio_followup_uuid(p_domain text,p_operation uuid) returns uuid
language sql immutable set search_path=pg_catalog,public as $body$
  with bytes as(select encode(public.digest(convert_to(p_domain||':8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101:'||p_operation::text,'UTF8'),'sha256'),'hex') h)
  select(substr(h,1,8)||'-'||substr(h,9,4)||'-4'||substr(h,14,3)||'-'||
    substr('89ab',(strpos('0123456789abcdef',substr(h,17,1))-1)%4+1,1)||substr(h,18,3)||'-'||substr(h,21,12))::uuid from bytes
$body$;
create function public.crm_studio_exact_keys(p_value jsonb,p_keys text[]) returns boolean
language sql immutable set search_path=pg_catalog as $body$
  select jsonb_typeof(p_value)='object' and
    array(select jsonb_object_keys(case when jsonb_typeof(p_value)='object' then p_value else '{}'::jsonb end) order by 1)=
    array(select unnest(p_keys) order by 1)
$body$;
create function public.crm_studio_followup(p_principal uuid,p_grant uuid,p_source uuid,p_deployment text,p_revision text,
  p_mode text,p_command_bytes text,p_not_after bigint) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public as $body$
declare c jsonb;o jsonb;q jsonb;g record;s record;l record;t record;existing record;
  original_snapshot jsonb;facts jsonb;key uuid;correlation uuid;command_hash text;
  task_id uuid;receipt_id uuid;audit_id uuid;result jsonb;synthetic boolean;missing text;
  ws constant uuid:='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101';
  project constant uuid:='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2';
begin
  if session_user<>'novalure_app' or current_setting('app.tenant_id',true) is distinct from ws::text
    or p_not_after is null or clock_timestamp()>=to_timestamp(p_not_after::double precision)
    or p_mode is null or p_mode not in('read','execute','reconcile') or p_command_bytes is null or octet_length(p_command_bytes)>16384
  then raise exception 'STUDIO_FOLLOWUP_DENIED' using errcode='42501';end if;
  c:=p_command_bytes::jsonb;o:=c->'original';q:=c->'qualification';
  if c->>'contractVersion' is distinct from 'crm-studio-followup-v1'
    or public.crm_studio_exact_keys(c,case when p_mode='read' then array['contractVersion','original']
      else array['contractVersion','original','expectedLeadVersion','qualification'] end) is not true
    or public.crm_studio_exact_keys(o,array['operationId','revision','payloadHash','leadId','submissionId','acceptedAt']) is not true
    or(o->>'revision')!~'^[1-9][0-9]{0,9}$' or(o->>'payloadHash')!~'^[a-f0-9]{64}$'
  then raise exception 'STUDIO_FOLLOWUP_COMMAND_INVALID' using errcode='42501';end if;
  key:=public.crm_studio_followup_uuid('crm-studio-followup-v1:effect',(o->>'operationId')::uuid);
  correlation:=public.crm_studio_followup_uuid('crm-studio-followup-v1:correlation',(o->>'operationId')::uuid);
  command_hash:=encode(public.digest(convert_to(p_command_bytes,'UTF8'),'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('crm-command:'||ws::text||':'||key::text,0));
  select * into g from public.crm_lock_studio_service_delegation(p_principal,p_grant,p_deployment,p_revision);
  if not found or g.workspace_id<>ws or g.project_id<>project
    or(p_mode='read' and g.effect_authority_class is distinct from 'STUDIO_READ')
    or(p_mode='execute' and g.effect_authority_class is distinct from 'A1_HOST')
    or(p_mode='reconcile' and g.effect_authority_class is distinct from 'A1_RECOVERY')
    or g.actor_user_id::text is distinct from current_setting('app.actor_id',true)
    or not('crm.studio.intake.confirm'=any(g.scopes))
    or(p_mode='execute' and not('crm.studio.followup.task'=any(g.scopes)))
    or(p_mode<>'execute' and 'crm.studio.followup.task'=any(g.scopes))
    or not public.crm_lock_studio_service_source_grant(p_principal,p_source,p_deployment,p_revision)
  then raise exception 'STUDIO_FOLLOWUP_DENIED' using errcode='42501';end if;
  -- The server selects the original relationships. No contact, Company, Deal,
  -- task recipient, workspace, project or Form comes from the machine payload.
  select fs.id,fs.lead_id,fs.contact_id,fs.task_id,fs.mode into s from public.form_submissions fs
    where fs.workspace_id=ws and fs.project_id=project and fs.form_id=g.form_id
      and fs.id=(o->>'submissionId')::uuid and fs.lead_id=(o->>'leadId')::uuid and fs.mode in('live','test') for share of fs;
  if not found or s.contact_id is null or not public.crm_studio_source_transfer_matches(p_principal,p_source,ws,project,
    (o->>'operationId')::uuid,(o->>'revision')::integer,o->>'payloadHash',(o->>'leadId')::uuid,s.id,
    p_deployment,p_revision,s.mode,(o->>'acceptedAt')::timestamptz)
  then raise exception 'STUDIO_FOLLOWUP_ORIGINAL_UNCONFIRMED' using errcode='42501';end if;
  select snapshot_text into t from public.studio_enquiry_transfers where workspace_id=ws and state='accepted'
    and operation_id=(o->>'operationId')::uuid and revision=(o->>'revision')::integer and payload_hash=o->>'payloadHash'
    and lead_id=s.lead_id and submission_id=s.id and date_trunc('milliseconds',accepted_at)=(o->>'acceptedAt')::timestamptz;
  if not found or encode(public.digest(convert_to(t.snapshot_text,'UTF8'),'sha256'),'hex') is distinct from o->>'payloadHash'
  then raise exception 'STUDIO_FOLLOWUP_ORIGINAL_BYTES' using errcode='42501';end if;
  original_snapshot:=t.snapshot_text::jsonb;facts:=original_snapshot->'brief';synthetic:=s.mode='test';
  if(original_snapshot->>'syntheticTest')::boolean is distinct from synthetic or jsonb_typeof(facts) is distinct from 'object'
  then raise exception 'STUDIO_FOLLOWUP_ORIGINAL_FACTS' using errcode='42501';end if;
  -- Fresh authority precedes receipt lookup, but the original receipt precedes
  -- stale-version rejection: UNKNOWN never repeats the business write.
  if p_mode<>'read' then
    select id,actor_user_id,project_id,operation,resource_id,request_hash,response,audit_reference,correlation_id into existing
      from public.crm_command_receipts where workspace_id=ws and idempotency_key=key::text;
    if found then
      if existing.project_id<>project or existing.operation<>'studio.followup.confirm' or existing.resource_id<>s.lead_id
        or existing.request_hash<>command_hash or existing.correlation_id<>correlation
      then raise exception 'STUDIO_FOLLOWUP_COMMAND_CONFLICT' using errcode='23505';end if;
      -- Actor/key rotation may read the same purpose receipt only after current
      -- narrow authority for this exact original was established above.
      result:=jsonb_set(existing.response,'{receipt,replayed}','true'::jsonb);
      if clock_timestamp()>=to_timestamp(p_not_after::double precision) then raise exception 'STUDIO_AUTH_EXPIRED' using errcode='42501';end if;
      return result;
    end if;
    if p_mode='reconcile' then
      return jsonb_build_object('status','NOT_FOUND','persisted',false,'original',o,'commandDigest',command_hash);
    end if;
  end if;
  select id,contact_id,assigned_to_user_id,metadata,version into l from public.leads
    where workspace_id=ws and project_id=project and id=s.lead_id and contact_id=s.contact_id
      and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales' for update;
  if not found then raise exception 'STUDIO_FOLLOWUP_LEAD_SCOPE' using errcode='42501';end if;
  if p_mode='read' then
    return jsonb_build_object('data',jsonb_build_object('workspaceId',ws,'projectId',project,'original',o,
      'leadVersion',l.version,'qualificationFacts',facts));
  end if;
  if(c->>'expectedLeadVersion')::bigint is distinct from l.version then raise exception 'STUDIO_FOLLOWUP_LEAD_VERSION' using errcode='40001';end if;
  if public.crm_studio_exact_keys(q,array['outcome','summary','missingInformation']) is not true
    or q->>'outcome' is null or q->>'outcome' not in('needs_information','sufficient_for_internal_follow_up')
    or jsonb_typeof(q->'summary') is distinct from 'string' or length(btrim(q->>'summary')) not between 1 and 2000
    or jsonb_typeof(q->'missingInformation') is distinct from 'array' or jsonb_array_length(q->'missingInformation')>16
  then raise exception 'STUDIO_FOLLOWUP_QUALIFICATION_INVALID' using errcode='42501';end if;
  for missing in select jsonb_array_elements_text(q->'missingInformation') loop
    if missing is null or missing<>all(array['goals','projectType','existingUrl','company','industry','audience','pages','functions','languages','assets','timeline','budget','name','email','phone','contactMethod','appointmentKind'])
      or length(btrim(coalesce(facts->'values'->>missing,'')))<>0
    then raise exception 'STUDIO_FOLLOWUP_FACT_MISMATCH' using errcode='42501';end if;
  end loop;
  if(select count(*)<>count(distinct v) from jsonb_array_elements(q->'missingInformation') v)
    then raise exception 'STUDIO_FOLLOWUP_DUPLICATE_FACT' using errcode='42501';end if;
  if l.metadata ? 'studioFollowup' then raise exception 'STUDIO_FOLLOWUP_RECEIPT_REQUIRED' using errcode='23505';end if;
  if s.task_id is not null then
    select id,metadata into t from public.tasks where id=s.task_id and workspace_id=ws and project_id=project
      and lead_id=s.lead_id and contact_id=s.contact_id and data_classification='NOVALURE_INTERNAL' and data_purpose='crm_sales' for share;
    if not found or(synthetic and t.metadata#>>'{websiteSales,syntheticTest}' is distinct from 'true')
      then raise exception 'STUDIO_FOLLOWUP_EXISTING_TASK_UNCONFIRMED' using errcode='42501';end if;
    task_id:=t.id;
  else
    task_id:=public.gen_random_uuid();
    insert into public.tasks(id,workspace_id,project_id,contact_id,lead_id,owner_user_id,title,metadata,data_classification,data_purpose)
      values(task_id,ws,project,s.contact_id,s.lead_id,l.assigned_to_user_id,'Studio-Anfrage intern prüfen',
        jsonb_build_object('studioFollowup',jsonb_build_object('original',o,'commandDigest',command_hash,'qualification',q),
          'websiteSales',jsonb_build_object('syntheticTest',synthetic,'source','studio-intake','operationId',o->>'operationId')),
        'NOVALURE_INTERNAL','crm_sales');
  end if;
  update public.leads set metadata=metadata||jsonb_build_object('studioFollowup',jsonb_build_object('original',o,
    'commandDigest',command_hash,'qualification',q,'nextTaskId',task_id)),version=version+1,updated_at=clock_timestamp()
    where workspace_id=ws and id=s.lead_id and version=l.version;
  if not found then raise exception 'STUDIO_FOLLOWUP_LEAD_VERSION' using errcode='40001';end if;
  receipt_id:=public.gen_random_uuid();audit_id:=public.gen_random_uuid();
  result:=jsonb_build_object('status','COMMITTED','persisted',true,'auditReference',audit_id,'receipt',jsonb_build_object(
    'workspaceId',ws,'projectId',project,'original',o,'receiptId',receipt_id,'commandDigest',command_hash,
    'nextTaskId',task_id,'leadVersion',l.version+1,'replayed',false));
  insert into public.audit_logs(id,workspace_id,project_id,actor_user_id,action,entity_type,entity_id,after)
    values(audit_id,ws,project,g.actor_user_id,'studio.followup.confirm','crm_command',s.lead_id,
      jsonb_build_object('commandId',receipt_id,'commandDigest',command_hash,'original',o,'nextTaskId',task_id,'syntheticTest',synthetic));
  insert into public.crm_command_receipts(id,workspace_id,project_id,actor_user_id,operation,resource_id,idempotency_key,
    request_hash,response,audit_reference,correlation_id,data_classification,data_purpose)
    values(receipt_id,ws,project,g.actor_user_id,'studio.followup.confirm',s.lead_id,key::text,command_hash,result,audit_id,correlation,'NOVALURE_INTERNAL','crm_sales');
  insert into public.crm_domain_events(workspace_id,project_id,actor_user_id,event_type,resource_id,command_id,audit_reference,
    correlation_id,payload,data_classification,data_purpose)
    values(ws,project,g.actor_user_id,'studio.followup.confirmed',s.lead_id,receipt_id,audit_id,correlation,
      jsonb_build_object('original',o,'nextTaskId',task_id,'syntheticTest',synthetic),'NOVALURE_INTERNAL','crm_sales');
  perform public.crm_lock_studio_service_delegation(p_principal,p_grant,p_deployment,p_revision);
  if not found or not public.crm_lock_studio_service_source_grant(p_principal,p_source,p_deployment,p_revision)
    or not public.crm_studio_source_transfer_matches(p_principal,p_source,ws,project,(o->>'operationId')::uuid,
      (o->>'revision')::integer,o->>'payloadHash',s.lead_id,s.id,p_deployment,p_revision,s.mode,(o->>'acceptedAt')::timestamptz)
    or clock_timestamp()>=to_timestamp(p_not_after::double precision)
  then raise exception 'STUDIO_FOLLOWUP_AUTH_CHANGED' using errcode='42501';end if;
  return result;
end $body$;
revoke all on function public.crm_studio_followup_uuid(text,uuid),public.crm_studio_exact_keys(jsonb,text[])
  from public,novalure_app,novalure_tenant_app;
revoke all on function public.crm_studio_followup(uuid,uuid,uuid,text,text,text,text,bigint) from public,novalure_app;
grant execute on function public.crm_studio_followup(uuid,uuid,uuid,text,text,text,text,bigint) to novalure_tenant_app;

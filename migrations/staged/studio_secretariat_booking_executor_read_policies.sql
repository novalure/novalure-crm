-- DRAFT ONLY. Original table-owner phase. Adds only scoped SELECT and
-- lock-only RLS policies to the existing metadata owner, no grants or runtime
-- EXECUTE. Apply only inside an isolated/reviewed operator transaction.
do $guard$
declare t text; expected_hash text; meta oid:=to_regrole('crm_website_sales_metadata_owner');
begin
 if current_user<>session_user or meta is null or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER') or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or pg_has_role(meta,to_regrole('novalure_tenant_app')::oid,'MEMBER')
   or exists(select 1 from pg_auth_members m where m.member=meta)
   or exists(select 1 from pg_database d where d.datname=current_database() and d.datdba=meta)
   or to_regclass('public.crm_secretariat_booking_owner_decisions') is null
 then raise exception 'SECRETARIAT_EXECUTOR_READ_OWNER_REQUIRED' using errcode='42501';end if;
 foreach t in array array['booking_calendar_connections','booking_publication_assignments','booking_channel_sessions',
   'booking_channel_operations','booking_reservations','contacts'] loop
   expected_hash:=case t
     when 'booking_calendar_connections' then '879a7c0866ad03d9f4c3127c34c4c8f259f2c480c98a6d9c47b93d198a1b17fa'
     when 'booking_publication_assignments' then 'd5afc2d38c7c4921c8558711d303026117a6aac467f50a57352226ce912fb2a2'
     when 'booking_channel_sessions' then '85721c919b5747d88690ef577876f1f99ce999b07d0572a079ac78856f454da4'
     when 'booking_channel_operations' then '1636cc43ab62a1637c4117310050db7724f55b6fa86f0d625a74038c5997c6ef'
     when 'booking_reservations' then '921e9aa7e2d34a4fea3d393a39c9ab69f16f2fdae0c130a21aca01d21799a15e'
     when 'contacts' then '94c04f75b5d4a85f7c61d376c5810daeb12407a3bb09f62e0f7beee2dd8d3bdc' end;
   if not exists(select 1 from pg_class where oid=to_regclass('public.'||t) and relowner=current_user::regrole
     and relrowsecurity and relforcerowsecurity)
     or exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||t) and a.attnum>0 and not a.attisdropped
       and a.attname<>'id' and has_column_privilege(meta,a.attrelid,a.attnum,'UPDATE'))
     or not has_column_privilege(meta,'public.'||t,'id','UPDATE')
     or not exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||t)
       and p.polname='secretariat_pilot_read' and p.polcmd='r' and p.polpermissive and p.polroles=array[meta]
       and p.polwithcheck is null and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected_hash)
     or not exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||t)
       and p.polname='secretariat_pilot_lock' and p.polcmd='w' and p.polpermissive and p.polroles=array[meta]
       and pg_get_expr(p.polwithcheck,p.polrelid)='false'
       and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected_hash)
     or exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||t) and p.polcmd in('*','w','r')
       and (0=any(p.polroles) or meta=any(p.polroles))
       and not coalesce((p.polname in('secretariat_pilot_read','secretariat_pilot_lock')
         and p.polroles=array[meta] and p.polpermissive
         and ((p.polname='secretariat_pilot_read' and p.polcmd='r' and p.polwithcheck is null)
           or (p.polname='secretariat_pilot_lock' and p.polcmd='w' and pg_get_expr(p.polwithcheck,p.polrelid)='false'))
         and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected_hash)
         or (t='contacts' and p.polname='web_expose_owner_read' and p.polcmd='r' and p.polpermissive
           and p.polroles=array[0::oid] and p.polwithcheck is null
           and btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')) in (
            '(CURRENT_USER = pg_get_userbyid(( SELECT pg_class.relowner FROM pg_class WHERE (pg_class.oid = (''contacts''::regclass)::oid))))',
            '(CURRENT_USER = pg_get_userbyid(( SELECT pg_class.relowner FROM pg_class WHERE (pg_class.oid = (''public.contacts''::regclass)::oid))))')),false))
   then raise exception 'SECRETARIAT_EXECUTOR_READ_PROFILE_DENIED' using errcode='42501';end if;
 end loop;
end $guard$;

do $policies$
declare v record; scoped text; matchrow text;
begin
 scoped:=$expr$g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid and g.appointment_kind='teams'
   and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
   and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp()
   and exists(select 1 from public.crm_secretariat_booking_owner_decisions d where d.grant_id=g.id and d.decision_id=g.decision_id)$expr$;
 for v in select * from (values
  ('booking_calendar_connections',$match$g.workspace_id=booking_calendar_connections.workspace_id and g.organizer_id=booking_calendar_connections.user_id and g.connection_id=booking_calendar_connections.id$match$),
  ('booking_publication_assignments',$match$g.workspace_id=booking_publication_assignments.workspace_id and g.organizer_id=booking_publication_assignments.organizer_id and g.appointment_type_id=booking_publication_assignments.id and g.publication_id=booking_publication_assignments.publication_id$match$),
  ('booking_channel_sessions',$match$g.workspace_id=booking_channel_sessions.workspace_id and g.organizer_id=booking_channel_sessions.organizer_id and g.publication_id=booking_channel_sessions.publication_id and g.publication_revision=booking_channel_sessions.publication_revision and g.appointment_type_id=booking_channel_sessions.assignment_id and exists(select 1 from public.crm_secretariat_booking_pilot_sessions b where b.grant_id=g.id and b.session_id=booking_channel_sessions.id)$match$),
  ('booking_channel_operations',$match$g.workspace_id=booking_channel_operations.workspace_id and g.organizer_id=booking_channel_operations.organizer_id and exists(select 1 from public.crm_secretariat_booking_pilot_sessions b where b.grant_id=g.id and b.session_id=booking_channel_operations.session_id)$match$),
  ('booking_reservations',$match$g.workspace_id=booking_reservations.workspace_id and g.organizer_id=booking_reservations.organizer_id and exists(select 1 from public.booking_channel_operations o join public.crm_secretariat_booking_pilot_sessions b on b.session_id=o.session_id where b.grant_id=g.id and o.workspace_id=booking_reservations.workspace_id and o.organizer_id=booking_reservations.organizer_id and o.booking_id=booking_reservations.id)$match$),
  ('contacts',$match$g.workspace_id=contacts.workspace_id and g.target_contact_id=contacts.id$match$)
 ) as definitions(relation_name,row_match) loop
   matchrow:=format('exists(select 1 from public.crm_secretariat_booking_pilot_grants g where %s and %s)',scoped,v.row_match);
   execute format('create policy secretariat_executor_read on public.%I for select to crm_website_sales_metadata_owner using(%s)',v.relation_name,matchrow);
   execute format('create policy secretariat_executor_lock on public.%I for update to crm_website_sales_metadata_owner using(%s) with check(false)',v.relation_name,matchrow);
 end loop;
end $policies$;
-- No column privileges or session issuance are supplied by this stage.

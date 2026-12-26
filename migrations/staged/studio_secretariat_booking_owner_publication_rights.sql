-- DRAFT ONLY. Separate human-Owner read/lock policies for one pilot
-- publication. No existing policy is replaced and no runtime role gets
-- authority. The installer remains closed pending exact policy/ACL checks.
do $guard$
declare meta oid:=to_regrole('crm_website_sales_metadata_owner'); identity_owner oid:=to_regrole('crm_website_sales_service_identity_owner');
begin
 if current_user<>session_user or meta is null or identity_owner is null
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not exists(select 1 from pg_class where oid='public.booking_publications'::regclass and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
   or to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)') is null
   or exists(select 1 from pg_auth_members where member=meta)
   or exists(select 1 from pg_auth_members where roleid=meta and member<>current_user::regrole)
   or coalesce(pg_has_role(to_regrole('novalure_app'),meta,'MEMBER'),false)
   or coalesce(pg_has_role(to_regrole('novalure_tenant_app'),meta,'MEMBER'),false)
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor'),meta,'MEMBER'),false)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,meta) and not r.rolsuper and pg_has_role(r.oid,meta,'MEMBER'))
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,identity_owner) and not r.rolsuper and pg_has_role(r.oid,identity_owner,'MEMBER'))
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,identity_owner,meta) and not r.rolsuper
     and has_function_privilege(r.oid,'public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)','EXECUTE'))
   or not exists(select 1 from pg_proc f where f.oid=to_regprocedure('public.crm_secretariat_booking_owner_publication_identity(uuid,uuid,uuid,uuid)')
     and f.proowner=identity_owner and f.prosecdef and not f.proleakproof and f.provolatile='v' and f.proparallel='u'
     and f.prorettype='boolean'::regtype and f.pronargs=4 and f.proconfig=ARRAY['search_path=pg_catalog, public']
     and f.prolang=(select oid from pg_language where lanname='plpgsql')
     and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='b4bcd51ef7228ac7fa52f47039074d1861e2f59ef6a2f2cc9f525b718bc4f177'
     and has_function_privilege(meta,f.oid,'EXECUTE')
     and not exists(select 1 from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a where a.grantee not in(f.proowner,meta))) then
  raise exception 'SECRETARIAT_OWNER_PUBLICATION_PROFILE_DENIED' using errcode='42501';end if;
 if has_table_privilege(meta,'public.booking_publications','INSERT,DELETE,TRUNCATE,TRIGGER')
   or exists(select 1 from pg_attribute a where a.attrelid='public.booking_publications'::regclass and a.attnum>0 and not a.attisdropped
     and ((has_column_privilege(meta,a.attrelid,a.attnum,'SELECT') and a.attname not in('id','workspace_id','enabled','config','revision'))
       or (has_column_privilege(meta,a.attrelid,a.attnum,'UPDATE') and a.attname<>'id')
       or has_column_privilege(meta,a.attrelid,a.attnum,'INSERT')))
   or not has_column_privilege(meta,'public.booking_publications','config','SELECT')
   or not has_column_privilege(meta,'public.booking_publications','revision','SELECT')
   or not has_column_privilege(meta,'public.booking_publications','id','UPDATE')
   or (select count(*) from pg_policy x where x.polrelid='public.booking_publications'::regclass
     and (0=any(x.polroles) or meta=any(x.polroles)))<>2
   or exists(select 1 from pg_policy x where x.polrelid='public.booking_publications'::regclass and (0=any(x.polroles) or meta=any(x.polroles))
    and not coalesce((x.polroles=ARRAY[meta] and x.polpermissive and x.polqual is not null
      and ((x.polname='secretariat_issuer_publication_read' and x.polcmd='r' and x.polwithcheck is null)
        or (x.polname='secretariat_issuer_publication_lock' and x.polcmd='w' and pg_get_expr(x.polwithcheck,x.polrelid)='false'))
      and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(x.polqual,x.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')='27eeea47dad20a6efb3372d8a272590ad383f7668f5f360485952e7779020da3'),false)) then
  raise exception 'SECRETARIAT_OWNER_PUBLICATION_EXISTING_PROFILE_DENIED' using errcode='42501';end if;
 -- Awaiting independent exact existing-policy/column-ACL pinning and tests.
 -- Exact direct, non-delegable predecessor grants made by the table owner.
 if session_user <> 'neondb_owner' or current_database() <> 'neondb'
    or exists (select 1 from pg_catalog.pg_class c
      cross join lateral pg_catalog.aclexplode(c.relacl) g
      where c.oid='public.booking_publications'::regclass and g.grantee in (0,meta))
    or exists (select 1 from pg_catalog.pg_attribute a
      cross join lateral pg_catalog.aclexplode(a.attacl) g
      where a.attrelid='public.booking_publications'::regclass and a.attnum>0 and not a.attisdropped
        and g.grantee in (0,meta) and (g.grantee<>meta or g.grantor<>current_user::regrole
          or g.is_grantable or not ((g.privilege_type='SELECT' and a.attname in ('config','enabled','id','revision','workspace_id'))
            or (g.privilege_type='UPDATE' and a.attname='id'))))
    or (select count(*) from pg_catalog.pg_attribute a
      cross join lateral pg_catalog.aclexplode(a.attacl) g
      where a.attrelid='public.booking_publications'::regclass and a.attnum>0 and not a.attisdropped
        and g.grantee=meta) <> 6 then
  raise exception 'SECRETARIAT_OWNER_PUBLICATION_ACL_PROFILE_DENIED' using errcode='42501';
 end if;
end $guard$;

do $policies$
declare scoped text:=$scope$exists(select 1 from public.crm_secretariat_booking_pilot_grants g
 where g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'::uuid
   and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'::uuid
   and g.id::text=current_setting('app.secretariat_owner_grant',true)
   and g.workspace_id=booking_publications.workspace_id and g.publication_id=booking_publications.id
   and g.publication_revision=booking_publications.revision and g.revoked_at is null
   and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp()
   and public.crm_secretariat_booking_owner_publication_identity(g.workspace_id,
      nullif(current_setting('app.actor_id',true),'')::uuid,
      nullif(current_setting('app.secretariat_owner_identity',true),'')::uuid,
      nullif(current_setting('app.secretariat_owner_session',true),'')::uuid))$scope$;
begin
 execute format('create policy secretariat_owner_publication_read on public.booking_publications for select to crm_website_sales_metadata_owner using(%s)',scoped);
 execute format('create policy secretariat_owner_publication_lock on public.booking_publications for update to crm_website_sales_metadata_owner using(%s) with check(false)',scoped);
 -- Restrictive policies fence the exact Owner grant even if another existing
 -- permissive service/Organizer policy would otherwise match the same row.
 execute format('create policy secretariat_owner_publication_read_fence on public.booking_publications as restrictive for select to crm_website_sales_metadata_owner using((session_user<>''novalure_app'' or nullif(current_setting(''app.secretariat_owner_grant'',true),'''') is null) or (%s))',scoped);
 execute format('create policy secretariat_owner_publication_lock_fence on public.booking_publications as restrictive for update to crm_website_sales_metadata_owner using((session_user<>''novalure_app'' or nullif(current_setting(''app.secretariat_owner_grant'',true),'''') is null) or (%s)) with check((session_user<>''novalure_app'' or nullif(current_setting(''app.secretariat_owner_grant'',true),'''') is null) or (%s))',scoped,scoped);
end $policies$;

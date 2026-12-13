-- DRAFT ONLY. Original table-owner stage, before executor read policies.
-- Adds only SELECT(token_hash) to metadata owner under the exact preexisting
-- organizer-scoped FORCE-RLS profile. This is not a runtime grant.
do $guard$
declare meta oid:=to_regrole('crm_website_sales_metadata_owner');
  rel oid:=to_regclass('public.booking_channel_sessions');
  expected text:='85721c919b5747d88690ef577876f1f99ce999b07d0572a079ac78856f454da4';
begin
 if current_user<>session_user or meta is null or rel is null
   or to_regrole('novalure_app') is null or to_regrole('novalure_tenant_app') is null
   or not exists(select 1 from pg_roles where oid=meta and not(rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=meta)
   or exists(select 1 from pg_database where datname=current_database() and datdba=meta)
   or pg_has_role(to_regrole('novalure_app')::oid,meta,'MEMBER')
   or pg_has_role(to_regrole('novalure_tenant_app')::oid,meta,'MEMBER')
   or coalesce(pg_has_role(to_regrole('novalure_secretariat_booking_executor')::oid,meta,'MEMBER'),false)
   or not exists(select 1 from pg_class where oid=rel and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
   or has_column_privilege(meta,rel,'token_hash','SELECT')
   or not exists(select 1 from pg_policy p where p.polrelid=rel and p.polname='secretariat_pilot_read'
     and p.polcmd='r' and p.polpermissive and p.polroles=array[meta] and p.polwithcheck is null
     and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected)
   or not exists(select 1 from pg_policy p where p.polrelid=rel and p.polname='secretariat_pilot_lock'
     and p.polcmd='w' and p.polpermissive and p.polroles=array[meta] and pg_get_expr(p.polwithcheck,p.polrelid)='false'
     and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected)
   or exists(select 1 from pg_policy p where p.polrelid=rel and p.polcmd in('*','r','w') and (0=any(p.polroles) or meta=any(p.polroles))
     and not coalesce(p.polname in('secretariat_pilot_read','secretariat_pilot_lock') and p.polroles=array[meta] and p.polpermissive
       and ((p.polname='secretariat_pilot_read' and p.polcmd='r' and p.polwithcheck is null)
         or (p.polname='secretariat_pilot_lock' and p.polcmd='w' and pg_get_expr(p.polwithcheck,p.polrelid)='false'))
       and encode(public.digest(convert_to(btrim(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')=expected,false))
 then raise exception 'SECRETARIAT_SESSION_HASH_ACL_DENIED' using errcode='42501';end if;
end $guard$;
grant select(token_hash) on public.booking_channel_sessions to crm_website_sales_metadata_owner;

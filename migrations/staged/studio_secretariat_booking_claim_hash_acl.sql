-- DRAFT ONLY. Original table-owner stage, before executor read policies.
-- Adds exactly one SELECT column to the existing metadata owner, subject to
-- its already reviewed organizer-scoped FORCE-RLS policies. No runtime grant.
do $guard$
declare meta oid:=to_regrole('crm_website_sales_metadata_owner');
  rel oid:=to_regclass('public.booking_channel_operations');
  expected text:='1636cc43ab62a1637c4117310050db7724f55b6fa86f0d625a74038c5997c6ef';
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
   or has_column_privilege(meta,rel,'request_hash','SELECT')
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
 then raise exception 'SECRETARIAT_CLAIM_HASH_ACL_DENIED' using errcode='42501';end if;
end $guard$;
grant select(request_hash) on public.booking_channel_operations to crm_website_sales_metadata_owner;

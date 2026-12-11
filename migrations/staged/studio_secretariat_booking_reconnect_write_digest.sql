-- DRAFT ONLY. Pure, private canonical digest; no access to Connection rows,
-- authentication, OAuth state, grants, signing or writes is supplied here.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
   or not has_schema_privilege(current_user,'public','CREATE')
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_RECONNECT_DIGEST_INSTALLER_DENIED' using errcode='42501';end if;
end $guard$;
create function public.crm_booking_reconnect_write_digest(p jsonb) returns text
language plpgsql immutable security definer set search_path=pg_catalog,public as $fn$
declare out_bytes bytea:=convert_to('booking-microsoft-reconnect-write-v1','UTF8')||decode('00','hex');
 k text; v text; a jsonb; e jsonb; n integer;
begin
 if jsonb_typeof(p) is distinct from 'object' then return null;end if;
 if (select count(*) from jsonb_object_keys(p))<>15 then return null;end if;
 foreach k in array array['workspaceId','userId','connectionId','provider','status','accountId','accountLabel','encryptedTokens','expiresAt'] loop
  if jsonb_typeof(p->k) is distinct from 'string' then return null;end if;
  v:=p->>k;n:=octet_length(convert_to(v,'UTF8'));
  if n=0 or n>(case k when 'encryptedTokens' then 131072 when 'accountLabel' then 2048 else 8192 end) then return null;end if;
  if k in ('workspaceId','userId','connectionId') and v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null;end if;
  if k='accountId' and v !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null;end if;
  if (k='provider' and v<>'microsoft') or (k='status' and v<>'connected') then return null;end if;
  if k='expiresAt' then
   if v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' or left(v,4)='0000' then return null;end if;
   begin
    if to_char(v::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>v then return null;end if;
   exception when datetime_field_overflow or invalid_datetime_format then return null;end;
  end if;
  out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
  if octet_length(out_bytes)>1048576 then return null;end if;
 end loop;
 if jsonb_typeof(p->'scopes') is distinct from 'array' then return null;end if;
 if jsonb_array_length(p->'scopes')>256 then return null;end if;
 a:=p->'scopes';out_bytes:=out_bytes||convert_to('a','UTF8')||int4send(jsonb_array_length(a));
 for e in select value from jsonb_array_elements(a) with ordinality as x(value,ord) order by ord loop
  if jsonb_typeof(e) is distinct from 'string' then return null;end if;v:=e#>>'{}';n:=octet_length(convert_to(v,'UTF8'));
  if n=0 or n>2048 then return null;end if;out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
  if octet_length(out_bytes)>1048576 then return null;end if;
 end loop;
 if jsonb_typeof(p->'calendars') is distinct from 'array' then return null;end if;
 if jsonb_array_length(p->'calendars')>2000 then return null;end if;
 a:=p->'calendars';out_bytes:=out_bytes||convert_to('a','UTF8')||int4send(jsonb_array_length(a));
 for e in select value from jsonb_array_elements(a) with ordinality as x(value,ord) order by ord loop
  if jsonb_typeof(e) is distinct from 'object' then return null;end if;
  if (select count(*) from jsonb_object_keys(e))<>7 then return null;end if;
  foreach k in array array['id','name'] loop
   if jsonb_typeof(e->k) is distinct from 'string' then return null;end if;v:=e->>k;n:=octet_length(convert_to(v,'UTF8'));
   if (k='id' and (n=0 or n>8192)) or (k='name' and n>2000) then return null;end if;
   out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
   if octet_length(out_bytes)>1048576 then return null;end if;
  end loop;
  foreach k in array array['canRead','canWrite','teamsSupported','meetSupported','protectedReadOnly'] loop
   if jsonb_typeof(e->k) is distinct from 'boolean' then return null;end if;
   out_bytes:=out_bytes||convert_to(case when (e->>k)::boolean then 't' else 'f' end,'UTF8');
   if octet_length(out_bytes)>1048576 then return null;end if;
  end loop;
 end loop;
 if p->'writeCalendarId'='null'::jsonb then out_bytes:=out_bytes||convert_to('n','UTF8');
 elsif jsonb_typeof(p->'writeCalendarId')='string' then
  v:=p->>'writeCalendarId';n:=octet_length(convert_to(v,'UTF8'));if n=0 or n>8192 then return null;end if;
  out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
 else return null;end if;
 if octet_length(out_bytes)>1048576 then return null;end if;
 if jsonb_typeof(p->'conflictCalendarIds') is distinct from 'array' then return null;end if;
 if jsonb_array_length(p->'conflictCalendarIds')>2000 then return null;end if;
 a:=p->'conflictCalendarIds';out_bytes:=out_bytes||convert_to('a','UTF8')||int4send(jsonb_array_length(a));
 for e in select value from jsonb_array_elements(a) with ordinality as x(value,ord) order by ord loop
  if jsonb_typeof(e) is distinct from 'string' then return null;end if;v:=e#>>'{}';n:=octet_length(convert_to(v,'UTF8'));
  if n=0 or n>8192 then return null;end if;out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
  if octet_length(out_bytes)>1048576 then return null;end if;
 end loop;
 if p->'errorCode'='null'::jsonb then out_bytes:=out_bytes||convert_to('n','UTF8');
 elsif jsonb_typeof(p->'errorCode')='string' then
  v:=p->>'errorCode';n:=octet_length(convert_to(v,'UTF8'));if n>2048 then return null;end if;
  out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(n)||convert_to(v,'UTF8');
 else return null;end if;
 if octet_length(out_bytes)>1048576 then return null;end if;
 v:=p->>'revision';
 if jsonb_typeof(p->'revision') is distinct from 'number' or coalesce(v,'') !~ '^[1-9][0-9]{0,15}$' then return null;end if;
 if v::numeric>9007199254740991 then return null;end if;
 out_bytes:=out_bytes||convert_to('s','UTF8')||int4send(octet_length(v))||convert_to(v,'UTF8');
 if octet_length(out_bytes)>1048576 then return null;end if;
 return encode(public.digest(out_bytes,'sha256'),'hex');
end $fn$;
revoke all on function public.crm_booking_reconnect_write_digest(jsonb) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_reconnect_write_digest(jsonb) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_reconnect_write_digest(jsonb)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_reconnect_write_digest(jsonb)','EXECUTE')) then
  raise exception 'BOOKING_RECONNECT_DIGEST_ACL_DENIED' using errcode='42501';end if;
end $acl$;

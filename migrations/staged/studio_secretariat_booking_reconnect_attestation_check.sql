-- DRAFT ONLY. Private byte/MAC check for the future atomic reconnect writer.
-- This does not establish an authenticated Organizer session, consume an OAuth
-- state, write a Connection, issue an identity or grant any runtime access.
do $guard$ begin
 if current_user <> 'crm_booking_reconnect_writer_owner' or current_user=session_user
   or not exists(select 1 from pg_roles where rolname=current_user and not
     (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or not has_schema_privilege(current_user,'public','CREATE')
   or not has_function_privilege(current_user,'public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE')
   or not exists(select 1 from pg_proc f join pg_language l on l.oid=f.prolang
     where f.oid='public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)'::regprocedure
       and f.proowner=to_regrole('crm_booking_reconnect_attestation_owner')
       and f.prosecdef and not f.proisstrict and f.provolatile='v' and f.proparallel='u'
       and f.prorettype='boolean'::regtype and f.pronargdefaults=0 and f.provariadic=0
       and l.lanname='plpgsql' and f.proconfig=array['search_path=pg_catalog, public']::text[]
       and encode(public.digest(convert_to(btrim(regexp_replace(f.prosrc,'[[:space:]]+',' ','g')),'UTF8'),'sha256'),'hex')
         ='f5d45188acb4d0fe8902794dd204dc2b7a6e8ceba8d7bbc2ac580b0a80f1b26f')
   or exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
     where f.oid='public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)'::regprocedure
       and a.grantee not in(f.proowner,current_user::regrole))
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole,to_regrole('crm_booking_reconnect_attestation_owner'))
     and not r.rolsuper and has_function_privilege(r.oid,'public.crm_booking_reconnect_verify_mac(uuid,uuid,uuid,bytea,bytea)','EXECUTE'))
   or exists(select 1 from pg_auth_members where member=current_user::regrole)
   or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
     and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER')) then
  raise exception 'BOOKING_RECONNECT_CHECK_INSTALLER_DENIED' using errcode='42501';end if;
end $guard$;

create function public.crm_booking_reconnect_check_attestation(p_payload bytea,p_mac bytea)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare j jsonb; k text; v text; canonical text; now_seconds numeric;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin'
   or p_payload is null or octet_length(p_payload)>8192 or p_mac is null or octet_length(p_mac)<>32 then return false;end if;
 begin j:=convert_from(p_payload,'UTF8')::jsonb;
 exception when character_not_in_repertoire or invalid_text_representation then return false;end;
 if jsonb_typeof(j) is distinct from 'object' then return false;end if;
 if (select count(*) from jsonb_object_keys(j))<>19 or j->>'action' is distinct from 'reconnect' then return false;end if;
 foreach k in array array['keyId','workspaceId','userId','authSessionId','connectionId','tenantId','objectId','accountId'] loop
  if jsonb_typeof(j->k) is distinct from 'string' or coalesce(j->>k,'') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false;end if;
 end loop;
 foreach k in array array['stateHash','nonceHash','writePayloadHash'] loop
  if jsonb_typeof(j->k) is distinct from 'string' or coalesce(j->>k,'') !~ '^[0-9a-f]{64}$' then return false;end if;
 end loop;
 if jsonb_typeof(j->'subject') is distinct from 'string' or coalesce(j->>'subject','') !~ '^[A-Za-z0-9._~-]{1,255}$'
   or jsonb_typeof(j->'targetProject') is distinct from 'string' or coalesce(j->>'targetProject','') !~ '^[A-Za-z0-9_-]{1,128}$'
   or jsonb_typeof(j->'targetBranch') is distinct from 'string' or coalesce(j->>'targetBranch','') !~ '^[A-Za-z0-9_-]{1,128}$'
   or j->>'accountId' is distinct from j->>'objectId' then return false;end if;
 foreach k in array array['expectedRevision','newRevision','issuedAt','expiresAt'] loop
  v:=j->>k;
  if jsonb_typeof(j->k) is distinct from 'number' or coalesce(v,'') !~ '^(0|[1-9][0-9]{0,15})$'
    or v::numeric>9007199254740991 then return false;end if;
 end loop;
 if (j->>'expectedRevision')::numeric<1 or (j->>'newRevision')::numeric<>(j->>'expectedRevision')::numeric+1
   or (j->>'expiresAt')::numeric<=(j->>'issuedAt')::numeric
   or (j->>'expiresAt')::numeric-(j->>'issuedAt')::numeric>60 then return false;end if;
 now_seconds:=extract(epoch from clock_timestamp());
 if now_seconds<(j->>'issuedAt')::numeric or now_seconds>=(j->>'expiresAt')::numeric then return false;end if;
 -- All string fields have the restricted ASCII form above. Thus this explicit
 -- order and quoting exactly matches the TypeScript JSON byte contract.
 canonical:='{"action":"reconnect","keyId":"'||(j->>'keyId')||'","workspaceId":"'||(j->>'workspaceId')
  ||'","userId":"'||(j->>'userId')||'","authSessionId":"'||(j->>'authSessionId')
  ||'","connectionId":"'||(j->>'connectionId')||'","expectedRevision":'||(j->>'expectedRevision')
  ||',"newRevision":'||(j->>'newRevision')||',"tenantId":"'||(j->>'tenantId')||'","objectId":"'||(j->>'objectId')
  ||'","subject":"'||(j->>'subject')||'","accountId":"'||(j->>'accountId')||'","stateHash":"'||(j->>'stateHash')
  ||'","nonceHash":"'||(j->>'nonceHash')||'","writePayloadHash":"'||(j->>'writePayloadHash')
  ||'","targetProject":"'||(j->>'targetProject')||'","targetBranch":"'||(j->>'targetBranch')
  ||'","issuedAt":'||(j->>'issuedAt')||',"expiresAt":'||(j->>'expiresAt')||'}';
 if convert_to(canonical,'UTF8') is distinct from p_payload then return false;end if;
 if not public.crm_booking_reconnect_verify_mac((j->>'keyId')::uuid,(j->>'workspaceId')::uuid,
   (j->>'userId')::uuid,p_payload,p_mac) then return false;end if;
 -- MAC verifier can wait on the key row. Recheck the attestation deadline.
 return extract(epoch from clock_timestamp())<(j->>'expiresAt')::numeric;
end $fn$;
revoke all on function public.crm_booking_reconnect_check_attestation(bytea,bytea) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_reconnect_check_attestation(bytea,bytea) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
   where f.oid='public.crm_booking_reconnect_check_attestation(bytea,bytea)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_reconnect_check_attestation(bytea,bytea)','EXECUTE')) then
  raise exception 'BOOKING_RECONNECT_CHECK_ACL_DENIED' using errcode='42501';end if;
end $acl$;

-- DRAFT ONLY. Locks a separate start Grant and its actual Connection while a
-- protected host verifies OIDC and Ed25519. This key is not authority.
do $guard$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
  or not has_schema_privilege(current_user,'public','CREATE')
  or not exists(select 1 from pg_roles where rolname=current_user and not
   (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
  or exists(select 1 from pg_auth_members where member=current_user::regrole)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole)
   and not r.rolsuper and pg_has_role(r.oid,current_user::regrole,'MEMBER'))
  or to_regclass('public.crm_secretariat_booking_refresh_start_grants') is null then
  raise exception 'BOOKING_REFRESH_START_LOCK_INSTALLER_DENIED' using errcode='42501';end if;
 if exists (
    select 1 from unnest(array['start_grants','start_nonces']) required(name)
    left join pg_class c on c.oid=to_regclass('public.crm_secretariat_booking_refresh_'||required.name)
    where c.oid is null or c.relkind<>'r' or c.relowner<>current_user::regrole
      or not c.relrowsecurity or not c.relforcerowsecurity
      or not exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and k.convalidated)
      or exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a where a.grantee<>c.relowner)
      or exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attacl is not null)
      or (select count(*) from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal and t.tgenabled='A')<>2
  )
  or not exists(select 1 from pg_attribute a where a.attrelid='public.crm_secretariat_booking_refresh_start_grants'::regclass
    and a.attname='ciphertext_hash' and a.attnotnull and a.atttypid='text'::regtype and not a.attisdropped) then
  raise exception 'BOOKING_REFRESH_START_LOCK_NOT_QUALIFIED' using errcode='42501';
 end if;
end $guard$;
create function public.crm_booking_refresh_start_lock(p_principal uuid,p_grant uuid,p_connection uuid,p_revision bigint,p_expires bigint)
returns text language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare g record; c record; key_bytes bytea; now_epoch numeric;
begin
 now_epoch:=extract(epoch from clock_timestamp());
 if session_user<>'novalure_secretariat_booking_executor' or current_setting('session_replication_role')<>'origin'
  or p_principal is null or p_grant is null or p_connection is null or p_revision is null or p_revision<1
  or p_expires is null or p_expires<=now_epoch or p_expires>now_epoch+300 then return null;end if;
 select * into g from public.crm_secretariat_booking_refresh_start_grants x
  where x.id=p_grant and x.principal_id=p_principal and x.connection_id=p_connection and x.connection_revision=p_revision
   and x.workspace_id::text=current_setting('app.tenant_id',true) and x.actor_user_id::text=current_setting('app.actor_id',true)
   and x.revoked_at is null and x.not_before<=clock_timestamp() and x.expires_at>=to_timestamp(p_expires::double precision) for share;
 if not found then return null;end if;
 -- Preserve the shared-workspace then exclusive-Organizer order used by the
 -- existing Booking core before locking the Connection row.
 perform pg_advisory_xact_lock_shared(hashtextextended('booking-workspace:'||g.workspace_id::text,0));
 perform pg_advisory_xact_lock(hashtextextended('booking:'||g.workspace_id::text||':'||g.organizer_id::text,0));
 perform set_config('app.booking_refresh_owner_id',g.organizer_id::text,true);
 perform set_config('app.booking_refresh_connection_id',g.connection_id::text,true);
 select id,workspace_id,user_id,revision,status,encrypted_tokens into c from public.booking_calendar_connections
  where id=g.connection_id and workspace_id=g.workspace_id and user_id=g.organizer_id and provider='microsoft'
   and revision=p_revision and status='connected' for share;
 if not found or c.encrypted_tokens is null or
  encode(public.digest(convert_to(c.encrypted_tokens,'UTF8'),'sha256'),'hex') is distinct from g.ciphertext_hash then return null;end if;
 begin key_bytes:=decode(translate(g.start_public_key,'-_','+/')||'=','base64');
 exception when invalid_parameter_value then return null;end;
 if octet_length(key_bytes)<>44 or substring(key_bytes from 1 for 12)<>decode('302a300506032b6570032100','hex')
  or translate(rtrim(encode(key_bytes,'base64'),'='),'+/','-_') is distinct from g.start_public_key
  or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<to_timestamp(p_expires::double precision)
  or extract(epoch from clock_timestamp())>=p_expires then return null;end if;
 return g.start_public_key;
end $fn$;
revoke all on function public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint) from public,novalure_app,novalure_tenant_app;
do $acl$ begin
 if to_regrole('novalure_secretariat_booking_executor') is not null then
  execute 'revoke all on function public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint) from novalure_secretariat_booking_executor';
 end if;
 if exists(select 1 from pg_proc f cross join lateral aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
  where f.oid='public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint)'::regprocedure and a.grantee<>f.proowner)
  or exists(select 1 from pg_roles r where r.oid not in(current_user::regrole,session_user::regrole) and not r.rolsuper
   and has_function_privilege(r.oid,'public.crm_booking_refresh_start_lock(uuid,uuid,uuid,bigint,bigint)','EXECUTE')) then
  raise exception 'BOOKING_REFRESH_START_LOCK_ACL_DENIED' using errcode='42501';end if;
end $acl$;
-- OIDC/key provenance, signature verification, exact source profile and
-- protected credentials remain independent activation blockers.

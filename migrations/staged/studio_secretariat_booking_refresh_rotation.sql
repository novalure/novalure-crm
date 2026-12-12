-- Install as the existing restricted refresh owner, after the signed start and calendar binding stages.
do $install$ begin
 if current_user<>'crm_booking_reconnect_writer_owner' or current_user=session_user
   or to_regprocedure('public.crm_booking_refresh_open_gate(uuid,uuid,uuid,bigint)') is null
   or not has_function_privilege(current_user,'public.crm_secretariat_confirmed_calendar(uuid,uuid,text,uuid,uuid,uuid,bigint)','EXECUTE')
 then raise exception 'SECRETARIAT_REFRESH_INSTALLER_REQUIRED' using errcode='42501';end if;
end $install$;

create function public.crm_secretariat_shared_refresh_blocked(p_workspace uuid,p_actor uuid,p_connection uuid,p_revision bigint)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $gate$
 select public.crm_booking_refresh_open_gate(p_workspace,p_actor,p_connection,p_revision)
$gate$;
revoke all on function public.crm_secretariat_shared_refresh_blocked(uuid,uuid,uuid,bigint) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_shared_refresh_blocked(uuid,uuid,uuid,bigint) to novalure_app;

create function public.crm_secretariat_refresh_rotation(p_session uuid,p_booking uuid,p_digest text,p_workspace uuid,p_actor uuid,
 p_connection uuid,p_revision bigint,p_attempt uuid,p_saved boolean)
returns boolean language plpgsql volatile security definer set search_path=pg_catalog,public as $rotation$
declare a public.crm_secretariat_booking_refresh_attempts; cipher_hash text;
begin
 if session_user<>'novalure_app' or current_setting('session_replication_role')<>'origin' or p_saved is null
   or public.crm_secretariat_confirmed_calendar(p_session,p_booking,p_digest,p_workspace,p_actor,p_connection,p_revision) is not true
 then return false;end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('booking-workspace:'||p_workspace::text,0));
 perform pg_advisory_xact_lock(hashtextextended('booking:'||p_workspace::text||':'||p_actor::text,0));
 select * into a from public.crm_secretariat_booking_refresh_attempts where id=p_attempt and workspace_id=p_workspace and organizer_id=p_actor
   and connection_id=p_connection and connection_revision=p_revision and phase='PENDING' for update;
 if not found or a.lease_until<=clock_timestamp() then return false;end if;
 perform 1 from public.crm_secretariat_booking_refresh_start_grants g where g.id=a.start_grant_id
   and g.principal_id=a.start_principal_id and g.workspace_id=p_workspace and g.organizer_id=p_actor
   and g.connection_id=p_connection and g.connection_revision=p_revision and g.ciphertext_hash=a.source_ciphertext_hash
   and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp() for share;
 if not found then return false;end if;
 perform set_config('app.booking_refresh_owner_id',p_actor::text,true),set_config('app.booking_refresh_connection_id',p_connection::text,true);
 select encode(public.digest(convert_to(encrypted_tokens,'UTF8'),'sha256'),'hex') into cipher_hash
 from public.booking_calendar_connections where id=p_connection and workspace_id=p_workspace and user_id=p_actor
   and revision=p_revision and provider='microsoft' and status='connected' for share;
 if cipher_hash is null then return false;end if;
 if not p_saved then return cipher_hash=a.source_ciphertext_hash;end if;
 if cipher_hash=a.source_ciphertext_hash then return false;end if;
 update public.crm_secretariat_booking_refresh_attempts set phase='RESOLVED' where id=a.id and phase='PENDING';
 return found;
end $rotation$;
revoke all on function public.crm_secretariat_refresh_rotation(uuid,uuid,text,uuid,uuid,uuid,bigint,uuid,boolean) from public,novalure_tenant_app;
grant execute on function public.crm_secretariat_refresh_rotation(uuid,uuid,text,uuid,uuid,uuid,bigint,uuid,boolean) to novalure_app;

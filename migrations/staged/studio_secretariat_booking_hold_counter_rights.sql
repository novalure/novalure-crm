-- Fresh role only. Never reuse a pre-existing principal with unknown ACLs.
-- Transactional stage for the owner of the channel table.
do $install$
declare target regclass;
begin
 if current_user<>session_user or not exists(select 1 from pg_roles where rolname='crm_secretariat_hold_writer'
   and not (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
   or exists(select 1 from pg_auth_members where member='crm_secretariat_hold_writer'::regrole)
 then raise exception 'SECRETARIAT_HOLD_COUNTER_INSTALLER_REQUIRED' using errcode='42501';end if;
 foreach target in array array['public.booking_channel_sessions'::regclass,'public.booking_channel_operations'::regclass,
   'public.booking_reservations'::regclass,'public.booking_channel_rate_buckets'::regclass] loop
   if not exists(select 1 from pg_class where oid=target and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
     or exists(select 1 from pg_policy where polrelid=target and polpermissive and
       (0=any(polroles) or 'crm_secretariat_hold_writer'::regrole=any(polroles)))
   then raise exception 'SECRETARIAT_HOLD_COUNTER_TABLE_PROFILE_REQUIRED' using errcode='42501';end if;
 end loop;
end $install$;
grant select(id,workspace_id,organizer_id,request_count,hold_count,revoked_at,expires_at),update(request_count,hold_count)
 on public.booking_channel_sessions to crm_secretariat_hold_writer;
create policy secretariat_counter_select on public.booking_channel_sessions for select to crm_secretariat_hold_writer
 using(revoked_at is null and expires_at>clock_timestamp() and public.crm_secretariat_counter_session(id,workspace_id,organizer_id));
create policy secretariat_counter_update on public.booking_channel_sessions for update to crm_secretariat_hold_writer
 using(revoked_at is null and expires_at>clock_timestamp() and public.crm_secretariat_counter_session(id,workspace_id,organizer_id))
 with check(request_count between 0 and 200 and hold_count between 0 and 6
   and revoked_at is null and expires_at>clock_timestamp() and public.crm_secretariat_counter_session(id,workspace_id,organizer_id));

grant select(publication_id,ip_hash) on public.booking_channel_sessions to crm_secretariat_hold_writer;
grant insert(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
 on public.booking_channel_operations to crm_secretariat_hold_writer;
grant select(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,error_code)
 on public.booking_channel_operations to crm_secretariat_hold_writer;
create policy secretariat_writer_operation_read on public.booking_channel_operations for select to crm_secretariat_hold_writer
 using(action='hold' and public.crm_secretariat_counter_session(session_id,workspace_id,organizer_id));
grant select(id,workspace_id,organizer_id,state,expires_at) on public.booking_reservations to crm_secretariat_hold_writer;
create policy secretariat_writer_reservation_read on public.booking_reservations for select to crm_secretariat_hold_writer
 using(exists(select 1 from public.booking_channel_operations o where o.booking_id=booking_reservations.id
   and o.workspace_id=booking_reservations.workspace_id and o.organizer_id=booking_reservations.organizer_id));
create policy secretariat_writer_operation on public.booking_channel_operations for insert to crm_secretariat_hold_writer
 with check(action='hold' and state='attempting' and booking_id is null and consent_at is null
   and request_hash=encode(public.digest(convert_to(current_setting('app.secretariat_hold_body',true),'UTF8'),'sha256'),'hex')
   and public.crm_secretariat_hold_operation_matches(session_id,workspace_id,organizer_id,client_key,current_setting('app.secretariat_hold_body',true)));
grant select(publication_id,ip_hash,kind,window_started_at,attempts),insert(publication_id,ip_hash,kind,window_started_at,attempts),
 update(window_started_at,attempts) on public.booking_channel_rate_buckets to crm_secretariat_hold_writer;
create policy secretariat_writer_budget on public.booking_channel_rate_buckets for all to crm_secretariat_hold_writer
 using(kind='hold' and exists(select 1 from public.booking_channel_sessions s where s.id::text=current_setting('app.secretariat_hold_session',true)
   and s.publication_id=booking_channel_rate_buckets.publication_id and s.ip_hash=booking_channel_rate_buckets.ip_hash))
 with check(kind='hold' and attempts between 1 and 20 and exists(select 1 from public.booking_channel_sessions s
   where s.id::text=current_setting('app.secretariat_hold_session',true) and s.publication_id=booking_channel_rate_buckets.publication_id
   and s.ip_hash=booking_channel_rate_buckets.ip_hash));

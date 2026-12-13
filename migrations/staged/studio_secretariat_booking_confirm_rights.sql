do $install$
declare target regclass;
begin
 if current_user<>session_user or not exists(select 1 from pg_roles where rolname='crm_secretariat_hold_writer'
   and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreatedb or rolcreaterole or rolreplication))
 then raise exception 'SECRETARIAT_CONFIRM_INSTALLER_REQUIRED' using errcode='42501';end if;
 foreach target in array array['public.booking_reservations'::regclass,'public.booking_channel_operations'::regclass] loop
   if not exists(select 1 from pg_class where oid=target and relowner=current_user::regrole and relrowsecurity and relforcerowsecurity)
   then raise exception 'SECRETARIAT_CONFIRM_TABLE_PROFILE_REQUIRED' using errcode='42501';end if;
 end loop;
end $install$;
grant select(secretariat_message_policy,secretariat_message_grant_id) on public.booking_reservations to crm_secretariat_hold_writer;
create policy secretariat_writer_confirm_read on public.booking_channel_operations for select to crm_secretariat_hold_writer
 using(action='confirm' and public.crm_secretariat_confirmation_matches(session_id,workspace_id,organizer_id,booking_id,current_setting('app.secretariat_confirm_body',true)));
create policy secretariat_writer_confirm_insert on public.booking_channel_operations for insert to crm_secretariat_hold_writer
 with check(action='confirm' and state='attempting' and client_key=booking_id and consent_at=transaction_timestamp()
   and request_hash=encode(public.digest(convert_to('{"bookingId":"'||booking_id::text||'","consent":true}','UTF8'),'sha256'),'hex')
   and public.crm_secretariat_confirmation_matches(session_id,workspace_id,organizer_id,booking_id,current_setting('app.secretariat_confirm_body',true)));

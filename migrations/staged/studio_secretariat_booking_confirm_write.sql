do $install$ begin
 if current_user<>'crm_secretariat_hold_writer' or session_user=current_user or not exists(select 1 from pg_roles where rolname=current_user
   and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreatedb or rolcreaterole or rolreplication))
 then raise exception 'SECRETARIAT_CONFIRM_INSTALLER_REQUIRED' using errcode='42501';end if;
end $install$;
create function public.crm_secretariat_claim_confirmation(p_session uuid,p_booking uuid,p_body text,p_summary text)
returns table(id uuid,core_key uuid,booking_id uuid,state text,request_hash text,error_code text,created boolean)
language plpgsql volatile security definer set search_path=pg_catalog,public as $claim$
declare s record;
begin
 select c.workspace_id,c.organizer_id into strict s from public.booking_channel_sessions c where c.id=p_session;
 perform set_config('app.secretariat_confirm_body',p_body,true),set_config('app.secretariat_confirm_summary',p_summary,true);
 if public.crm_secretariat_confirmation_matches(p_session,s.workspace_id,s.organizer_id,p_booking,p_body) is not true then
   raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 return query select o.id,o.core_key,o.booking_id,o.state::text,o.request_hash,o.error_code,false
   from public.booking_channel_operations o where o.session_id=p_session and o.action='confirm' and o.client_key=p_booking;
 if found then return;end if;
 if not exists(select 1 from public.booking_reservations r where r.id=p_booking and r.state='held' and r.expires_at>clock_timestamp()
   and r.secretariat_message_policy='outlook_only' and r.secretariat_message_grant_id::text=current_setting('app.secretariat_hold_grant',true))
 then raise exception 'SECRETARIAT_CONFIRM_DENIED' using errcode='42501';end if;
 return query insert into public.booking_channel_operations as o
   (id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
   values(gen_random_uuid(),s.workspace_id,s.organizer_id,p_session,'confirm',p_booking,gen_random_uuid(),
     encode(public.digest(convert_to('{"bookingId":"'||p_booking::text||'","consent":true}','UTF8'),'sha256'),'hex'),
     p_booking,'attempting',transaction_timestamp())
   returning o.id,o.core_key,o.booking_id,o.state::text,o.request_hash,o.error_code,true;
end $claim$;
revoke all on function public.crm_secretariat_claim_confirmation(uuid,uuid,text,text) from public;
grant execute on function public.crm_secretariat_claim_confirmation(uuid,uuid,text,text) to crm_website_sales_metadata_owner;

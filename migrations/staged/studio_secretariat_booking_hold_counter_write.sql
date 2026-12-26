-- Executable only from the private hold function, after checking the payload.
do $install$ begin
 if current_user<>'crm_secretariat_hold_writer' or current_user=session_user then
   raise exception 'SECRETARIAT_HOLD_COUNTER_INSTALLER_REQUIRED' using errcode='42501';end if;
end $install$;
create function public.crm_secretariat_increment_hold_counter(p_session uuid,p_new_hold boolean)
returns void language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
begin
 if p_new_hold is null or session_user<>'novalure_secretariat_booking_executor' then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 update public.booking_channel_sessions
 set request_count=request_count+case when p_new_hold then 0 else 1 end,
     hold_count=hold_count+case when p_new_hold then 1 else 0 end
 where id=p_session and (p_new_hold or request_count<200) and (not p_new_hold or hold_count<6)
   and public.crm_secretariat_counter_session(id,workspace_id,organizer_id);
 if not found then raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
end $fn$;
revoke all on function public.crm_secretariat_increment_hold_counter(uuid,boolean) from public;
grant execute on function public.crm_secretariat_increment_hold_counter(uuid,boolean) to crm_website_sales_metadata_owner;

create function public.crm_secretariat_read_hold_operation(p_session uuid,p_key uuid)
returns table(id uuid,core_key uuid,booking_id uuid,state text,request_hash text,error_code text)
language sql volatile security definer set search_path=pg_catalog,public as $read$
 select o.id,o.core_key,o.booking_id,o.state,o.request_hash,o.error_code from public.booking_channel_operations o
 where o.session_id=p_session and o.action='hold' and o.client_key=p_key
   and public.crm_secretariat_counter_session(p_session,o.workspace_id,o.organizer_id)
$read$;
revoke all on function public.crm_secretariat_read_hold_operation(uuid,uuid) from public;
grant execute on function public.crm_secretariat_read_hold_operation(uuid,uuid) to crm_website_sales_metadata_owner;

create function public.crm_secretariat_insert_hold_operation(p_session uuid,p_key uuid,p_body text,p_operation uuid,p_core uuid)
returns void language plpgsql volatile security definer set search_path=pg_catalog,public as $fn$
declare s record; budget integer;
begin
 select id,workspace_id,organizer_id,publication_id,ip_hash into strict s from public.booking_channel_sessions where id=p_session;
 if public.crm_secretariat_hold_operation_matches(s.id,s.workspace_id,s.organizer_id,p_key,p_body) is not true then
   raise exception 'SECRETARIAT_HOLD_DENIED' using errcode='42501';end if;
 if (select count(*) from public.booking_channel_operations o left join public.booking_reservations b on b.id=o.booking_id
     where o.session_id=s.id and o.action='hold' and (o.state in('attempting','unknown') or b.state in('processing','uncertain')
       or (b.state='held' and b.expires_at>clock_timestamp())))>=2 then raise exception 'SECRETARIAT_HOLD_LIMIT' using errcode='42501';end if;
 perform set_config('app.secretariat_hold_body',p_body,true);
 insert into public.booking_channel_rate_buckets(publication_id,ip_hash,kind,window_started_at,attempts)
 values(s.publication_id,s.ip_hash,'hold',clock_timestamp(),1)
 on conflict(publication_id,ip_hash,kind) do update set
   attempts=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then 1 else booking_channel_rate_buckets.attempts+1 end,
   window_started_at=case when booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour' then clock_timestamp() else booking_channel_rate_buckets.window_started_at end
 where booking_channel_rate_buckets.attempts<20 or booking_channel_rate_buckets.window_started_at<clock_timestamp()-interval '1 hour'
 returning attempts into budget;
 if not found then raise exception 'SECRETARIAT_HOLD_LIMIT' using errcode='42501';end if;
 perform public.crm_secretariat_increment_hold_counter(s.id,true);
 insert into public.booking_channel_operations(id,workspace_id,organizer_id,session_id,action,client_key,core_key,request_hash,booking_id,state,consent_at)
 values(p_operation,s.workspace_id,s.organizer_id,s.id,'hold',p_key,p_core,encode(public.digest(convert_to(p_body,'UTF8'),'sha256'),'hex'),null,'attempting',null);
 perform set_config('app.secretariat_hold_body','',true);
end $fn$;
revoke all on function public.crm_secretariat_insert_hold_operation(uuid,uuid,text,uuid,uuid) from public;
grant execute on function public.crm_secretariat_insert_hold_operation(uuid,uuid,text,uuid,uuid) to crm_website_sales_metadata_owner;

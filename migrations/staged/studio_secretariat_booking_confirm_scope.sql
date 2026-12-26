do $install$ begin
 if current_user<>'crm_website_sales_metadata_owner' or session_user=current_user or not exists(select 1 from pg_roles where rolname=current_user
   and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreatedb or rolcreaterole or rolreplication))
 then raise exception 'SECRETARIAT_CONFIRM_INSTALLER_REQUIRED' using errcode='42501';end if;
end $install$;
-- A confirmation can only address the booking produced by the signed hold.
create function public.crm_secretariat_confirmation_matches(p_session uuid,p_workspace uuid,p_organizer uuid,p_booking uuid,p_body text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $scope$
 select public.crm_secretariat_counter_session(p_session,p_workspace,p_organizer) and exists(
   select 1 from public.crm_secretariat_booking_pilot_grants g
   join public.crm_secretariat_hold_message_bindings h on h.grant_id=g.id
   join public.crm_secretariat_booking_claim_bindings b on b.grant_id=g.id and b.action='hold' and b.session_id=p_session
   join public.booking_channel_operations o on o.id=b.operation_id and o.action='hold' and o.client_key=g.hold_key
     and o.session_id=p_session and o.booking_id=p_booking and o.state='succeeded'
   join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id
   where g.id::text=current_setting('app.secretariat_hold_grant',true) and n.transaction_id=pg_current_xact_id()
     and n.nonce::text=current_setting('app.secretariat_hold_nonce',true) and n.expires_at>clock_timestamp()
     and h.recipient_digest=g.test_recipient_digest and h.expires_at>clock_timestamp()
     and p_body='{"bookingId":"'||p_booking::text||'","consent":true,"summary":'||(current_setting('app.secretariat_confirm_summary',true))||'}'
     and encode(public.digest(convert_to(current_setting('app.secretariat_confirm_summary',true),'UTF8'),'sha256'),'hex')=g.summary_digest
     and n.request_hash=encode(public.digest(convert_to('{"action":"confirm","body":'||p_body||'}','UTF8'),'sha256'),'hex'))
$scope$;
revoke all on function public.crm_secretariat_confirmation_matches(uuid,uuid,uuid,uuid,text) from public;
grant execute on function public.crm_secretariat_confirmation_matches(uuid,uuid,uuid,uuid,text) to crm_secretariat_hold_writer;

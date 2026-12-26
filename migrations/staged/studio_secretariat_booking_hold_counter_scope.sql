-- Private policy predicate, installed as the existing owner of pilot evidence.
do $install$ begin
 if current_user<>'crm_website_sales_metadata_owner' or session_user=current_user then
   raise exception 'SECRETARIAT_HOLD_SCOPE_INSTALLER_REQUIRED' using errcode='42501';
 end if;
end $install$;
create function public.crm_secretariat_counter_session(p_session uuid,p_workspace uuid,p_organizer uuid)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $scope$
 select session_user='novalure_secretariat_booking_executor'
   and current_setting('session_replication_role')='origin'
   and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
     join public.crm_secretariat_booking_owner_decisions d on d.grant_id=g.id and d.decision_id=g.decision_id
     join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id and n.decision_hash=d.decision_hash
     join public.crm_secretariat_booking_pilot_sessions s on s.grant_id=g.id
     where s.session_id=p_session and s.session_id::text=current_setting('app.secretariat_hold_session',true)
       and g.workspace_id=p_workspace and g.organizer_id=p_organizer
       and g.workspace_id='8b8d996e-5b6a-4a9d-9a8e-0b91c6b89101'
       and g.project_id='f7d83c6b-d08d-4d73-b822-1f1c0b4733d2'
       and g.workspace_id::text=current_setting('app.tenant_id',true) and g.actor_user_id::text=current_setting('app.actor_id',true)
       and g.id::text=current_setting('app.secretariat_hold_grant',true) and n.nonce::text=current_setting('app.secretariat_hold_nonce',true)
       and n.transaction_id=pg_current_xact_id() and n.expires_at>clock_timestamp() and d.valid_until>clock_timestamp()
       and g.revoked_at is null and g.not_before<=clock_timestamp() and g.expires_at>clock_timestamp())
$scope$;
revoke all on function public.crm_secretariat_counter_session(uuid,uuid,uuid) from public;
grant execute on function public.crm_secretariat_counter_session(uuid,uuid,uuid) to crm_secretariat_hold_writer;

create function public.crm_secretariat_hold_operation_matches(p_session uuid,p_workspace uuid,p_organizer uuid,p_key uuid,p_body text)
returns boolean language sql volatile security definer set search_path=pg_catalog,public as $scope$
 select public.crm_secretariat_counter_session(p_session,p_workspace,p_organizer)
   and exists(select 1 from public.crm_secretariat_booking_pilot_grants g
     join public.crm_secretariat_booking_transport_nonces n on n.grant_id=g.id
     where g.id::text=current_setting('app.secretariat_hold_grant',true) and g.hold_key=p_key
       and n.nonce::text=current_setting('app.secretariat_hold_nonce',true) and n.transaction_id=pg_current_xact_id()
       and n.request_hash=encode(public.digest(convert_to('{"action":"hold","body":'||p_body||'}','UTF8'),'sha256'),'hex'));
$scope$;
revoke all on function public.crm_secretariat_hold_operation_matches(uuid,uuid,uuid,uuid,text) from public;
grant execute on function public.crm_secretariat_hold_operation_matches(uuid,uuid,uuid,uuid,text) to crm_secretariat_hold_writer;

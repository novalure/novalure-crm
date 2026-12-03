-- Manual, additive follow-up to the installed 098/100 Studio intake schema.
-- Run only under its actual original owner in the operator's outer transaction.
-- No role, owner, grant, data/backfill or automatic migration registration change.
set local lock_timeout='5s';

do $stage$
declare
  original_profile jsonb;
  observed_profile jsonb;
  profile_sql constant text := $profile$
    select jsonb_build_object(
      'table',(select jsonb_build_object('owner',relowner,'acl',relacl,'rls',relrowsecurity,'forced',relforcerowsecurity)
        from pg_class where oid='public.studio_enquiry_transfers'::regclass),
      'schemaAcl',(select nspacl from pg_namespace where nspname='public'),
      'columns',(select jsonb_agg(to_jsonb(a) order by a.attnum) from pg_attribute a
        where a.attrelid='public.studio_enquiry_transfers'::regclass and a.attnum>0
          and a.attname<>'owner_test_verification'),
      'policies',(select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p
        where p.polrelid='public.studio_enquiry_transfers'::regclass),
      'triggers',(select jsonb_agg(to_jsonb(t) order by t.oid) from pg_trigger t
        where t.tgrelid='public.studio_enquiry_transfers'::regclass and t.tgname<>'studio_enquiry_owner_test_verification'),
      'constraints',(select jsonb_agg(to_jsonb(k) order by k.oid) from pg_constraint k
        where k.conrelid='public.studio_enquiry_transfers'::regclass and k.conname<>'studio_enquiry_owner_test_verification_check'),
      'immutableFunction',(select jsonb_build_object('owner',proowner,'acl',proacl,'definition',pg_get_functiondef(oid))
        from pg_proc where oid='public.studio_enquiry_immutable_confirmation()'::regprocedure)
    )
  $profile$;
begin
  if current_user<>session_user or current_user in('novalure_app','novalure_tenant_app','public')
    or not has_schema_privilege(current_user,'public','CREATE')
    or not exists(select 1 from pg_class c where c.oid='public.studio_enquiry_transfers'::regclass
      and c.relkind='r' and c.relowner=current_user::regrole and c.relrowsecurity and c.relforcerowsecurity)
    or not exists(select 1 from pg_proc p where p.oid='public.studio_enquiry_immutable_confirmation()'::regprocedure
      and p.proowner=current_user::regrole and not p.prosecdef and p.proconfig=array['search_path=pg_catalog, public'])
    or not exists(select 1 from pg_trigger t where t.tgrelid='public.studio_enquiry_transfers'::regclass
      and t.tgname='studio_enquiry_immutable' and t.tgenabled='O' and t.tgtype=19
      and t.tgfoid='public.studio_enquiry_immutable_confirmation()'::regprocedure and not t.tgisinternal)
  then raise exception 'STUDIO_OWNER_TEST_ORIGINAL_OWNER_REQUIRED' using errcode='42501';end if;
  if exists(select 1 from pg_attribute where attrelid='public.studio_enquiry_transfers'::regclass
      and attname='owner_test_verification' and not attisdropped)
    or to_regprocedure('public.studio_enquiry_owner_test_verification()') is not null
    or exists(select 1 from pg_trigger where tgrelid='public.studio_enquiry_transfers'::regclass and tgname='studio_enquiry_owner_test_verification')
    or exists(select 1 from pg_constraint where conrelid='public.studio_enquiry_transfers'::regclass and conname='studio_enquiry_owner_test_verification_check')
  then raise exception 'STUDIO_OWNER_TEST_PRIOR_INSTALL_REQUIRES_RECONCILIATION' using errcode='42501';end if;
  execute profile_sql into original_profile;

  alter table public.studio_enquiry_transfers add column owner_test_verification jsonb;
  execute $function$
    create function public.studio_enquiry_owner_test_verification() returns trigger
    language plpgsql set search_path=pg_catalog,public as $body$
    declare checked_ms numeric; expires_ms numeric; attested_ms bigint; attested_at timestamptz;
    begin
      if tg_op='UPDATE' and old.state='accepted' then
        if new.owner_test_verification is distinct from old.owner_test_verification then
          raise exception 'STUDIO_OWNER_TEST_PROOF_IMMUTABLE' using errcode='42501';
        end if;
        return new; -- The original whole-row immutable trigger remains authoritative.
      end if;
      if new.owner_test_verification is null then return new;end if;
      if tg_op<>'UPDATE' then raise exception 'STUDIO_OWNER_TEST_ACCEPTANCE_ONLY' using errcode='42501';end if;
      if old.state<>'reserved' or new.state<>'accepted' or old.owner_test_verification is not null
        or new.snapshot_text::jsonb->'syntheticTest' is distinct from 'true'::jsonb
        or jsonb_typeof(new.owner_test_verification) is distinct from 'object'
        or not(new.owner_test_verification ?& array['proofId','authorityReference','checkedAtMs','verifiedAtMs','ingressExpiresAtMs'])
        or (new.owner_test_verification-array['proofId','authorityReference','checkedAtMs','verifiedAtMs','ingressExpiresAtMs'])<>'{}'::jsonb
        or jsonb_typeof(new.owner_test_verification->'checkedAtMs') is distinct from 'number'
        or jsonb_typeof(new.owner_test_verification->'verifiedAtMs') is distinct from 'number'
        or jsonb_typeof(new.owner_test_verification->'ingressExpiresAtMs') is distinct from 'number'
      then raise exception 'STUDIO_OWNER_TEST_INVALID_PROOF' using errcode='42501';end if;
      checked_ms:=(new.owner_test_verification->>'checkedAtMs')::numeric;
      expires_ms:=(new.owner_test_verification->>'ingressExpiresAtMs')::numeric;
      attested_at:=date_trunc('milliseconds',clock_timestamp());
      attested_ms:=(extract(epoch from attested_at)*1000)::bigint;
      if checked_ms<=0 or checked_ms<>trunc(checked_ms) or checked_ms>attested_ms
        or expires_ms<=attested_ms or expires_ms>9007199254740991 or expires_ms<>trunc(expires_ms)
        or expires_ms>checked_ms+300000
        or new.accepted_at is null or new.accepted_at<>date_trunc('milliseconds',new.accepted_at)
        or new.accepted_at>attested_at
      then raise exception 'STUDIO_OWNER_TEST_PROOF_EXPIRED_OR_INVALID' using errcode='42501';end if;
      new.owner_test_verification:=jsonb_set(new.owner_test_verification,'{verifiedAtMs}',to_jsonb(attested_ms),false);
      return new;
    end; $body$
  $function$;
  revoke all on function public.studio_enquiry_owner_test_verification() from public,novalure_app,novalure_tenant_app;
  create trigger studio_enquiry_owner_test_verification before insert or update on public.studio_enquiry_transfers
    for each row execute function public.studio_enquiry_owner_test_verification();
  alter table public.studio_enquiry_transfers add constraint studio_enquiry_owner_test_verification_check check(
    owner_test_verification is null or (
      state='accepted' and snapshot_text::jsonb->'syntheticTest'='true'::jsonb
      and jsonb_typeof(owner_test_verification)='object'
      and owner_test_verification ?& array['proofId','authorityReference','checkedAtMs','verifiedAtMs','ingressExpiresAtMs']
      and (owner_test_verification-array['proofId','authorityReference','checkedAtMs','verifiedAtMs','ingressExpiresAtMs'])='{}'::jsonb
      and jsonb_typeof(owner_test_verification->'proofId')='string'
      and (owner_test_verification->>'proofId') ~* '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
      and jsonb_typeof(owner_test_verification->'authorityReference')='string'
      and owner_test_verification->>'authorityReference'='studio-owner-test-v1:'||(owner_test_verification->>'proofId')
      and jsonb_typeof(owner_test_verification->'checkedAtMs')='number'
      and jsonb_typeof(owner_test_verification->'verifiedAtMs')='number'
      and jsonb_typeof(owner_test_verification->'ingressExpiresAtMs')='number'
      and (owner_test_verification->>'checkedAtMs')::numeric between 1 and 9007199254740991
      and (owner_test_verification->>'verifiedAtMs')::numeric between 1 and 9007199254740991
      and (owner_test_verification->>'ingressExpiresAtMs')::numeric between 1 and 9007199254740991
      and (owner_test_verification->>'checkedAtMs')::numeric=trunc((owner_test_verification->>'checkedAtMs')::numeric)
      and (owner_test_verification->>'verifiedAtMs')::numeric=trunc((owner_test_verification->>'verifiedAtMs')::numeric)
      and (owner_test_verification->>'ingressExpiresAtMs')::numeric=trunc((owner_test_verification->>'ingressExpiresAtMs')::numeric)
      and (owner_test_verification->>'checkedAtMs')::numeric<=(owner_test_verification->>'verifiedAtMs')::numeric
      and (owner_test_verification->>'verifiedAtMs')::numeric<(owner_test_verification->>'ingressExpiresAtMs')::numeric
      and (owner_test_verification->>'ingressExpiresAtMs')::numeric<=(owner_test_verification->>'checkedAtMs')::numeric+300000
      and accepted_at=date_trunc('milliseconds',accepted_at)
      and (owner_test_verification->>'verifiedAtMs')::numeric>=extract(epoch from accepted_at)*1000
    )
  );
  execute profile_sql into observed_profile;
  if observed_profile is distinct from original_profile then
    raise exception 'STUDIO_OWNER_TEST_ORIGINAL_OWNER_ACL_PROFILE_CHANGED' using errcode='42501';
  end if;
end; $stage$;

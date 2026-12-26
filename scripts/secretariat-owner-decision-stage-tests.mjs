import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Static contract checks only: this does not execute PostgreSQL, prove any ACL,
// authenticate an Owner, consume a nonce, or approve provider effects.
const meta = readFileSync("migrations/staged/studio_secretariat_booking_owner_decision_metadata.sql", "utf8");
const identity = readFileSync("migrations/staged/studio_secretariat_booking_owner_decision_identity.sql", "utf8");
const source = readFileSync("migrations/staged/studio_secretariat_booking_executor_source.sql", "utf8");
const claim = readFileSync("migrations/staged/studio_secretariat_booking_claim.sql", "utf8");
const transport = readFileSync("migrations/staged/studio_secretariat_booking_transport.sql", "utf8");
const effect = readFileSync("migrations/staged/studio_secretariat_booking_effect_preflight.sql", "utf8");
const binding = readFileSync("migrations/staged/studio_secretariat_booking_claim_binding.sql", "utf8");
const payload = readFileSync("migrations/staged/studio_secretariat_booking_executor_payload.sql", "utf8");
const sessionStatus = readFileSync("migrations/staged/studio_secretariat_booking_session_status.sql", "utf8");
const sessionIssue = readFileSync("migrations/staged/studio_secretariat_booking_session_issue.sql", "utf8");
const issuerRights = readFileSync("migrations/staged/studio_secretariat_booking_session_issuer_rights.sql", "utf8");
const organizerWrapper = readFileSync("migrations/staged/studio_secretariat_booking_executor_organizer.sql", "utf8");
const organizerGate = readFileSync("migrations/staged/studio_secretariat_booking_organizer_gate.sql", "utf8");
const contract = readFileSync("src/lib/booking/secretariat-decision-contract.ts", "utf8");
const schema = contract.slice(contract.indexOf("const schema = z.strictObject({"), contract.indexOf("}).refine(value =>"));
const expected = meta.slice(meta.indexOf("expected:=jsonb_build_object("), meta.indexOf("if d is distinct from expected"));

test("SQL comparison covers every declared decision field", () => {
  const keys = [...schema.matchAll(/\b([A-Za-z][A-Za-z0-9]*):\s*(?:z\.|id\b|hash\b|instant\b|date\b)/g)].map(m => m[1]);
  assert.ok(keys.length >= 40, "contract extraction must cover the whole schema");
  const sqlKeys = [...expected.matchAll(/(?:expected:=jsonb_build_object\(|,)\s*'([A-Za-z][A-Za-z0-9]*)'\s*,/g)].map(m => m[1]);
  assert.deepEqual([...sqlKeys].sort(), [...keys].sort(), "SQL and validated TS contracts must contain exactly the same fields");
  assert.match(meta, /d is distinct from expected/);
  assert.match(meta, /digest\(convert_to\(p_bytes,'UTF8'\),'sha256'\)/);
  assert.match(meta, /crm_studio_source_transfer_matches[\s\S]*?'test',g\.original_accepted_at\) is not true/);
  assert.match(meta, /appointment_kind='teams'/);
});

test("executor source is bound to the real login and keeps existing functions and runtime grants untouched", () => {
  assert.match(source, /session_user<>'novalure_secretariat_booking_executor'/);
  assert.match(source, /a\.principal_id=p_principal/);
  assert.match(source, /crm_studio_service_actor_matches\(g\.workspace_id,g\.actor_user_id,g\.project_id,true\) is not true/);
  assert.match(source, /source_seq>boundary and synthetic_test/);
  assert.match(source, /owner_test_verification->>'verifiedAtMs'\) is null/);
  assert.doesNotMatch(source, /\bset\s+(?:local\s+)?(?:role|session\s+authorization)\b/i);
  assert.doesNotMatch(source, /(?:create\s+or\s+replace|alter|drop)\s+function\s+public\.crm_studio_/i);
  assert.doesNotMatch(source, /grant\s+execute/i);
});

test("claim cannot convert an earlier transaction or malformed action into an effect", () => {
  assert.match(transport, /transaction_id xid8 not null default pg_current_xact_id\(\)/);
  assert.match(claim, /transaction_id=pg_current_xact_id\(\)/);
  assert.match(claim, /coalesce\(action->>'action',''\) not in \('hold','confirm'\)/);
  assert.match(claim, /raise exception 'SECRETARIAT_CLAIM_UNAVAILABLE'/);
  assert.doesNotMatch(claim, /\b(?:insert\s+into|update|delete\s+from)\s+public\.booking_/i);
  assert.doesNotMatch(claim, /grant\s+execute/i);
});

test("invitation effect requires a receipt for the exact operation and payload", () => {
  for (const required of ["r.operation_id=p_operation", "r.operation_kind='create'", "r.state='processing'",
    "held.client_key=a.hold_key", "confirmation.client_key=p_booking", "target.id=a.target_contact_id",
    "receipt.graph_hash=p_graph_hash", "p_recipient_hash", "for share of a,d,b,s,held,confirmation,r,target"])
    assert.ok(effect.includes(required), `missing ${required}`);
  const body = effect.slice(effect.indexOf("create function public.crm_secretariat_booking_check_effect("), effect.indexOf("end $fn$;"));
  assert.doesNotMatch(body, /\breturn\s+true\s*;/i);
  assert.match(effect, /revoke all on function public\.crm_secretariat_booking_check_effect\(uuid,uuid,uuid,text,text\) from public,novalure_app,novalure_tenant_app/);
});

test("claim binding is one per nonce and existing operation, with explicit replay", () => {
  assert.match(binding, /primary key\(grant_id,nonce\)/);
  assert.match(binding, /secretariat_claim_binding_operation on public\.crm_secretariat_booking_claim_bindings\(grant_id,operation_id\)/);
  assert.match(binding, /transaction_id=pg_current_xact_id\(\)/);
  assert.match(binding, /where grant_id=p_grant and nonce=p_nonce for share/);
  assert.match(binding, /where grant_id=p_grant and operation_id=p_operation for share/);
  assert.match(binding, /op\.request_hash is distinct from p_body_hash/);
  assert.match(binding, /op\.state is distinct from 'attempting'/);
  assert.match(binding, /return 'REPLAY'/);
  assert.match(binding, /return 'BOUND'/);
  assert.doesNotMatch(binding, /\b(?:insert\s+into|update|delete\s+from)\s+public\.booking_/i);
  assert.doesNotMatch(binding, /grant\s+execute/i);
});

test("executor payload checks scoped actual values but does not authorize", () => {
  for (const required of ["session_user<>'novalure_secretariat_booking_executor'",
    "crm_secretariat_booking_executor_source(p_grant,p_decision_hash,p_principal) is not true",
    "s.publication_id=a.publication_id", "s.assignment_id=a.appointment_type_id", "p_action='availability'",
    "p_action='hold'", "p_action='confirm'", "p_hold_key is distinct from g.hold_key",
    "p_summary_hash is distinct from g.summary_digest", "g.session_deadline<=clock_timestamp()"])
    assert.ok(payload.includes(required), `missing ${required}`);
  const body = payload.slice(payload.indexOf("create function public.crm_secretariat_booking_executor_check_payload("), payload.indexOf("end $fn$;"));
  assert.match(body, /return true;/);
  assert.doesNotMatch(payload, /grant\s+execute/i);
});

test("session recovery binds exact token/session and never treats absence as safe reissue", () => {
  assert.match(sessionStatus, /operation_id uuid not null unique,session_id uuid not null unique/);
  assert.match(sessionStatus, /issued\.token_hash is distinct from p_token_hash/);
  assert.match(sessionStatus, /s\.id=p_session and s\.token_hash=p_token_hash/);
  assert.match(sessionStatus, /if not found then[\s\S]*?return 'UNAVAILABLE'/);
  assert.doesNotMatch(sessionStatus, /return 'NOT_FOUND'/);
  assert.doesNotMatch(sessionStatus, /grant\s+execute/i);
});

test("session issuer draft binds signed bytes and reuses the existing budget/session tables", () => {
  for (const required of ["request->>'action' is distinct from 'session'", "body->>'tokenHash' is distinct from p_token_hash",
    "request_hash=encode(public.digest(convert_to(p_request_bytes,'UTF8'),'sha256'),'hex')",
    "transaction_id=pg_current_xact_id()", "p.revision is distinct from g.publication_revision",
    "connection.revision is distinct from g.connection_revision", "connection.write_calendar_id is distinct from g.calendar_id",
    "pilot_ip_hash:=p_trusted_ip_hash", "app.secretariat_verified_ip_hash",
    "insert into public.booking_channel_rate_buckets", "insert into public.booking_channel_sessions",
    "insert into public.crm_secretariat_booking_pilot_sessions", "insert into public.crm_secretariat_booking_session_issuances",
    "return 'REPLAY'", "return 'CREATED'"])
    assert.ok(sessionIssue.includes(required), `missing ${required}`);
  assert.doesNotMatch(sessionIssue, /grant\s+execute/i);
  assert.match(issuerRights, /booking_channel_rate_buckets\.ip_hash=current_setting\('app\.secretariat_verified_ip_hash',true\)/);
  assert.match(issuerRights, /booking_channel_sessions\.ip_hash=current_setting\('app\.secretariat_verified_ip_hash',true\)/);
});

test("Organizer wrapper pins gate and scope and the gate refuses RLS-enabled targets", () => {
  for (const required of ["4ddb1224b35cedef33eb5fe3ac9d64d5a5ef1a37f0e81c75c831eb917bdc3217",
    "f51bb15727bb28008492d0f2b432411dcc9782fdda0d2830935655ed3c2d955e",
    "p.prosecdef", "p.provolatile='v'", "not p.proleakproof", "p.proconfig=array['search_path=pg_catalog, public']"])
    assert.ok(organizerWrapper.includes(required), `missing ${required}`);
  assert.match(organizerGate, /lock table public\.workspace_users,public\.auth_identities,public\.workspace_module_settings in access share mode/);
  assert.match(organizerGate, /c\.relowner<>current_user::regrole or c\.relrowsecurity or c\.relforcerowsecurity/);
  assert.match(organizerGate, /for share of u,i,m/);
  assert.doesNotMatch(organizerWrapper, /grant\s+execute/i);
});

test("Owner and metadata entry points remain inaccessible to runtime", () => {
  assert.match(meta, /revoke all on function public\.crm_secretariat_booking_record_owner_decision\(uuid,text,uuid,uuid,uuid,timestamptz\) from public,novalure_app,novalure_tenant_app/);
  assert.match(identity, /revoke all on function public\.crm_secretariat_booking_decide\(uuid,uuid,text\) from public,novalure_app,novalure_tenant_app/);
  assert.doesNotMatch(meta + identity, /grant\s+execute\s+on\s+function/i);
  assert.match(meta, /force row level security/i);
  assert.match(meta, /before update or delete[\s\S]*crm_secretariat_booking_pilot_keep_binding/);
  assert.match(identity, /s\.revoked_at is null and s\.expires_at>clock_timestamp\(\)/);
  assert.match(identity, /s\.mfa_verified_at<=clock_timestamp\(\) and s\.mfa_verified_at>clock_timestamp\(\)-interval '15 minutes'/);
  assert.match(identity, /for share of m,i,s,w/);
});

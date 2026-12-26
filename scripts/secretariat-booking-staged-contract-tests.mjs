import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Static checks only. These do not execute SQL or prove RLS, locks, authority,
// provider fencing, migration applicability, or permission safety.
const migration = readFileSync("migrations/staged/studio_secretariat_booking_pilot.sql", "utf8");
const original = readFileSync("migrations/111_booking_public_channels.sql", "utf8");
const prepare = readFileSync("migrations/staged/studio_secretariat_booking_prepare.sql", "utf8");
const finalize = readFileSync("migrations/staged/studio_secretariat_booking_finalize.sql", "utf8");
test("original Booking authorizer and its ACL are untouched", () => {
  for (const stage of [prepare, migration, finalize]) {
    assert.doesNotMatch(stage, /(?:create\s+or\s+replace|alter|drop)\s+function\s+public\.booking_channel_upstream_allowed/i);
    assert.doesNotMatch(stage, /(?:grant|revoke)\s+.*\s+on\s+function\s+public\.booking_channel_upstream_allowed/i);
  }
  assert.match(original, /create function public\.booking_channel_upstream_allowed/);
});
test("temporary CREATE and REFERENCES leases have matching revocations", () => {
  assert.match(prepare, /grant create on schema public to crm_website_sales_metadata_owner/i);
  assert.match(finalize, /revoke create on schema public from crm_website_sales_metadata_owner/i);
  for (const [table, columns] of [["booking_calendar_connections", "workspace_id,user_id,id"],
    ["booking_publication_assignments", "workspace_id,organizer_id,id"], ["booking_channel_sessions", "id"]]) {
    assert.ok(prepare.includes(`grant references(${columns}) on public.${table} to crm_website_sales_metadata_owner;`));
    assert.ok(finalize.includes(`revoke references(${columns}) on public.${table} from crm_website_sales_metadata_owner;`));
  }
});
test("schema ownership permits only direct owner or the actual database owner of pg_database_owner", () => {
  for (const stage of [prepare, finalize]) {
    assert.match(stage, /n\.nspowner=current_user::regrole/);
    assert.match(stage, /n\.nspowner='pg_database_owner'::regrole\s+and\s+exists\(select 1 from pg_database d where d\.datname=current_database\(\) and d\.datdba=current_user::regrole\)/);
    assert.doesNotMatch(stage, /pg_has_role\(current_user,\s*n\.nspowner/);
  }
});
test("new tables and all RPCs grant no runtime access in the staged artifact", () => {
  assert.match(migration, /revoke all on public\.crm_secretariat_booking_pilot_grants,public\.crm_secretariat_booking_pilot_sessions from public,novalure_app,novalure_tenant_app;/i);
  assert.match(migration, /revoke all on function public\.crm_secretariat_booking_session_check\(uuid\) from public,novalure_app,novalure_tenant_app;/i);
  assert.match(migration, /revoke all on function public\.crm_secretariat_booking_check\(uuid,uuid,text,uuid,uuid,timestamptz,uuid,text,uuid\)\s+from public,novalure_app,novalure_tenant_app;/i);
  assert.match(migration, /revoke all on function public\.crm_secretariat_booking_check_payload\(uuid,text,uuid,uuid,timestamptz,text,text,date\)\s+from public,novalure_app,novalure_tenant_app;/i);
  assert.doesNotMatch(migration, /grant\s+(?:execute|select|insert|update|delete)\s+on\s+(?:function\s+)?public\.crm_secretariat_booking_/i);
});
test("new session and action checks remain deliberately closed", () => {
  for (const name of ["crm_secretariat_booking_session_check", "crm_secretariat_booking_check", "crm_secretariat_booking_check_payload"]) {
    const begin = migration.indexOf(`create function public.${name}(`);
    assert.notEqual(begin, -1);
    const end = migration.indexOf("end $fn$;", begin);
    assert.notEqual(end, -1);
    const body = migration.slice(begin, end);
    assert.doesNotMatch(body, /\breturn\s+true\s*;/i);
    assert.match(body, /return false;\s*$/i);
  }
});
test("staged SQL inserts no pilot authority or recipient address", () => {
  assert.doesNotMatch(migration, /\binsert\s+into\s+public\.crm_secretariat_booking_pilot_/i);
  assert.doesNotMatch(migration, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
});
test("installer requires a non-login non-bypass purpose owner", () => {
  const guard = migration.slice(migration.indexOf("do $guard$"), migration.indexOf("end $guard$;"));
  for (const required of ["current_user<>'crm_website_sales_metadata_owner'", "current_user=session_user",
    "not rolsuper and not rolbypassrls", "not rolcanlogin", "not rolinherit", "not rolcreatedb", "not rolcreaterole", "not rolreplication"])
    assert.ok(guard.includes(required), `missing guard ${required}`);
});
test("scoped lock policies never authorize an actual update", () => {
  assert.equal((finalize.match(/ for update to crm_website_sales_metadata_owner using\(/gi) ?? []).length, 6);
  assert.equal((finalize.match(/ with check\(false\);/gi) ?? []).length, 6);
  assert.match(finalize, /pg_has_role\('crm_website_sales_metadata_owner','novalure_tenant_app','MEMBER'\)/);
  assert.ok(finalize.includes("policy.polcmd in('*','w','r')"));
  assert.match(finalize, /t='contacts' and policy\.polname='web_expose_owner_read' and policy\.polcmd='r' and policy\.polpermissive/);
  assert.match(finalize, /policy\.polroles=array\[0::oid\]/);
  assert.match(finalize, /pg_get_expr\(policy\.polqual,policy\.polrelid\)/);
  assert.match(finalize, /relowner from pg_class where oid=policy\.polrelid\)<>'crm_website_sales_metadata_owner'::regrole/);
});
test("the owner-only policy comparison tolerates whitespace but not other predicates", () => {
  const allowed = "(CURRENT_USER = pg_get_userbyid(( SELECT pg_class.relowner FROM pg_class WHERE (pg_class.oid = ('contacts'::regclass)::oid))))";
  const normal = value => value.trim().replace(/\s+/g, " ");
  assert.equal(normal(allowed.replace(" FROM ", "\n   FROM\t")), allowed);
  for (const changed of [allowed.replace("CURRENT_USER =", "CURRENT_USER <>"),
    allowed.replace("pg_class.relowner", "pg_class.relnamespace"), `${allowed} OR true`])
    assert.notEqual(normal(changed), allowed);
});

test("reserved source is denied before every dispatch branch and cannot be issued by the existing input validator", () => {
  const channel = readFileSync("src/lib/booking/channels.ts", "utf8");
  const dispatch = channel.slice(channel.indexOf("export async function dispatchBookingChannelAction("));
  const load = dispatch.indexOf("await loadSession(token,request,options)");
  const deny = dispatch.indexOf('if(session.relation.source==="secretariat_pilot")throw new BookingError("SECRETARIAT_BOOKING_DISABLED",403)');
  assert.ok(load >= 0 && deny > load);
  for (const boundary of ['if(action==="availability")', 'if(action==="status")', 'await claim(session,action,body,options)'])
    assert.ok(dispatch.indexOf(boundary) > deny, `pilot guard must precede ${boundary}`);
  const validator = channel.slice(channel.indexOf("function validateRelation("), channel.indexOf("async function issue("));
  assert.doesNotMatch(validator, /secretariat_pilot/);
});

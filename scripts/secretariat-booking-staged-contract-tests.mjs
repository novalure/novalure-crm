import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Static checks only. These do not execute SQL or prove RLS, locks, authority,
// provider fencing, migration applicability, or permission safety.
const migration = readFileSync("migrations/staged/studio_secretariat_booking_pilot.sql", "utf8");
const original = readFileSync("migrations/111_booking_public_channels.sql", "utf8");
function functionText(text, declaration) {
  const start = text.indexOf(declaration);
  assert.notEqual(start, -1);
  const end = text.indexOf("end $$;", start);
  assert.notEqual(end, -1);
  return text.slice(start, end + "end $$;".length);
}
test("staged session hook leaves all prior booking source branches byte-for-byte unchanged", () => {
  const baseline = functionText(original, "create function public.booking_channel_upstream_allowed(p_session uuid)");
  const candidate = functionText(migration, "create or replace function public.booking_channel_upstream_allowed(p_session uuid)")
    .replace("create or replace function", "create function")
    .replace(" elsif s.relation->>'source'='secretariat_pilot' and s.channel='chat' and s.relation->>'sourceId'=s.binding_id then\n  return public.crm_secretariat_booking_session_check(s.id);\n", "");
  assert.equal(candidate, baseline);
});
test("new tables and both RPCs grant no runtime access in the staged artifact", () => {
  assert.match(migration, /revoke all on public\.crm_secretariat_booking_pilot_grants,public\.crm_secretariat_booking_pilot_sessions from public,novalure_app,novalure_tenant_app;/i);
  assert.match(migration, /revoke all on function public\.crm_secretariat_booking_session_check\(uuid\) from public,novalure_app,novalure_tenant_app;/i);
  assert.match(migration, /revoke all on function public\.crm_secretariat_booking_check\(uuid,uuid,text,uuid,uuid,timestamptz,uuid,text,uuid\)\s+from public,novalure_app,novalure_tenant_app;/i);
  assert.doesNotMatch(migration, /grant\s+(?:execute|select|insert|update|delete)\s+on\s+(?:function\s+)?public\.crm_secretariat_booking_/i);
});
test("new session and action checks remain deliberately closed", () => {
  for (const name of ["crm_secretariat_booking_session_check", "crm_secretariat_booking_check"]) {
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
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import type { TenantTransaction } from "../src/lib/db/tenant-client";
import { authorizeSecretariatBookingPayload } from "../src/lib/booking/secretariat-booking-payload";
import type { SecretariatBookingReferences } from "../src/lib/booking/secretariat-booking-authorization";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const selected = "2026-12-11T09:00:00.000Z";
const summary = { startsAt: selected, timeZone: "Europe/Vienna", kind: "teams", location: "" };
const recipient = ["SIMULATED", ["EXAMPLE", "INVALID"].join(".")].join("@");
function references(action: SecretariatBookingReferences["action"]): SecretariatBookingReferences {
  return { grantId: id(1), sessionId: id(2), action, bookingId: action === "confirm" ? id(6) : null,
    contactId: id(3), selectedStart: selected, consentReference: id(4), summaryDigest: crmPayloadDigest(summary), holdKey: id(5) };
}
function transaction(answers: boolean[], calls: { sql: string; args: readonly unknown[] }[]): TenantTransaction {
  return { queryOne: async (sql: string, args?: readonly unknown[]) => {
    calls.push({ sql, args: [...(args ?? [])] });
    return { allowed: answers.shift() ?? false };
  } } as unknown as TenantTransaction;
}
function hold() { return { action: "hold", body: { startsAt: selected, recipientEmail: recipient,
  recipientName: "", idempotencyKey: id(5) } }; }

test("the actual hold payload is bound and no address is sent to SQL", async () => {
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const actual = await authorizeSecretariatBookingPayload(transaction([true, true], calls), references("hold"), hold());
  assert.equal(actual.action, "hold"); assert.ok(Object.isFrozen(actual.body));
  assert.equal(calls.length, 2); assert.match(calls[1]!.sql, /crm_secretariat_booking_check_payload/);
  assert.equal(calls[1]!.args[4], selected);
  assert.equal(calls[1]!.args[5], createHash("sha256").update(recipient.toLowerCase()).digest("hex"));
  assert.equal(JSON.stringify(calls).includes(recipient.toLowerCase()), false);
});

test("the staged grant or payload rejection never authorizes a result", async () => {
  for (const answers of [[false], [true, false]]) {
    const calls: { sql: string; args: readonly unknown[] }[] = [];
    await assert.rejects(authorizeSecretariatBookingPayload(transaction(answers, calls), references("hold"), hold()),
      { code: "SECRETARIAT_BOOKING_DENIED" });
  }
});

test("mismatched action, slot, hold key or caller-selected name fails before SQL", async () => {
  for (const input of [{ ...hold(), action: "confirm" },
    { ...hold(), body: { ...hold().body, startsAt: "2026-12-11T10:00:00.000Z" } },
    { ...hold(), body: { ...hold().body, idempotencyKey: id(9) } },
    { ...hold(), body: { ...hold().body, recipientName: "untrusted" } }]) {
    const calls: { sql: string; args: readonly unknown[] }[] = [];
    await assert.rejects(authorizeSecretariatBookingPayload(transaction([true, true], calls), references("hold"), input),
      { code: "SECRETARIAT_BOOKING_PAYLOAD_INVALID" });
    assert.deepEqual(calls, []);
  }
});

test("confirm binds the actual summary and booking ID without treating the caller consent as proof", async () => {
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const input = { action: "confirm", body: { bookingId: id(6), consent: true, summary } };
  const mapped = await authorizeSecretariatBookingPayload(transaction([true, true], calls), references("confirm"), input);
  assert.equal(mapped.action, "confirm");
  if (mapped.action !== "confirm") throw new Error("unexpected action");
  assert.deepEqual(mapped.body, { bookingId: id(6), consent: true });
  assert.deepEqual(mapped.summary, summary);
  assert.ok(Object.isFrozen(mapped.body)); assert.ok(Object.isFrozen(mapped.summary));
  assert.equal(calls[1]!.args[2], id(6)); assert.equal(calls[1]!.args[6], crmPayloadDigest(summary));
  await assert.rejects(authorizeSecretariatBookingPayload(transaction([true, true], []), references("confirm"),
    { ...input, body: { ...input.body, summary: { ...summary, kind: "phone" } } }),
  { code: "SECRETARIAT_BOOKING_PAYLOAD_INVALID" });
});

test("caller changes while SQL awaits cannot change the captured payload or references", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const tx = { queryOne: async (sql: string, args?: readonly unknown[]) => {
    calls.push({ sql, args: [...(args ?? [])] });
    if (calls.length === 1) await gate;
    return { allowed: true };
  } } as unknown as TenantTransaction;
  const input = hold(), refs = { ...references("hold") };
  const pending = authorizeSecretariatBookingPayload(tx, refs, input);
  input.body.startsAt = "2026-12-11T10:00:00.000Z";
  input.body.idempotencyKey = id(9); refs.sessionId = id(9);
  release();
  const checked = await pending;
  assert.equal(checked.action, "hold");
  if (checked.action !== "hold") throw new Error("unexpected action");
  assert.equal(checked.body.startsAt, selected); assert.equal(checked.body.idempotencyKey, id(5));
  assert.equal(calls[1]!.args[0], id(2));
});

test("status uses one exact booking reference or the saved hold key", async () => {
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  await authorizeSecretariatBookingPayload(transaction([true, true], calls), references("status"),
    { action: "status", body: { idempotencyKey: id(5) } });
  assert.equal(calls[1]!.args[3], id(5));
  await assert.rejects(authorizeSecretariatBookingPayload(transaction([true, true], []), references("status"),
    { action: "status", body: { idempotencyKey: id(9) } }), { code: "SECRETARIAT_BOOKING_PAYLOAD_INVALID" });
});


test("availability forwards its actual date and respects a database denial", async () => {
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const actual = { action: "availability", body: { date: "2026-12-11" } };
  const checked = await authorizeSecretariatBookingPayload(transaction([true, true], calls), references("availability"), actual);
  assert.equal(checked.action, "availability");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.args[1], "availability");
  assert.equal(calls[1]!.args[7], "2026-12-11");
  const rejectedCalls: { sql: string; args: readonly unknown[] }[] = [];
  await assert.rejects(authorizeSecretariatBookingPayload(transaction([true, false], rejectedCalls), references("availability"),
    { action: "availability", body: { date: "2026-12-12" } }), { code: "SECRETARIAT_BOOKING_DENIED" });
  assert.equal(rejectedCalls[1]!.args[7], "2026-12-12");
});

test("status forwards an existing booking ID and rejects a different one before SQL", async () => {
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const bound = { ...references("status"), bookingId: id(6) };
  const checked = await authorizeSecretariatBookingPayload(transaction([true, true], calls), bound,
    { action: "status", body: { bookingId: id(6) } });
  assert.equal(checked.action, "status");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.args[1], "status");
  assert.equal(calls[1]!.args[2], id(6));
  assert.equal(calls[1]!.args[3], null);
  const rejectedCalls: { sql: string; args: readonly unknown[] }[] = [];
  await assert.rejects(authorizeSecretariatBookingPayload(transaction([true, true], rejectedCalls), bound,
    { action: "status", body: { bookingId: id(7) } }), { code: "SECRETARIAT_BOOKING_PAYLOAD_INVALID" });
  assert.deepEqual(rejectedCalls, []);
});

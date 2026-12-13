import assert from "node:assert/strict";
import test from "node:test";
import type { TenantTransaction } from "../src/lib/db/tenant-client";
import { authorizeSecretariatBooking } from "../src/lib/booking/secretariat-booking-authorization";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function references() {
  return { grantId: id(1), sessionId: id(2), action: "hold", bookingId: null, contactId: id(3),
    selectedStart: "2026-12-11T09:00:00.000Z", consentReference: id(4), summaryDigest: "a".repeat(64), holdKey: id(5) };
}
function transaction(result: boolean | null, observed: unknown[][] = []): TenantTransaction {
  return { queryOne: async (sql: string, values?: readonly unknown[]) => {
    assert.match(sql, /crm_secretariat_booking_check/);
    observed.push([...(values ?? [])]);
    return result === null ? null : { allowed: result };
  } } as unknown as TenantTransaction;
}

test("the actual transaction receives exactly the scoped references", async () => {
  const input = references(), observed: unknown[][] = [];
  await authorizeSecretariatBooking(transaction(true, observed), input);
  assert.deepEqual(observed, [[input.grantId, input.sessionId, input.action, null, input.contactId,
    input.selectedStart, input.consentReference, input.summaryDigest, input.holdKey]]);
});

test("the database must explicitly allow, and database failures remain unavailable", async () => {
  for (const result of [false, null]) await assert.rejects(authorizeSecretariatBooking(transaction(result), references()),
    { code: "SECRETARIAT_BOOKING_DENIED" });
  const tx = { queryOne: async () => { throw new Error("private detail"); } } as unknown as TenantTransaction;
  await assert.rejects(authorizeSecretariatBooking(tx, references()), { code: "SECRETARIAT_BOOKING_AUTHORIZATION_UNAVAILABLE" });
});

test("unscoped or malformed references are rejected before the transaction is queried", async () => {
  for (const input of [{ ...references(), recipientEmail: "untrusted" }, { ...references(), action: "cancel" },
    { ...references(), action: "confirm" }, { ...references(), bookingId: id(6) },
    { ...references(), selectedStart: "2026-12-11T09:00:00.0001Z" }, { ...references(), summaryDigest: "bad" }]) {
    const observed: unknown[][] = [];
    await assert.rejects(authorizeSecretariatBooking(transaction(true, observed), input),
      { code: "SECRETARIAT_BOOKING_REFERENCES_INVALID" });
    assert.deepEqual(observed, []);
  }
});

test("status can reconcile the exact hold key before a booking ID is known", async () => {
  const observed: unknown[][] = [], input = { ...references(), action: "status" };
  await authorizeSecretariatBooking(transaction(true, observed), input);
  assert.equal(observed[0]?.[2], "status");
  assert.equal(observed[0]?.[3], null);
  assert.equal(observed[0]?.[8], input.holdKey);
});

test("confirm requires and forwards the exact booking ID", async () => {
  const input = { ...references(), action: "confirm", bookingId: id(6) }, observed: unknown[][] = [];
  await authorizeSecretariatBooking(transaction(true, observed), input);
  assert.equal(observed[0]?.[2], "confirm");
  assert.equal(observed[0]?.[3], input.bookingId);
});

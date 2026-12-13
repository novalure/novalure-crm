import assert from "node:assert/strict";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { createHash } from "node:crypto";
import test from "node:test";
import type { TenantTransaction } from "../src/lib/db/tenant-client";
import { authorizeSecretariatInvitationEffect } from "../src/lib/booking/secretariat-booking-effect";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const email = ["SYNTHETIC", ["EXAMPLE", "INVALID"].join(".")].join("@");
const graphFacts={subject:"Synthetic",start:"2026-12-17T10:00:00.000Z",end:"2026-12-17T10:30:00.000Z",timeZone:"UTC",location:"",
  recipientHash:createHash("sha256").update(email.toLowerCase()).digest("hex"),recipientName:"",organizerId:id(4),calendarId:"fixture",
  connectionId:id(5),connectionRevision:1,accountId:id(6),bookingMarker:id(1)+":"+id(2),operationId:id(3),transactionId:"a".repeat(64),
  isOnlineMeeting:true,onlineMeetingProvider:"teamsForBusiness",attendeeCount:1} as const;
const effect = {graphFacts, bookingId: id(2), operationId: id(3), email, name: "" };

test("the actual invitation IDs and normalized recipient digest reach the transaction guard", async () => {
  let args: readonly unknown[] = [];
  const tx = { queryOne: async (_sql: string, values: readonly unknown[]) => { args = values; return { allowed: true }; } } as unknown as TenantTransaction;
  await authorizeSecretariatInvitationEffect(tx, id(1), effect);
  assert.deepEqual(args, [id(1), id(2), id(3), createHash("sha256").update(email.toLowerCase()).digest("hex"),crmPayloadDigest(graphFacts)]);
  assert.equal(JSON.stringify(args).includes(email), false);
});

test("false, missing or failing database guard cannot authorize the effect", async () => {
  for (const result of [false, null, "error"] as const) {
    const tx = { queryOne: async () => { if (result === "error") throw new Error("sensitive"); return result === null ? null : { allowed: result }; } } as unknown as TenantTransaction;
    await assert.rejects(authorizeSecretariatInvitationEffect(tx, id(1), effect), error =>
      error instanceof Error && !error.message.includes("sensitive"));
  }
});

test("malformed IDs or non-ASCII recipient fail before SQL", async () => {
  let calls = 0;
  const tx = { queryOne: async () => { calls++; return { allowed: true }; } } as unknown as TenantTransaction;
  for (const candidate of [{ ...effect, bookingId: "bad" }, { ...effect, operationId: "bad" }, { ...effect, email: `\u00e4${email}` }])
    await assert.rejects(authorizeSecretariatInvitationEffect(tx, id(1), candidate));
  await assert.rejects(authorizeSecretariatInvitationEffect(tx, "bad", effect));
  assert.equal(calls, 0);
});

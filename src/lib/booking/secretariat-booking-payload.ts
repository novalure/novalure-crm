import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";
import type { TenantTransaction } from "@/lib/db/tenant-client";
import { normalizeBookingRecipient } from "./messages";
import { authorizeSecretariatBooking, type SecretariatBookingReferences } from "./secretariat-booking-authorization";
import { BookingError } from "./types";

const uuid = z.uuid().refine(value => value === value.toLowerCase());
const instant = z.iso.datetime({ precision: 3 }).refine(value => {
  const parsed = Date.parse(value);
  return !value.startsWith("0000-") && Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
});
const date = z.iso.date().refine(value => {
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return !value.startsWith("0000-") && Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
});
const zone = z.string().min(1).max(80).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return value === "UTC" || value.includes("/"); }
  catch { return false; }
});
const summary = z.strictObject({ startsAt: instant, timeZone: zone,
  kind: z.enum(["phone", "teams"]), location: z.literal("") });
const actualSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("availability"), body: z.strictObject({ date }) }),
  z.strictObject({ action: z.literal("hold"), body: z.strictObject({ startsAt: instant,
    recipientEmail: z.string().min(1).max(254), recipientName: z.literal(""), idempotencyKey: uuid }) }),
  z.strictObject({ action: z.literal("confirm"), body: z.strictObject({ bookingId: uuid, consent: z.literal(true), summary }) }),
  z.strictObject({ action: z.literal("status"), body: z.union([
    z.strictObject({ bookingId: uuid }), z.strictObject({ idempotencyKey: uuid }),
  ]) }),
]);
export type SecretariatBookingDispatch = z.infer<typeof actualSchema>;
type ConfirmDispatch = Extract<SecretariatBookingDispatch, { action: "confirm" }>;
export type SecretariatBookingChecked = Readonly<Exclude<SecretariatBookingDispatch, ConfirmDispatch>> |
  Readonly<{ action: "confirm"; body: Readonly<Omit<ConfirmDispatch["body"], "summary">>;
    summary: Readonly<ConfirmDispatch["body"]["summary"]> }>;

/** Prepare and check the exact action and payload in the supplied CRM
 * transaction. For confirm, return the accepted lower-dispatcher body and
 * its bound summary separately. A future host must consume both in the same
 * actual transaction and may not reconstruct unchecked fields. This is not
 * wired to a route: staged SQL denies, and there is no provider-side fence. */
export async function authorizeSecretariatBookingPayload(tx: TenantTransaction,
  references: SecretariatBookingReferences, raw: unknown): Promise<SecretariatBookingChecked> {
  let actual: SecretariatBookingDispatch;
  let bound: SecretariatBookingReferences;
  try {
    bound = Object.freeze(structuredClone(references));
    const parsed = actualSchema.safeParse(raw);
    if (!parsed.success) throw new Error("invalid");
    actual = parsed.data;
  } catch { throw new BookingError("SECRETARIAT_BOOKING_PAYLOAD_INVALID", 400); }

  if (actual.action !== bound.action ||
      (actual.action === "hold" && (actual.body.startsAt !== bound.selectedStart ||
        actual.body.idempotencyKey !== bound.holdKey)) ||
      (actual.action === "confirm" && (actual.body.bookingId !== bound.bookingId ||
        actual.body.summary.startsAt !== bound.selectedStart || crmPayloadDigest(actual.body.summary) !== bound.summaryDigest)) ||
      (actual.action === "status" && ("bookingId" in actual.body ? actual.body.bookingId !== bound.bookingId :
        bound.bookingId !== null || actual.body.idempotencyKey !== bound.holdKey)))
    throw new BookingError("SECRETARIAT_BOOKING_PAYLOAD_INVALID", 400);

  let recipientDigest: string | null = null;
  if (actual.action === "hold") {
    let normalized: ReturnType<typeof normalizeBookingRecipient>;
    try { normalized = normalizeBookingRecipient(actual.body); }
    catch { throw new BookingError("SECRETARIAT_BOOKING_PAYLOAD_INVALID", 400); }
    // Restrict this inactive pilot to ASCII so the DB can compare its exact
    // normalization without locale-dependent Unicode case folding.
    if (!normalized.recipientEmail || !/^[\x21-\x7e]+$/.test(actual.body.recipientEmail) ||
        !/^[\x21-\x7e]+$/.test(normalized.recipientEmail))
      throw new BookingError("SECRETARIAT_BOOKING_PAYLOAD_INVALID", 400);
    actual.body.recipientEmail = normalized.recipientEmail;
    recipientDigest = createHash("sha256").update(normalized.recipientEmail, "utf8").digest("hex");
  }
  if (actual.action === "confirm") Object.freeze(actual.body.summary);
  Object.freeze(actual.body); Object.freeze(actual);

  await authorizeSecretariatBooking(tx, bound);
  let checked: { allowed: boolean } | null;
  try {
    checked = await tx.queryOne<{ allowed: boolean }>(
      `select public.crm_secretariat_booking_check_payload($1::uuid,$2::text,$3::uuid,$4::uuid,
        $5::timestamptz,$6::text,$7::text,$8::date) as allowed`,
      [bound.sessionId, actual.action, actual.action === "confirm" ? actual.body.bookingId :
        actual.action === "status" && "bookingId" in actual.body ? actual.body.bookingId : null,
      actual.action === "hold" ? actual.body.idempotencyKey :
        actual.action === "status" && "idempotencyKey" in actual.body ? actual.body.idempotencyKey : null,
      actual.action === "hold" ? actual.body.startsAt : null, recipientDigest,
      actual.action === "confirm" ? crmPayloadDigest(actual.body.summary) : null,
      actual.action === "availability" ? actual.body.date : null]);
  } catch { throw new BookingError("SECRETARIAT_BOOKING_AUTHORIZATION_UNAVAILABLE", 503); }
  if (checked?.allowed !== true) throw new BookingError("SECRETARIAT_BOOKING_DENIED", 403);
  if (actual.action === "confirm") return Object.freeze({ action: "confirm" as const,
    body: Object.freeze({ bookingId: actual.body.bookingId, consent: actual.body.consent }), summary: actual.body.summary });
  return actual;
}

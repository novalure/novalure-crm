import "server-only";
import { z } from "zod";
import type { TenantTransaction } from "@/lib/db/tenant-client";
import { BookingError } from "./types";

const uuid = z.uuid().refine(value => value === value.toLowerCase());
const selectedStart = z.iso.datetime({ precision: 3 }).refine(value => {
  const parsed = Date.parse(value);
  return !value.startsWith("0000-") && Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
});

/** References to be checked by the CRM-owned registry, never proof by themselves. */
const referenceSchema = z.strictObject({
  grantId: uuid,
  sessionId: uuid,
  action: z.enum(["session", "availability", "hold", "confirm", "status"]),
  bookingId: uuid.nullable(),
  contactId: uuid,
  selectedStart,
  consentReference: uuid,
  summaryDigest: z.string().regex(/^[a-f0-9]{64}$/),
  holdKey: uuid,
}).refine(value => value.action === "confirm" ? value.bookingId !== null :
  value.action === "status" || value.bookingId === null);

export type SecretariatBookingReferences = Readonly<z.infer<typeof referenceSchema>>;

function capture(raw: unknown): SecretariatBookingReferences {
  try {
    const parsed = referenceSchema.safeParse(raw);
    if (parsed.success) return Object.freeze(parsed.data);
  } catch { /* Reject parsing failures without echoing input. */ }
  throw new BookingError("SECRETARIAT_BOOKING_REFERENCES_INVALID", 400);
}

/** Uses the caller's existing tenant transaction. The database, not this
 * input, must bind the active grant, identity, test original, participant,
 * organizer, exact selection and recorded consent. The staged RPC denies
 * every request until those boundaries and the provider fence are qualified. */
async function check(tx: TenantTransaction, value: SecretariatBookingReferences): Promise<void> {
  let row: { allowed: boolean } | null;
  try {
    row = await tx.queryOne<{ allowed: boolean }>(
      `select public.crm_secretariat_booking_check($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid,
        $6::timestamptz,$7::uuid,$8::text,$9::uuid) as allowed`,
      [value.grantId, value.sessionId, value.action, value.bookingId, value.contactId,
        value.selectedStart, value.consentReference, value.summaryDigest, value.holdKey]);
  } catch {
    throw new BookingError("SECRETARIAT_BOOKING_AUTHORIZATION_UNAVAILABLE", 503);
  }
  if (row?.allowed !== true) throw new BookingError("SECRETARIAT_BOOKING_DENIED", 403);
}

/** Direct check for an already existing session and current transaction. */
export async function authorizeSecretariatBooking(tx: TenantTransaction, raw: unknown): Promise<void> {
  return check(tx, capture(raw));
}

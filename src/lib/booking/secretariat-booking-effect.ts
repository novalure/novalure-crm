import "server-only";
import { createHash } from "node:crypto";
import { assertCrmUuid, type TenantTransaction } from "@/lib/crm-command";
import { BookingError } from "./types";
import { normalizeBookingRecipient } from "./messages";
import type { BookingInvitationEffect } from "./providers";

/** Called only inside the booking transaction held across the invitation write.
 * Session is a lookup reference, not authority. The database must independently
 * verify and lock the complete binding; the staged guard currently denies. */
export async function authorizeSecretariatInvitationEffect(tx: TenantTransaction, sessionId: string, effect: BookingInvitationEffect): Promise<void> {
  let bookingId: string, operationId: string, digest: string;
  try {
    assertCrmUuid(sessionId);
    bookingId = effect.bookingId; operationId = effect.operationId;
    assertCrmUuid(bookingId); assertCrmUuid(operationId);
    if (typeof effect.email !== "string" || !/^[\x21-\x7e]+$/.test(effect.email)) throw new Error();
    const recipient = normalizeBookingRecipient({ recipientEmail: effect.email });
    if (!recipient.recipientEmail || !/^[\x21-\x7e]+$/.test(recipient.recipientEmail)) throw new Error();
    digest = createHash("sha256").update(recipient.recipientEmail, "utf8").digest("hex");
  } catch { throw new BookingError("SECRETARIAT_BOOKING_EFFECT_INVALID", 400); }
  let checked: { allowed: boolean } | null;
  try {
    checked = await tx.queryOne<{ allowed: boolean }>(
      "select public.crm_secretariat_booking_check_effect($1::uuid,$2::uuid,$3::uuid,$4::text) as allowed",
      [sessionId, bookingId, operationId, digest]);
  } catch { throw new BookingError("SECRETARIAT_BOOKING_AUTHORIZATION_UNAVAILABLE", 503); }
  if (checked?.allowed !== true) throw new BookingError("SECRETARIAT_BOOKING_DENIED", 403);
}

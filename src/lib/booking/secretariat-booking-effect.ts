import "server-only";
import { createHash } from "node:crypto";
import { crmPayloadDigest, assertCrmUuid, type TenantTransaction } from "@/lib/crm-command";
import { BookingError } from "./types";
import { normalizeBookingRecipient } from "./messages";
import type { BookingInvitationEffect } from "./providers";

/** Claim durably before transport; a lost commit response must never start a write. */
export async function claimSecretariatInvitationAttempt(tx: TenantTransaction, sessionId: string, effect: BookingInvitationEffect): Promise<void> {
  const digest=invitationDigest(sessionId,effect);
  const result=await tx.queryOne<{claimed:boolean}>(
    "select public.crm_secretariat_claim_invitation($1::uuid,$2::uuid,$3::uuid,$4::text) as claimed",
    [sessionId,effect.bookingId,effect.operationId,digest]);
  if(result?.claimed!==true)throw new BookingError("SECRETARIAT_INVITATION_RECONCILIATION_REQUIRED",409);
}

function invitationDigest(sessionId:string,effect:BookingInvitationEffect) {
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
  return digest;
}

export async function authorizeSecretariatInvitationEffect(tx: TenantTransaction, sessionId: string, effect: BookingInvitationEffect, checkRotation=false): Promise<void> {
  const digest=invitationDigest(sessionId,effect);
  if(!effect.graphFacts)throw new BookingError("SECRETARIAT_GRAPH_REQUIRED",403);
  let checked: { allowed: boolean } | null;
  try {
    checked = await tx.queryOne<{ allowed: boolean }>(
      checkRotation ? "select public.crm_secretariat_dispatch_refresh_open($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text) as allowed" :
        "select public.crm_secretariat_booking_check_effect($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text) as allowed",
      [sessionId, effect.bookingId, effect.operationId, digest,crmPayloadDigest(effect.graphFacts)]);
  } catch { throw new BookingError("SECRETARIAT_BOOKING_AUTHORIZATION_UNAVAILABLE", 503); }
  if (checked?.allowed !== true) throw new BookingError("SECRETARIAT_BOOKING_DENIED", 403);
}

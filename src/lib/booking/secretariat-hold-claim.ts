import "server-only";
import { createHash } from "node:crypto";
import { crmPayloadDigest } from "@/lib/crm-command";
import { snapshotSecretariatBookingDispatch } from "./secretariat-booking-payload";

/** Canonical bytes of the actual normalized hold, for the existing channel
 * operation and its same-transaction nonce. They include the recipient and
 * must not be logged. This helper grants no booking or provider authority. */
export function secretariatHoldClaimBytes(raw:unknown):Readonly<{request:string;body:string}> {
  const dispatch=snapshotSecretariatBookingDispatch(raw);
  if(dispatch.action!=="hold")throw new Error("SECRETARIAT_HOLD_INVALID");
  const body=JSON.stringify(Object.fromEntries(Object.entries(dispatch.body).sort(([a],[b])=>a.localeCompare(b))));
  const request=`{"action":"hold","body":${body}}`;
  if(createHash("sha256").update(body,"utf8").digest("hex")!==crmPayloadDigest(dispatch.body)||
     createHash("sha256").update(request,"utf8").digest("hex")!==crmPayloadDigest(dispatch))
    throw new Error("SECRETARIAT_HOLD_CANONICALIZATION_INVALID");
  return Object.freeze({request,body});
}

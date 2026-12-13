import "server-only";
import { z } from "zod";

/** This is a byte contract only. It does not sign, authenticate or authorize. */
export const bookingReconnectAttestationDomain="booking-microsoft-reconnect-attestation-v1" as const;
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const revision=z.number().int().safe().positive();
const timestamp=z.number().int().safe().nonnegative();
const schema=z.object({
  action:z.literal("reconnect"),keyId:uuid,workspaceId:uuid,userId:uuid,authSessionId:uuid,connectionId:uuid,expectedRevision:revision,newRevision:revision,
  tenantId:uuid,objectId:uuid,subject:z.string().regex(/^[A-Za-z0-9._~-]{1,255}$/),accountId:uuid,
  stateHash:digest,nonceHash:digest,writePayloadHash:digest,
  targetProject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),targetBranch:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  issuedAt:timestamp,expiresAt:timestamp,
}).strict().superRefine((value,context)=>{
  if(value.accountId!==value.objectId||
    value.newRevision!==value.expectedRevision+1||
    value.expiresAt<=value.issuedAt||value.expiresAt-value.issuedAt>60)
    context.addIssue({code:z.ZodIssueCode.custom,message:"invalid attestation binding"});
});

/** Deterministic field order and ASCII-only strings permit an exact SQL byte
 * comparison. Time validity, source, personal session, actual payload bytes,
 * one-use state, protected MAC key and connection locks remain host/DB duties. */
export function snapshotBookingReconnectAttestation(input:unknown) {
  return Object.freeze(schema.parse(input));
}
export function bookingReconnectAttestationBytes(input:unknown):string {
  return JSON.stringify(snapshotBookingReconnectAttestation(input));
}
/** The domain separator is part of the future MAC input, never a caller option. */
export function bookingReconnectAttestationMacInput(input:unknown):string {
  return `${bookingReconnectAttestationDomain}.${bookingReconnectAttestationBytes(input)}`;
}

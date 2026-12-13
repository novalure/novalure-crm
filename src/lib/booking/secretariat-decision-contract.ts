import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { crmPayloadDigest } from "@/lib/crm-command";
import { verifySecretariatDecisionProof } from "./secretariat-decision-proof";
import { snapshotSecretariatBookingDispatch, type SecretariatBookingSnapshot } from "./secretariat-booking-payload";

// Data contract only: none of these references establishes authority or consent.
// A future host must read and lock the corresponding trusted CRM records, verify
// the owner's identity and a separate test decision, and consume the signed
// transport proof's nonce in the actual transaction. This module never signs,
// stores, or authorizes. The host must also verify calendar, date, time-zone
// and synthetic-recipient bindings against trusted records. delegationKeyDigest
// is SHA-256 of the DER SPKI bytes of the independently locked grant key.
const id = z.uuid().refine(value => value === value.toLowerCase());
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const instant = z.iso.datetime().refine(value => {
  const parsed = new Date(value);
  return !value.startsWith("0000-") && Number.isFinite(parsed.valueOf()) && parsed.toISOString() === value;
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !value.startsWith("0000-") && Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
});
const schema = z.strictObject({
  contractVersion: z.literal("crm-secretariat-booking-test-decision-v2"),
  mode: z.literal("test"), grantId: id, decisionId: id, principalId: id, delegationKeyDigest: hash,
  ownerUserId: id, ownerIdentityId: id, ownerSessionId: id, ownerPreparedAt: instant,
  workspaceId: id, projectId: id, actorUserId: id,
  sourceGrantId: id, originalOperationId: id, originalRevision: z.number().int().positive().safe(),
  originalPayloadHash: hash, originalLeadId: id, originalSubmissionId: id,
  originalContactId: id, originalAcceptedAt: instant,
  targetContactId: id, organizerId: id, publicationId: id, publicationRevision: z.number().int().positive().safe(), appointmentTypeId: id,
  connectionId: id, connectionRevision: z.number().int().positive().safe(),
  calendarId: z.string().min(1).max(500), appointmentKind: z.literal("teams"),
  eventTitle: z.string().min(1).max(200).refine(value=>value===value.trim()),
  // Proposed statement for the owner to confirm; this literal or its digest
  // alone is neither a personal confirmation nor recipient consent.
  testRecipientDigest: hash, testConsent: z.literal(true),
  organizerName: z.string().min(1).max(120).refine(value=>value===value.trim()&&!/[@\u0000-\u001f\u007f]/.test(value)),
  selectedStart: instant, selectedEnd: instant, availabilityDate: date, timeZone: z.string().min(1).max(80),
  consentReference: id, summaryDigest: hash, holdKey: id,
  receiverDeploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/), receiverRevision: z.string().regex(/^[a-f0-9]{40}$/),
  notBefore: instant, expiresAt: instant,
}).refine(value => value.selectedEnd > value.selectedStart && value.expiresAt > value.notBefore);

export type SecretariatTestDecision = z.infer<typeof schema>;

/** Provisioned by the operator from the confirmed decision, outside the CRM
 * database. Both signatures must use that decision's independently pinned key. */
export function matchesExternalPilotDecision(input: {
  candidate: SecretariatTestDecision; confirmation: SecretariatBookingSnapshot;
  claim: { proof: string; signature: string }; dispatch: { proof: string; signature: string };
}, privateConfig: string | undefined, now: number): boolean {
  try {
    if (!privateConfig || !Number.isSafeInteger(now) || input.confirmation.action !== "confirm" ||
        now < Date.parse(input.candidate.notBefore) || now >= Date.parse(input.candidate.expiresAt)) return false;
    const config = JSON.parse(privateConfig);
    if (config.decisionHash !== digestSecretariatTestDecision(input.candidate)) return false;
    const verify = (signed: typeof input.claim) => verifySecretariatTestDecision({
      candidate: input.candidate, request: input.confirmation, publicKey: config.publicKey,
      proof: signed.proof, signature: signed.signature, nowSeconds: Math.floor(now / 1000),
    });
    const claim = verify(input.claim), dispatch = verify(input.dispatch);
    return !!claim && !!dispatch && claim.nonce !== dispatch.nonce;
  } catch { return false; }
}

/** Snapshot/shape only; source records and owner authority require DB checks. */
export function parseSecretariatTestDecision(raw: unknown): Readonly<SecretariatTestDecision> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error("SECRETARIAT_DECISION_INVALID");
  return Object.freeze(parsed.data);
}

/** Exact canonical bytes for the staged DB verifier. Treat as private metadata. */
export function secretariatTestDecisionBytes(raw: unknown): Buffer {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error("SECRETARIAT_DECISION_INVALID");
  // This schema contains only scalar fields. Use crmPayloadDigest's same
  // key ordering and verify the resulting byte hash before returning it.
  const canonical = Object.fromEntries(Object.entries(parsed.data).sort(([a],[b]) => a.localeCompare(b)));
  const bytes = Buffer.from(JSON.stringify(canonical), "utf8");
  if (createHash("sha256").update(bytes).digest("hex") !== crmPayloadDigest(parsed.data))
    throw new Error("SECRETARIAT_DECISION_CANONICALIZATION_INVALID");
  return bytes;
}

/** Hash the exact validated candidate, not an asserted customer consent. */
export function digestSecretariatTestDecision(raw: unknown): string {
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error("SECRETARIAT_DECISION_INVALID");
  return crmPayloadDigest(result.data);
}

/** Cryptographic consistency only. The key must come from the locked grant;
 * callers must still authenticate the owner/workload, verify all stored facts,
 * and atomically consume the returned transport nonce. */
export function verifySecretariatTestDecision(input: {
  candidate: unknown; request: unknown; publicKey: string; proof: string; signature: string; nowSeconds: number;
}): { nonce: string; expiresAt: number; dispatch: SecretariatBookingSnapshot } | null {
  const parsed = schema.safeParse(input.candidate);
  if (!parsed.success || typeof input.publicKey !== "string" ||
      input.publicKey.length !== 59 || !/^[A-Za-z0-9_-]+$/.test(input.publicKey)) return null;
  const keyBytes = Buffer.from(input.publicKey, "base64url");
  if (keyBytes.toString("base64url") !== input.publicKey ||
      createHash("sha256").update(keyBytes).digest("hex") !== parsed.data.delegationKeyDigest) return null;
  let dispatch: SecretariatBookingSnapshot;
  try { dispatch = snapshotSecretariatBookingDispatch(input.request); } catch { return null; }
  const proof=verifySecretariatDecisionProof({ grantId: parsed.data.grantId, publicKey: input.publicKey,
    proof: input.proof, signature: input.signature, decisionHash: crmPayloadDigest(parsed.data),
    requestHash: crmPayloadDigest(dispatch), nowSeconds: input.nowSeconds });
  return proof ? Object.freeze({ ...proof, dispatch }) : null;
}

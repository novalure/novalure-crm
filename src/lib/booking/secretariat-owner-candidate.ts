import "server-only";
import { createHash } from "node:crypto";
import type { AppSession } from "@/lib/auth/session";
import { assertCrmUuid, CrmCommandError, withCrmRead, type TenantTransactionOptions } from "@/lib/crm-command";
import { digestSecretariatTestDecision, parseSecretariatTestDecision, type SecretariatTestDecision } from "./secretariat-decision-contract";
import { currentTenantTransaction } from "@/lib/db/transaction-context";

const unavailable = (): never => { throw new CrmCommandError("SECRETARIAT_CANDIDATE_UNAVAILABLE", "The decision candidate is not available.", 403); };

/** Data-shape and identity consistency only. The caller must obtain `raw` from
 * the owner-gated DB function while the transaction is active. */
export function validateSecretariatOwnerCandidate(raw: unknown, owner: Pick<AppSession,
  "workspaceId" | "userId" | "authIdentityId" | "authSessionId">, grantId: string): Readonly<{
    candidate: Readonly<SecretariatTestDecision>; digest: string;
  }> {
  try {
    const candidate = parseSecretariatTestDecision(raw);
    if (candidate.grantId !== grantId || candidate.workspaceId !== owner.workspaceId ||
        candidate.ownerUserId !== owner.userId || candidate.ownerIdentityId !== owner.authIdentityId ||
        candidate.ownerSessionId !== owner.authSessionId) return unavailable();
    return Object.freeze({ candidate, digest: digestSecretariatTestDecision(candidate) });
  } catch { return unavailable(); }
}

/** Protected display data, not a confirmation. `raw` must come from the
 * owner-gated DB port; the address must never come from the browser body. */
export function validateSecretariatOwnerContact(raw:unknown,owner:Pick<AppSession,
  "workspaceId"|"userId"|"authIdentityId"|"authSessionId">,grantId:string):Readonly<{
    candidate:Readonly<SecretariatTestDecision>;digest:string;recipientEmail:string;
  }> {
  try {
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return unavailable();
    const value=raw as Record<string,unknown>;
    if(Object.keys(value).sort().join(",")!=="candidate,recipientEmail"||typeof value.recipientEmail!=="string"||
      !/^[\x21-\x7e]+$/.test(value.recipientEmail)||value.recipientEmail!==value.recipientEmail.toLowerCase()||
      value.recipientEmail.length>254||!/^[^@<>]+@[^@<>]+\.[^@<>]+$/.test(value.recipientEmail))return unavailable();
    const result=validateSecretariatOwnerCandidate(value.candidate,owner,grantId);
    if(createHash("sha256").update(value.recipientEmail,"utf8").digest("hex")!==result.candidate.testRecipientDigest)return unavailable();
    return Object.freeze({...result,recipientEmail:value.recipientEmail});
  } catch{return unavailable();}
}

/** Unrouted read. The staged RPC is absent or has no runtime EXECUTE until
 * independently qualified. This returns a candidate, never an owner decision,
 * consent, booking authorization, or permission to contact its target. */
export async function readSecretariatOwnerCandidate(session: AppSession, grantId: string,
  options: TenantTransactionOptions = {}): Promise<ReturnType<typeof validateSecretariatOwnerContact>> {
  if (currentTenantTransaction() || !session.authenticated || session.source !== "cookie" || session.serviceIdentity || session.role !== "owner" ||
      !session.authSessionId || !session.authIdentityId) return unavailable();
  const ownerSession = Object.freeze({ ...session });
  try { assertCrmUuid(grantId); assertCrmUuid(ownerSession.workspaceId); assertCrmUuid(ownerSession.userId);
    assertCrmUuid(ownerSession.authSessionId); assertCrmUuid(ownerSession.authIdentityId); }
  catch { return unavailable(); }
  let deadline="";
  try {
    return await withCrmRead(ownerSession, async (tx, fresh) => {
      if (fresh.role !== "owner" || fresh.serviceIdentity || fresh.source !== "cookie" ||
          fresh.workspaceId !== ownerSession.workspaceId || fresh.userId !== ownerSession.userId ||
          fresh.authSessionId !== ownerSession.authSessionId || fresh.authIdentityId !== ownerSession.authIdentityId) return unavailable();
      const row = await tx.queryOne<{ candidate: unknown }>(
        "select public.crm_secretariat_booking_owner_candidate($1::uuid,$2::uuid) as candidate",
        [grantId, fresh.authSessionId]);
      if (!row?.candidate||typeof row.candidate!=="object"||Array.isArray(row.candidate)) return unavailable();
      const envelope=row.candidate as Record<string,unknown>;
      if(Object.keys(envelope).sort().join(",")!=="candidate,recipientEmail,validUntil"||typeof envelope.validUntil!=="string"||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(envelope.validUntil)||
        !Number.isFinite(Date.parse(envelope.validUntil))||new Date(envelope.validUntil).toISOString()!==envelope.validUntil)return unavailable();
      const result=validateSecretariatOwnerContact({candidate:envelope.candidate,recipientEmail:envelope.recipientEmail},fresh,grantId);
      const latest=Math.min(Date.parse(result.candidate.expiresAt),Date.parse(result.candidate.ownerPreparedAt)+300_000);
      if(Date.parse(envelope.validUntil)>latest)return unavailable();
      deadline=envelope.validUntil;
      return result;
    }, {...options,requireExplicitCommit:true,commitDeadline:()=>deadline});
  } catch { return unavailable(); }
}

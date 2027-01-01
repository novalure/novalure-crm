import "server-only";
import { createHash } from "node:crypto";
import { CrmCommandError, executeCrmCommand, withCrmCommandPreflight } from "../crm-command";
import type { AppSession } from "../auth/session";
import { scope as pairScope } from "./bd-sales-mandate";
import type { TenantTransaction } from "./tenant-client";

const denied = (): never => { throw new CrmCommandError("MANDATE_DENIED", "Owner mandate unavailable", 403); };
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function pairIssuerProject(s: AppSession) {
  return process.env.VERCEL_ENV === "production" &&
    process.env.VERCEL_PROJECT_ID === "prj_R32Okl6AHijTohvuKmryuTLjWMsk" &&
    process.env.CRM_BD_SALES_MANDATE_ENABLED === "1" &&
    s.source === "cookie" && !s.serviceIdentity && s.role === "owner" &&
    s.authIdentityId && s.authSessionId && s.workspaceId === pairScope.workspaceId
    ? pairScope.projectId : undefined;
}

async function lockOwner(tx: TenantTransaction, s: AppSession, until: string) {
  if (s.source !== "cookie" || s.serviceIdentity || s.role !== "owner" ||
      !s.authSessionId || !s.authIdentityId || s.workspaceId !== pairScope.workspaceId) return denied();
  const row = await tx.queryOne<{ issued: Date }>(`
    select public.bd_sales_lock_owner_session($1::uuid,$2::uuid,$3::timestamptz) as issued
    where crm_sales_ops_owner($4::uuid)
      and nullif(current_setting('app.actor_id',true),'')::uuid=$5::uuid`,
    [s.authSessionId,s.authIdentityId,until,s.workspaceId,s.userId]);
  if (!row) return denied();
  return row.issued.toISOString();
}

// Command ID is the authority reference. The exact original is a string in
// the normal command receipt so JSONB key ordering cannot change its bytes.
export async function issuePairMandate(session: AppSession, validUntil: string,
  metadata: { idempotencyKey: string; correlationId: string }) {
  if (!pairIssuerProject(session) || !Number.isFinite(Date.parse(validUntil)) || new Date(validUntil).toISOString() !== validUntil) return denied();
  const command = {
    ...metadata, projectId: pairScope.projectId, operation: "bd_sales.pair.authorize",
    capability: "settings:manage" as const, payload: { decision: "APPROVE", scope: pairScope, validUntil },
  };
  return withCrmCommandPreflight(session,command,async (tx,fresh) => {
    await lockOwner(tx,fresh,validUntil);
    const result = await executeCrmCommand(fresh,command,async (inner,c) => {
      if (c.dataClassification !== "NOVALURE_INTERNAL" || c.actorId !== session.userId ||
          c.session.authSessionId !== session.authSessionId) return denied();
      await inner.query("select pg_advisory_xact_lock(hashtextextended($1,0))",
        [pairScope.operation + ":" + pairScope.projectId]);
      const issuedAt = await lockOwner(inner,c.session,validUntil);
      const active = await inner.queryOne(`select 1 from crm_command_receipts
        where workspace_id=$1::uuid and project_id=$2::uuid and operation=$3
          and case when operation=$3 then coalesce((response->>'validUntil')::timestamptz>clock_timestamp(),true) else false end limit 1`,
        [c.workspaceId,c.projectId,command.operation]);
      if (active) throw new CrmCommandError("MANDATE_EXISTS","An active mandate already exists",409);
      const original = JSON.stringify({decision:"APPROVE",scope:pairScope,authorityReference:c.commandId,
        auditReference:c.auditReference,correlationId:c.correlationId,ownerActor:c.actorId,
        sessionDigest:sha(c.session.authSessionId!),issuedAt,validUntil});
      if (!await inner.queryOne("select 1 where $1::timestamptz>clock_timestamp()",[validUntil])) return denied();
      return {original, originalDigest:sha(original), sessionDigest:sha(c.session.authSessionId!), validUntil};
    });
    if (result.data.validUntil !== validUntil || result.data.originalDigest !== sha(result.data.original) ||
        JSON.parse(result.data.original).sessionDigest !== sha(fresh.authSessionId!)) return denied();
    // A receipt or audit insert may itself have waited. Abort the same transaction.
    if (!await tx.queryOne("select 1 where $1::timestamptz>clock_timestamp()",[validUntil])) return denied();
    return {reference:result.commandId,originalDigest:result.data.originalDigest,validUntil};
  });
}

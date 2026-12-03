import "server-only";
import type { AppSession } from "@/lib/auth/session";
import { CRM_MACHINE_WORKSPACE_ID } from "@/lib/crm-machine-auth";
import { studioEnquiryCrmProject } from "@/lib/studio-enquiry-contract";
import { assertCrmFields, assertCrmUuid, CrmCommandError, executeCrmCommand, reconcileCrmCommand,
  withCrmCommandPreflight, type TenantTransactionOptions } from "@/lib/crm-command";

export type ServiceActorProvisionInput = Readonly<{ operation: "provision" | "reconcile"; projectId: string;
  email: string; name: string; authorityReference: string; idempotencyKey: string; correlationId: string }>;

export function parseServiceActorProvisionInput(value: unknown): ServiceActorProvisionInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CrmCommandError("VALIDATION_ERROR", "Invalid service actor request");
  const input = value as Record<string, unknown>;
  assertCrmFields(input, ["operation", "projectId", "email", "name", "authorityReference", "idempotencyKey", "correlationId"]);
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const authorityReference = typeof input.authorityReference === "string" ? input.authorityReference.trim() : "";
  if (!["provision", "reconcile"].includes(String(input.operation)) || email.length > 254
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length < 2 || name.length > 160
    || !authorityReference || authorityReference.length > 200 || typeof input.idempotencyKey !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
    throw new CrmCommandError("VALIDATION_ERROR", "Explicit service identity details and original request metadata are required");
  }
  return { operation: input.operation as "provision" | "reconcile", projectId: assertCrmUuid(input.projectId), email, name,
    authorityReference, idempotencyKey: input.idempotencyKey, correlationId: assertCrmUuid(input.correlationId) };
}

export async function provisionWebsiteSalesServiceActor(session: AppSession, input: ServiceActorProvisionInput, options: TenantTransactionOptions = {}) {
  if (session.serviceIdentity || session.source !== "cookie" || !session.authIdentityId || !session.authSessionId
    || session.workspaceId !== CRM_MACHINE_WORKSPACE_ID) throw new CrmCommandError("FORBIDDEN", "A personal internal owner session is required", 403);
  const { operation, ...payload } = input;
  const studio = input.projectId === studioEnquiryCrmProject;
  const command = { operation: studio ? "studio.service_actor.provision" : "website_sales.service_actor.provision", projectId: input.projectId,
    capability: "settings:manage" as const, idempotencyKey: input.idempotencyKey, correlationId: input.correlationId,
    payload: studio ? { ...payload, serviceActorProfile: "studio_project_read_v1" } : payload };
  // Owner revalidation runs before BOTH a new command and an original-receipt replay.
  return withCrmCommandPreflight(session, command, async (tx, fresh) => {
    const owner = await tx.queryOne<{ allowed: boolean }>(
      "select crm_sales_ops_owner($1::uuid) as allowed from auth_sessions s " +
      "join auth_identities i on i.id=s.auth_identity_id " +
      "where s.workspace_id=$1::uuid and s.id=$2::uuid and i.id=$3::uuid and s.workspace_user_id=$4::uuid " +
      "and s.revoked_at is null and s.expires_at>clock_timestamp() and s.mfa_verified_at is not null " +
      "and i.identity_purpose='human' and i.credential_state='active' for share of s",
      [fresh.workspaceId, fresh.authSessionId, fresh.authIdentityId, fresh.userId]);
    if (fresh.serviceIdentity || fresh.source !== "cookie" || !fresh.authSessionId || !fresh.authIdentityId || owner?.allowed !== true) {
      throw new CrmCommandError("FORBIDDEN", "A current personal owner is required", 403);
    }
    if (operation === "reconcile") return reconcileCrmCommand(fresh, command, options);
    return executeCrmCommand(fresh, command, async (inner) => {
      const row = await inner.queryOne<{ data: Record<string, unknown> }>(
        studio ? "select crm_provision_studio_service_actor($1::uuid,$2::uuid,$3,$4,$5) as data"
          : "select crm_provision_website_sales_service_actor($1::uuid,$2::uuid,$3,$4,$5) as data",
        [fresh.authSessionId, input.projectId, input.email, input.name, input.authorityReference]);
      if (!row?.data) throw new CrmCommandError("PROVISION_UNCONFIRMED", "Service identity provisioning is unconfirmed", 503);
      return row.data;
    }, options);
  }, options);
}

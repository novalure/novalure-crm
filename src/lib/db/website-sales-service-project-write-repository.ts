import "server-only";
import type { AppSession } from "@/lib/auth/session";
import { CRM_MACHINE_WORKSPACE_ID } from "@/lib/crm-machine-auth";
import { assertCrmFields, assertCrmUuid, assertProjectGrant, CrmCommandError, executeCrmCommand,
  reconcileCrmCommand, withCrmCommandPreflight, withCrmRead, type TenantTransaction, type TenantTransactionOptions } from "@/lib/crm-command";

export const serviceProjectWriteContract = "website-sales-service-project-write-v1";
export type ServiceProjectSelection = Readonly<{ projectId: string; serviceActorId: string }>;
export type ServiceProjectWriteInput = ServiceProjectSelection & Readonly<{ operation: "set" | "reconcile";
  permissionId: string; serviceAuthorityReference: string; expectedPermissionVersion: number; canEditDeals: boolean;
  authorityReference: string; idempotencyKey: string; correlationId: string }>;
export function parseServiceProjectWriteInput(value: unknown): ServiceProjectWriteInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CrmCommandError("VALIDATION_ERROR", "Invalid project permission request");
  const raw = value as Record<string, unknown>;
  assertCrmFields(raw, ["operation", "projectId", "serviceActorId", "permissionId", "serviceAuthorityReference", "expectedPermissionVersion", "canEditDeals", "authorityReference", "idempotencyKey", "correlationId"]);
  const text = (name: string) => typeof raw[name] === "string" ? (raw[name] as string).trim() : "";
  const authorityReference = text("authorityReference"), serviceAuthorityReference = text("serviceAuthorityReference");
  if (!["set", "reconcile"].includes(String(raw.operation)) || typeof raw.canEditDeals !== "boolean"
    || !Number.isSafeInteger(raw.expectedPermissionVersion) || Number(raw.expectedPermissionVersion) < 0 || Number(raw.expectedPermissionVersion) > 999999998
    || !authorityReference || authorityReference.length > 200 || !serviceAuthorityReference || serviceAuthorityReference.length > 200
    || typeof raw.idempotencyKey !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(raw.idempotencyKey)) {
    throw new CrmCommandError("VALIDATION_ERROR", "Explicit original permission, version and authority are required");
  }
  return { operation: raw.operation as "set" | "reconcile", projectId: assertCrmUuid(raw.projectId), serviceActorId: assertCrmUuid(raw.serviceActorId),
    permissionId: assertCrmUuid(raw.permissionId), serviceAuthorityReference, expectedPermissionVersion: Number(raw.expectedPermissionVersion),
    canEditDeals: raw.canEditDeals, authorityReference, idempotencyKey: raw.idempotencyKey, correlationId: assertCrmUuid(raw.correlationId) };
}
function personal(session: AppSession) {
  if (session.source !== "cookie" || session.serviceIdentity || session.workspaceId !== CRM_MACHINE_WORKSPACE_ID
    || !session.authIdentityId || !session.authSessionId) throw new CrmCommandError("FORBIDDEN", "A personal internal Owner session is required", 403);
}
async function owner(tx: TenantTransaction, session: AppSession) {
  personal(session);
  const row = await tx.queryOne<{ allowed: boolean }>(
    "select crm_sales_ops_owner($1::uuid) as allowed from auth_sessions s join auth_identities i on i.id=s.auth_identity_id " +
    "where s.workspace_id=$1::uuid and s.id=$2::uuid and i.id=$3::uuid and s.workspace_user_id=$4::uuid " +
    "and s.revoked_at is null and s.expires_at>clock_timestamp() and s.mfa_verified_at is not null " +
    "and i.identity_purpose='human' and i.credential_state='active' for share of s",
    [session.workspaceId, session.authSessionId, session.authIdentityId, session.userId]);
  if (row?.allowed !== true) throw new CrmCommandError("FORBIDDEN", "A current personal MFA Owner is required", 403);
}
export async function readServiceProjectPermission(session: AppSession, scope: ServiceProjectSelection, options: TenantTransactionOptions = {}) {
  personal(session); assertCrmUuid(scope.projectId); assertCrmUuid(scope.serviceActorId);
  return withCrmRead(session, async (tx, fresh) => {
    await owner(tx, fresh); await assertProjectGrant(tx, fresh, scope.projectId, true);
    const row = await tx.queryOne<{ data: Record<string, unknown> }>("select crm_read_service_project_permission($1::uuid,$2::uuid,$3::uuid) as data",
      [fresh.authSessionId, scope.projectId, scope.serviceActorId]);
    if (!row?.data) throw new CrmCommandError("PERMISSION_UNCONFIRMED", "The existing permission could not be read", 503);
    return { contractVersion: serviceProjectWriteContract, data: row.data, readOnly: true as const };
  }, options);
}
export async function setServiceProjectWrite(session: AppSession, input: ServiceProjectWriteInput, options: TenantTransactionOptions = {}) {
  personal(session);
  const { operation, ...payload } = input;
  // Permission version0 means the exact still-READ-only provisioned row. It is
  // explicit in the payload, never the generic positive resource expectedVersion.
  const command = { operation: "website_sales.service_actor.project_write", projectId: input.projectId, resourceId: input.permissionId,
    capability: "settings:manage" as const, idempotencyKey: input.idempotencyKey, correlationId: input.correlationId, payload };
  return withCrmCommandPreflight(session, command, async (tx, fresh) => {
    await owner(tx, fresh);
    if (operation === "reconcile") return reconcileCrmCommand(fresh, command, options);
    return executeCrmCommand(fresh, command, async inner => {
      const row = await inner.queryOne<{ data: Record<string, unknown> }>(
        "select crm_set_service_project_write($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::integer,$6,$7::boolean,$8) as data",
        [fresh.authSessionId, input.projectId, input.serviceActorId, input.permissionId, input.expectedPermissionVersion,
          input.serviceAuthorityReference, input.canEditDeals, input.authorityReference]);
      if (!row?.data) throw new CrmCommandError("PERMISSION_UNCONFIRMED", "The permission change is unconfirmed", 503);
      return row.data;
    }, options);
  }, options);
}

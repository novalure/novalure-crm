"use client";

import { NOVALURE_GROWTH_WORKSPACE_ID } from "./product-model";
import { csrfFetch } from "./security/csrf-client";

export type ServiceActorScope = Readonly<{ workspaceId: string; actorId: string; sessionWorkspaceId: string;
  sessionRole: string; operatingModel: string; canManage: boolean; contextProjectId: string | null }>;
export type ServiceActorFields = Readonly<{ projectId: string; email: string; name: string; authorityReference: string }>;
type Original = { operation: "provision"; projectId: string; email: string; name: string; authorityReference: string;
  idempotencyKey: string; correlationId: string };
type Envelope = { format: "website-sales-service-actor-pending-v1"; origin: string; workspaceId: string;
  actorId: string; contextProjectId: string | null; body: string };
export type ServiceActorPending = { state: "IN_FLIGHT" | "UNKNOWN" | "INVALID" | "SCOPE_CHANGED"; fields?: ServiceActorFields };
export type ServiceActorReceipt = { id: string; workspaceId: string; projectId: string; commandId: string; auditReference: string; replayed: boolean };
export class ServiceActorClientError extends Error {
  constructor(readonly outcome: "DENIED" | "UNKNOWN", code: string) { super(code); }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const inFlight = new Set<string>();
const endpoint = "/api/settings/access/service-actors";
const deny = (code: string): never => { throw new ServiceActorClientError("DENIED", code); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("INVALID_RESPONSE");
  return value as Record<string, unknown>;
}
export function eligibleServiceActorScope(scope: ServiceActorScope) {
  return scope.sessionRole === "owner" && scope.canManage && scope.operatingModel === "novalure_internal"
    && scope.workspaceId === NOVALURE_GROWTH_WORKSPACE_ID && scope.sessionWorkspaceId === scope.workspaceId
    && uuid.test(scope.actorId) && (scope.contextProjectId === null || uuid.test(scope.contextProjectId));
}
function fields(value: ServiceActorFields): ServiceActorFields {
  const result = { projectId: value.projectId, email: value.email.trim().toLowerCase(), name: value.name.trim(), authorityReference: value.authorityReference.trim() };
  if (!uuid.test(result.projectId) || result.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)
    || result.name.length < 2 || result.name.length > 160 || !result.authorityReference || result.authorityReference.length > 200) deny("INVALID_FIELDS");
  return result;
}
function storageKey(scope: ServiceActorScope) {
  return "novalure.website-sales-service-actor.pending.v1:" + window.location.origin + ":" + scope.actorId + ":" + scope.workspaceId;
}
export function serviceActorProjectWriteStorageKey(scope: ServiceActorScope) {
  return "novalure.website-sales-service-project-write.pending.v1:" + window.location.origin + ":" + scope.actorId + ":" + scope.workspaceId;
}
function noProjectWritePending(scope: ServiceActorScope) {
  try { if (window.sessionStorage.getItem(serviceActorProjectWriteStorageKey(scope)) !== null) deny("ORIGINAL_ACTION_REQUIRED"); }
  catch { deny("ORIGINAL_ACTION_REQUIRED"); }
}
function load(scope: ServiceActorScope): { envelope: Envelope; request: Original } | null {
  const raw = window.sessionStorage.getItem(storageKey(scope));
  if (raw === null) return null;
  if (raw.length > 10_000) throw Error("INVALID_RECOVERY");
  const value = record(JSON.parse(raw));
  if (Object.keys(value).sort().join(",") !== "actorId,body,contextProjectId,format,origin,workspaceId"
    || value.format !== "website-sales-service-actor-pending-v1" || value.origin !== window.location.origin
    || value.workspaceId !== scope.workspaceId || value.actorId !== scope.actorId || typeof value.body !== "string"
    || value.contextProjectId !== null && (typeof value.contextProjectId !== "string" || !uuid.test(value.contextProjectId))) throw Error("INVALID_RECOVERY");
  const request = record(JSON.parse(value.body));
  if (Object.keys(request).sort().join(",") !== "authorityReference,correlationId,email,idempotencyKey,name,operation,projectId"
    || request.operation !== "provision" || !uuidV4.test(String(request.idempotencyKey)) || !uuidV4.test(String(request.correlationId))
    || ["projectId", "email", "name", "authorityReference"].some(key => typeof request[key] !== "string")) throw Error("INVALID_RECOVERY");
  const normalized = fields(request as unknown as ServiceActorFields);
  if (Object.entries(normalized).some(([key, field]) => request[key] !== field)) throw Error("INVALID_RECOVERY");
  return { envelope: value as unknown as Envelope, request: request as Original };
}
export function getServiceActorPending(scope: ServiceActorScope): ServiceActorPending | null {
  if (!eligibleServiceActorScope(scope) || typeof window === "undefined") return null;
  try {
    const saved = load(scope);
    if (!saved) return null;
    if (saved.envelope.contextProjectId !== scope.contextProjectId) return { state: "SCOPE_CHANGED" };
    return { state: inFlight.has(storageKey(scope)) ? "IN_FLIGHT" : "UNKNOWN", fields: fields(saved.request) };
  } catch { return { state: "INVALID" }; }
}
async function json(response: Response) {
  if (!response.body) throw Error("EMPTY_RESPONSE");
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 16_384) { await reader.cancel(); throw Error("RESPONSE_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}
export async function requireCurrentOwner(scope: ServiceActorScope, signal: AbortSignal) {
  if (!eligibleServiceActorScope(scope)) deny("OWNER_SCOPE_REQUIRED");
  const response = await fetch(new URL("/api/auth/session", window.location.origin), { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
  if (!response.ok) deny("CURRENT_OWNER_REQUIRED");
  const session = await json(response), user = record(session.user), workspace = record(session.workspace);
  signal.throwIfAborted();
  if (session.authenticated !== true || session.source !== "cookie" || user.id !== scope.actorId || user.role !== "owner"
    || workspace.id !== scope.workspaceId || workspace.operatingModel !== "novalure_internal"
    || !Array.isArray(user.permissions) || !user.permissions.includes("crm:write")
    || !Array.isArray(user.productPermissions) || !user.productPermissions.includes("settings:manage")) deny("CURRENT_OWNER_REQUIRED");
}
function receipt(value: Record<string, unknown>, scope: ServiceActorScope, original: Original, reconcile: boolean): ServiceActorReceipt {
  const data = record(value.data);
  if (value.persisted !== true || typeof value.replayed !== "boolean" || !uuid.test(String(value.commandId)) || !uuid.test(String(value.auditReference))
    || reconcile && (value.status !== "COMMITTED" || value.replayed !== true)
    || !uuid.test(String(data.id)) || !uuid.test(String(data.authIdentityId)) || data.workspaceId !== scope.workspaceId || data.projectId !== original.projectId
    || data.identityPurpose !== "website_sales_service" || data.credentialState !== "disabled" || data.canRead !== true
    || ["canEditDeals", "canMoveDeals", "canCloseDeals", "canReopenDeals", "workloadRegistered", "grantRegistered"].some(key => data[key] !== false)) throw Error("UNCONFIRMED_RECEIPT");
  // No authentication values or full session/identity response are retained in recovery storage.
  return { id: String(data.id), workspaceId: scope.workspaceId, projectId: original.projectId,
    commandId: String(value.commandId), auditReference: String(value.auditReference), replayed: value.replayed };
}
async function post(scope: ServiceActorScope, original: Original, body: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await csrfFetch(new URL(endpoint + "?" + new URLSearchParams({ workspaceId: scope.workspaceId }), window.location.origin), {
    method: "POST", credentials: "same-origin", redirect: "error", signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": original.idempotencyKey, "X-Correlation-Id": original.correlationId,
      "X-Novalure-Expected-Actor": scope.actorId }, body,
  });
  if (!response.ok) {
    if ([400, 401, 403, 404, 409, 422].includes(response.status)) deny("REQUEST_DENIED");
    throw Error("UNCONFIRMED_RESPONSE");
  }
  return json(response);
}
export async function provisionSalesServiceActor(scope: ServiceActorScope, input: ServiceActorFields, signal: AbortSignal): Promise<ServiceActorReceipt> {
  if (!eligibleServiceActorScope(scope)) deny("OWNER_SCOPE_REQUIRED");
  const key = storageKey(scope);
  noProjectWritePending(scope);
  if (inFlight.has(key) || getServiceActorPending(scope)) deny("ORIGINAL_ACTION_REQUIRED");
  const payload = fields(input); inFlight.add(key);
  let saved = false;
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    await requireCurrentOwner(scope, bounded); bounded.throwIfAborted(); noProjectWritePending(scope);
    const original: Original = { operation: "provision", ...payload, idempotencyKey: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const envelope: Envelope = { format: "website-sales-service-actor-pending-v1", origin: window.location.origin,
      workspaceId: scope.workspaceId, actorId: scope.actorId, contextProjectId: scope.contextProjectId, body: JSON.stringify(original) };
    window.sessionStorage.setItem(key, JSON.stringify(envelope)); saved = true;
    const result = receipt(await post(scope, original, envelope.body, bounded), scope, original, false);
    window.sessionStorage.removeItem(key); return result;
  } catch (error) {
    if (!saved) throw new ServiceActorClientError("DENIED", "PREPARATION_UNAVAILABLE");
    if (error instanceof ServiceActorClientError && error.outcome === "DENIED") {
      try { window.sessionStorage.removeItem(key); } catch { throw new ServiceActorClientError("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED"); }
      throw error;
    }
    throw new ServiceActorClientError("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED");
  } finally { inFlight.delete(key); }
}
export async function reconcileSalesServiceActor(scope: ServiceActorScope, signal: AbortSignal): Promise<ServiceActorReceipt | null> {
  if (!eligibleServiceActorScope(scope)) deny("OWNER_SCOPE_REQUIRED");
  const key = storageKey(scope), pending = getServiceActorPending(scope);
  if (pending?.state !== "UNKNOWN" || inFlight.has(key)) deny("ORIGINAL_ACTION_REQUIRED");
  const saved = load(scope)!; inFlight.add(key);
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    await requireCurrentOwner(scope, bounded);
    const value = await post(scope, saved.request, JSON.stringify({ ...JSON.parse(saved.envelope.body), operation: "reconcile" }), bounded);
    // NOT_FOUND does not exclude an original transaction which is still committing.
    if (value.status === "NOT_FOUND" && value.persisted === false) return null;
    const result = receipt(value, scope, saved.request, true);
    window.sessionStorage.removeItem(key); return result;
  } catch { throw new ServiceActorClientError("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED"); }
  finally { inFlight.delete(key); }
}

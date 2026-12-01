"use client";

import { csrfFetch } from "./security/csrf-client";
import { eligibleServiceActorScope, getServiceActorPending, requireCurrentOwner, serviceActorProjectWriteStorageKey,
  ServiceActorClientError, type ServiceActorScope } from "./website-sales-service-actor-client";

export type ServiceProjectSelection = Readonly<{ projectId: string; serviceActorId: string }>;
export type ServiceProjectPermission = ServiceProjectSelection & Readonly<{ permissionId: string; workspaceId: string;
  serviceAuthorityReference: string; version: number; authorityReference: string | null; memberStatus: "active" | "suspended";
  canRead: true; canEditDeals: boolean; canMoveDeals: false; canCloseDeals: false; canReopenDeals: false }>;
export type ServiceProjectWriteFields = ServiceProjectSelection & Readonly<{ permissionId: string; serviceAuthorityReference: string;
  expectedPermissionVersion: number; canEditDeals: boolean; authorityReference: string }>;
export type ServiceProjectWriteReceipt = ServiceProjectPermission & Readonly<{ commandId: string; auditReference: string; replayed: boolean }>;
type Original = ServiceProjectWriteFields & { operation: "set"; idempotencyKey: string; correlationId: string };
type Envelope = { format: "website-sales-service-project-write-pending-v1"; origin: string; actorId: string;
  workspaceId: string; contextProjectId: string | null; body: string };
export type ServiceProjectWritePending = { state: "IN_FLIGHT" | "UNKNOWN" | "INVALID" | "SCOPE_CHANGED"; fields?: ServiceProjectWriteFields };
const endpoint = "/api/settings/access/service-actors/project-permission", contract = "website-sales-service-project-write-v1";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const inFlight = new Set<string>();
const deny = (code: string): never => { throw new ServiceActorClientError("DENIED", code); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("INVALID_RESPONSE");
  return value as Record<string, unknown>;
}
async function json(response: Response) {
  if (!response.body) throw Error("EMPTY_RESPONSE");
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const value = await reader.read(); if (value.done) break;
    size += value.value.length; if (size > 16_384) { await reader.cancel(); throw Error("RESPONSE_TOO_LARGE"); } chunks.push(value.value);
  } } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}
function selection(value: ServiceProjectSelection) {
  if (!uuid.test(value.projectId) || !uuid.test(value.serviceActorId)) deny("INVALID_SELECTION");
  return { projectId: value.projectId, serviceActorId: value.serviceActorId };
}
function fields(value: ServiceProjectWriteFields): ServiceProjectWriteFields {
  const result = { ...selection(value), permissionId: value.permissionId, serviceAuthorityReference: value.serviceAuthorityReference.trim(),
    expectedPermissionVersion: value.expectedPermissionVersion, canEditDeals: value.canEditDeals, authorityReference: value.authorityReference.trim() };
  if (!uuid.test(result.permissionId) || !Number.isSafeInteger(result.expectedPermissionVersion) || result.expectedPermissionVersion < 0
    || result.expectedPermissionVersion > 999999998 || typeof result.canEditDeals !== "boolean"
    || !result.serviceAuthorityReference || result.serviceAuthorityReference.length > 200 || !result.authorityReference || result.authorityReference.length > 200) deny("INVALID_PERMISSION");
  return result;
}
function load(scope: ServiceActorScope): { envelope: Envelope; original: Original } | null {
  const raw = window.sessionStorage.getItem(serviceActorProjectWriteStorageKey(scope));
  if (raw === null) return null;
  if (raw.length > 10_000) throw Error("INVALID_RECOVERY");
  const e = record(JSON.parse(raw));
  if (Object.keys(e).sort().join(",") !== "actorId,body,contextProjectId,format,origin,workspaceId"
    || e.format !== "website-sales-service-project-write-pending-v1" || e.origin !== window.location.origin || e.actorId !== scope.actorId
    || e.workspaceId !== scope.workspaceId || typeof e.body !== "string"
    || e.contextProjectId !== null && (typeof e.contextProjectId !== "string" || !uuid.test(e.contextProjectId))) throw Error("INVALID_RECOVERY");
  const original = record(JSON.parse(e.body));
  if (Object.keys(original).sort().join(",") !== "authorityReference,canEditDeals,correlationId,expectedPermissionVersion,idempotencyKey,operation,permissionId,projectId,serviceActorId,serviceAuthorityReference"
    || original.operation !== "set" || !v4.test(String(original.idempotencyKey)) || !v4.test(String(original.correlationId))
    || ["projectId", "serviceActorId", "permissionId", "serviceAuthorityReference", "authorityReference"].some(key => typeof original[key] !== "string")) throw Error("INVALID_RECOVERY");
  const normalized = fields(original as unknown as ServiceProjectWriteFields);
  if (Object.entries(normalized).some(([key, value]) => original[key] !== value)) throw Error("INVALID_RECOVERY");
  return { envelope: e as unknown as Envelope, original: original as unknown as Original };
}
export function getServiceProjectWritePending(scope: ServiceActorScope): ServiceProjectWritePending | null {
  if (!eligibleServiceActorScope(scope) || typeof window === "undefined") return null;
  try {
    const saved = load(scope); if (!saved) return null;
    if (saved.envelope.contextProjectId !== scope.contextProjectId) return { state: "SCOPE_CHANGED" };
    return { state: inFlight.has(serviceActorProjectWriteStorageKey(scope)) ? "IN_FLIGHT" : "UNKNOWN", fields: fields(saved.original) };
  } catch { return { state: "INVALID" }; }
}
function permission(raw: unknown, scope: ServiceActorScope, selected: ServiceProjectSelection): ServiceProjectPermission {
  const p = record(raw);
  if (!uuid.test(String(p.permissionId)) || p.workspaceId !== scope.workspaceId || p.projectId !== selected.projectId || p.serviceActorId !== selected.serviceActorId
    || p.identityPurpose !== "website_sales_service" || p.credentialState !== "disabled" || !["active", "suspended"].includes(String(p.memberStatus))
    || typeof p.serviceAuthorityReference !== "string" || !p.serviceAuthorityReference || p.serviceAuthorityReference.length > 200
    || !Number.isSafeInteger(p.version) || Number(p.version) < 0 || Number(p.version) > 999999999
    || (p.version === 0 ? p.authorityReference !== null || p.canEditDeals !== false : typeof p.authorityReference !== "string" || !p.authorityReference || p.authorityReference.length > 200)
    || p.canRead !== true || typeof p.canEditDeals !== "boolean" || ["canMoveDeals", "canCloseDeals", "canReopenDeals"].some(key => p[key] !== false)) throw Error("UNCONFIRMED_PERMISSION");
  return { permissionId: String(p.permissionId), workspaceId: scope.workspaceId, projectId: selected.projectId, serviceActorId: selected.serviceActorId,
    serviceAuthorityReference: p.serviceAuthorityReference, version: Number(p.version), authorityReference: p.authorityReference as string | null,
    memberStatus: p.memberStatus as "active" | "suspended", canRead: true, canEditDeals: p.canEditDeals, canMoveDeals: false, canCloseDeals: false, canReopenDeals: false };
}
export async function readServiceProjectPermission(scope: ServiceActorScope, selected: ServiceProjectSelection, signal: AbortSignal) {
  if (!eligibleServiceActorScope(scope) || getServiceActorPending(scope) || getServiceProjectWritePending(scope)) deny("ORIGINAL_ACTION_REQUIRED");
  const exact = selection(selected), bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  await requireCurrentOwner(scope, bounded); bounded.throwIfAborted();
  const response = await fetch(new URL(endpoint + "?" + new URLSearchParams({ workspaceId: scope.workspaceId, ...exact }), window.location.origin), {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal: bounded, headers: { "X-Novalure-Expected-Actor": scope.actorId },
  });
  if (!response.ok) deny("PERMISSION_READ_DENIED");
  const value = await json(response); bounded.throwIfAborted();
  if (value.contractVersion !== contract || value.readOnly !== true) throw Error("UNCONFIRMED_PERMISSION");
  return permission(value.data, scope, exact);
}
async function post(scope: ServiceActorScope, original: Original, body: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await csrfFetch(new URL(endpoint + "?" + new URLSearchParams({ workspaceId: scope.workspaceId }), window.location.origin), {
    method: "POST", credentials: "same-origin", redirect: "error", signal,
    headers: { "Content-Type": "application/json", "Idempotency-Key": original.idempotencyKey, "X-Correlation-Id": original.correlationId,
      "X-Novalure-Expected-Actor": scope.actorId }, body,
  });
  if (!response.ok) {
    if ([400, 401, 403, 404, 409, 422].includes(response.status)) deny("PERMISSION_WRITE_DENIED");
    throw Error("UNCONFIRMED_RESPONSE");
  }
  return json(response);
}
function receipt(value: Record<string, unknown>, scope: ServiceActorScope, original: Original, reconcile: boolean): ServiceProjectWriteReceipt {
  const saved = permission(value.data, scope, original);
  if (value.contractVersion !== contract || value.persisted !== true || typeof value.replayed !== "boolean"
    || reconcile && (value.status !== "COMMITTED" || value.replayed !== true) || !uuid.test(String(value.commandId)) || !uuid.test(String(value.auditReference))
    || saved.permissionId !== original.permissionId || saved.serviceAuthorityReference !== original.serviceAuthorityReference
    || saved.version !== original.expectedPermissionVersion + 1 || saved.canEditDeals !== original.canEditDeals || saved.authorityReference !== original.authorityReference) throw Error("UNCONFIRMED_RECEIPT");
  return { ...saved, commandId: String(value.commandId), auditReference: String(value.auditReference), replayed: value.replayed };
}
export async function setServiceProjectWrite(scope: ServiceActorScope, input: ServiceProjectWriteFields, signal: AbortSignal) {
  if (!eligibleServiceActorScope(scope) || getServiceActorPending(scope) || getServiceProjectWritePending(scope)) deny("ORIGINAL_ACTION_REQUIRED");
  const key = serviceActorProjectWriteStorageKey(scope), normalized = fields(input);
  if (inFlight.has(key)) deny("ORIGINAL_ACTION_REQUIRED");
  inFlight.add(key); let saved = false;
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    await requireCurrentOwner(scope, bounded); bounded.throwIfAborted();
    if (getServiceActorPending(scope)) deny("ORIGINAL_ACTION_REQUIRED");
    const original: Original = { operation: "set", ...normalized, idempotencyKey: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const envelope: Envelope = { format: "website-sales-service-project-write-pending-v1", origin: window.location.origin,
      actorId: scope.actorId, workspaceId: scope.workspaceId, contextProjectId: scope.contextProjectId, body: JSON.stringify(original) };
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
export async function reconcileServiceProjectWrite(scope: ServiceActorScope, signal: AbortSignal): Promise<ServiceProjectWriteReceipt | null> {
  if (!eligibleServiceActorScope(scope) || getServiceActorPending(scope)) deny("ORIGINAL_ACTION_REQUIRED");
  const key = serviceActorProjectWriteStorageKey(scope);
  if (getServiceProjectWritePending(scope)?.state !== "UNKNOWN" || inFlight.has(key)) deny("ORIGINAL_ACTION_REQUIRED");
  const saved = load(scope)!; inFlight.add(key);
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]); await requireCurrentOwner(scope, bounded);
    const value = await post(scope, saved.original, JSON.stringify({ ...JSON.parse(saved.envelope.body), operation: "reconcile" }), bounded);
    if (value.contractVersion === contract && value.status === "NOT_FOUND" && value.persisted === false) return null;
    const result = receipt(value, scope, saved.original, true); window.sessionStorage.removeItem(key); return result;
  } catch { throw new ServiceActorClientError("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED"); }
  finally { inFlight.delete(key); }
}

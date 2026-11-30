"use client";

import { csrfFetch } from "./security/csrf-client";
import { assertSalesWriteBarrier } from "./website-sales-write-barrier";
import { websiteSalesDiscoveryCandidateSchema, websiteSalesDiscoveryContract, websiteSalesDiscoveryRegisterSchema,
  type WebsiteSalesDiscoveryCandidate, type WebsiteSalesDiscoveryMatch, type WebsiteSalesDiscoveryReceipt,
  type WebsiteSalesDiscoveryRegister } from "./website-sales-discovery";

export class DiscoveryClientError extends Error {
  constructor(readonly outcome: "DENIED" | "UNKNOWN", readonly code: string) { super(code); }
}
export type DiscoveryPending = { request: WebsiteSalesDiscoveryRegister | null; body: string; createdAt: string;
  state: "IN_FLIGHT" | "UNKNOWN"; recoveryError?: true; notFound?: boolean };
const pending = new Map<string, DiscoveryPending>(), listeners = new Set<() => void>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = /^[a-f0-9]{64}$/;
const notify = () => { for (const listener of listeners) listener(); };
export function subscribeDiscoveryPending(listener: () => void) {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
function fail(outcome: "DENIED" | "UNKNOWN", code: string): never { throw new DiscoveryClientError(outcome, code); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("INVALID_RESPONSE");
  return value as Record<string, unknown>;
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
}
async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
function key(workspaceId: string, actorId: string) {
  if (!uuid.test(workspaceId) || !uuid.test(actorId)) fail("DENIED", "SCOPE_INVALID");
  return "novalure.website-sales-discovery.pending.v1:" + actorId + ":" + workspaceId;
}
function contactFree(candidate: WebsiteSalesDiscoveryCandidate) {
  if (candidate.contacts.length) fail("DENIED", "CONTACTS_OUTSIDE_DISCOVERY_ENTRY");
  return candidate;
}
export function parseDiscoveryPreparation(raw: string): WebsiteSalesDiscoveryCandidate {
  if (new TextEncoder().encode(raw).byteLength > 65_536) fail("DENIED", "SOURCE_FILE_TOO_LARGE");
  const value = object(JSON.parse(raw));
  if (value.schema !== "sales-public-discovery-preparation/v1") fail("DENIED", "SOURCE_FILE_INVALID");
  return contactFree(websiteSalesDiscoveryCandidateSchema.parse(value.candidate));
}
function load(workspaceId: string, actorId: string): DiscoveryPending | null {
  const storageKey = key(workspaceId, actorId), current = pending.get(storageKey);
  if (current) return current;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (raw === null) return null;
    if (new TextEncoder().encode(raw).byteLength > 150_000) throw Error();
    const saved = object(JSON.parse(raw));
    if (Object.keys(saved).sort().join(",") !== "actorId,body,createdAt,format,workspaceId"
      || saved.format !== "website-sales-discovery-pending-v1" || saved.workspaceId !== workspaceId || saved.actorId !== actorId
      || typeof saved.body !== "string" || new TextEncoder().encode(saved.body).byteLength > 65_536
      || typeof saved.createdAt !== "string" || !Number.isFinite(Date.parse(saved.createdAt))) throw Error();
    const rawBody: unknown = JSON.parse(saved.body), request = websiteSalesDiscoveryRegisterSchema.parse(rawBody);
    if (request.operation !== "register" || canonical(rawBody) !== canonical(request) || request.candidate.contacts.length
      || request.decision.contactId !== null || request.decision.createContact || !request.decision.reviewed) throw Error();
    const restored: DiscoveryPending = { request, body: saved.body, createdAt: saved.createdAt, state: "UNKNOWN" };
    pending.set(storageKey, restored); return restored;
  } catch {
    const damaged: DiscoveryPending = { request: null, body: "", createdAt: "", state: "UNKNOWN", recoveryError: true };
    pending.set(storageKey, damaged); return damaged;
  }
}
export function discoveryPending(workspaceId: string, actorId: string): DiscoveryPending | null {
  const value = load(workspaceId, actorId); return value ? structuredClone(value) : null;
}
function persist(workspaceId: string, actorId: string, value: DiscoveryPending) {
  if (typeof window === "undefined" || new TextEncoder().encode(value.body).byteLength > 65_536) fail("DENIED", "RECOVERY_STORAGE_REQUIRED");
  window.sessionStorage.setItem(key(workspaceId, actorId), JSON.stringify({ format: "website-sales-discovery-pending-v1",
    workspaceId, actorId, body: value.body, createdAt: value.createdAt }));
}
function clear(workspaceId: string, actorId: string) {
  window.sessionStorage.removeItem(key(workspaceId, actorId)); pending.delete(key(workspaceId, actorId)); notify();
}
async function post(workspaceId: string, body: string, write: boolean, reference?: WebsiteSalesDiscoveryRegister, signal?: AbortSignal) {
  const controller = new AbortController(), abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) controller.abort();
  let timer: ReturnType<typeof setTimeout> | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    return await Promise.race([(async () => {
      const response = await csrfFetch(new Request(new URL("/api/crm/website-sales/discovery?workspaceId=" + encodeURIComponent(workspaceId), window.location.origin), {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json", ...(reference ? { "Idempotency-Key": reference.idempotencyKey, "X-Correlation-Id": reference.correlationId } : {}) }, body,
      }));
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        fail(response.status >= 400 && response.status < 500 && response.status !== 408 ? "DENIED" : write ? "UNKNOWN" : "DENIED", "HTTP_" + response.status);
      }
      reader = response.body?.getReader(); if (!reader) throw Error();
      const chunks: Uint8Array[] = []; let size = 0;
      for (;;) {
        const part = await reader.read(); controller.signal.throwIfAborted(); if (part.done) break;
        size += part.value.byteLength; if (size > 131_072) { void reader.cancel().catch(() => undefined); throw Error(); } chunks.push(part.value);
      }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
      return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    })(), new Promise<never>((_, reject) => { timer = setTimeout(() => {
      controller.abort(); void reader?.cancel().catch(() => undefined); reject(new DiscoveryClientError(write ? "UNKNOWN" : "DENIED", "TIMEOUT"));
    }, 15_000); })]);
  } catch (error) {
    if (error instanceof DiscoveryClientError) throw error;
    fail(write ? "UNKNOWN" : "DENIED", "RESPONSE_UNCONFIRMED");
  } finally { if (timer) clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}
export async function matchDiscovery(workspaceId: string, actorId: string, projectId: string, raw: WebsiteSalesDiscoveryCandidate, signal: AbortSignal) {
  key(workspaceId, actorId);
  if (!uuid.test(projectId) || load(workspaceId, actorId)) fail("DENIED", "ORIGINAL_ACTION_REQUIRED");
  const candidate = contactFree(websiteSalesDiscoveryCandidateSchema.parse(raw));
  const value = await post(workspaceId, JSON.stringify({ contractVersion: websiteSalesDiscoveryContract, operation: "match", projectId, candidate }), false, undefined, signal);
  const match = value as unknown as WebsiteSalesDiscoveryMatch;
  if (match.contractVersion !== websiteSalesDiscoveryContract || match.workspaceId !== workspaceId || match.projectId !== projectId
    || match.canContact !== false || match.contactId !== null || !sha256.test(match.candidateDigest) || !sha256.test(match.matchDigest)
    || !["NEW", "MATCH", "AMBIGUOUS"].includes(match.status) || !Array.isArray(match.reasons) || !match.reasons.every(v => typeof v === "string")
    || !Array.isArray(match.companies) || match.companies.length > 50 || !match.companies.every(v => uuid.test(v.companyId) && typeof v.name === "string" && Number.isSafeInteger(v.version) && v.version > 0 && Array.isArray(v.reasons) && v.reasons.every(r => typeof r === "string"))
    || !Array.isArray(match.locations) || match.locations.length > 200 || !match.locations.every(v => uuid.test(v.locationId) && typeof v.address === "string" && Number.isSafeInteger(v.version) && v.version > 0 && match.companies.some(c => c.companyId === v.companyId))
    || !Array.isArray(match.contacts) || match.contacts.length || !Array.isArray(match.existingLeads) || match.existingLeads.length) fail("DENIED", "MATCH_INVALID");
  if (match.identity !== null && (!match.identity || match.identity.workspaceId !== workspaceId || match.identity.projectId !== projectId
    || !match.locations.some(v => v.companyId === match.identity?.companyId && v.locationId === match.identity?.locationId))) fail("DENIED", "MATCH_SCOPE_INVALID");
  const { matchDigest: returnedDigest, ...matched } = value;
  if (match.candidateDigest !== await digest(candidate) || returnedDigest !== await digest(matched)) fail("DENIED", "MATCH_BINDING_INVALID");
  signal.throwIfAborted(); return match;
}
async function committed(value: Record<string, unknown>, workspaceId: string, request: WebsiteSalesDiscoveryRegister): Promise<WebsiteSalesDiscoveryReceipt> {
  if (value.contractVersion !== websiteSalesDiscoveryContract || value.workspaceId !== workspaceId || value.projectId !== request.projectId
    || value.correlationId !== request.correlationId || value.persisted !== true || !uuid.test(String(value.commandId))
    || !uuid.test(String(value.auditReference)) || typeof value.replayed !== "boolean") throw Error("RECEIPT_INVALID");
  const data = object(value.data) as unknown as WebsiteSalesDiscoveryReceipt, identity = data.identity;
  if (!identity || identity.workspaceId !== workspaceId || identity.projectId !== request.projectId || !uuid.test(identity.companyId) || !uuid.test(identity.locationId)
    || request.decision.companyId && identity.companyId !== request.decision.companyId || request.decision.locationId && identity.locationId !== request.decision.locationId
    || data.canContact !== false || data.contactId !== null || !Number.isSafeInteger(data.locationVersion) || data.locationVersion < 1
    || !Array.isArray(data.existingLeads) || data.existingLeads.length || canonical(data.candidate) !== canonical(request.candidate)
    || canonical(data.decision) !== canonical(request.decision) || data.candidateDigest !== await digest(request.candidate)) throw Error("RECEIPT_SCOPE_INVALID");
  return data;
}
export async function registerDiscovery(workspaceId: string, actorId: string, projectId: string, candidate: WebsiteSalesDiscoveryCandidate,
  matchDigest: string, decision: WebsiteSalesDiscoveryRegister["decision"]) {
  assertSalesWriteBarrier("discovery", workspaceId, actorId);
  if (load(workspaceId, actorId)) fail("UNKNOWN", "ORIGINAL_ACTION_REQUIRED");
  const request = websiteSalesDiscoveryRegisterSchema.parse({ contractVersion: websiteSalesDiscoveryContract, operation: "register", projectId,
    candidate: contactFree(candidate), expectedMatchDigest: matchDigest, decision, idempotencyKey: crypto.randomUUID(), correlationId: crypto.randomUUID() });
  if (request.decision.contactId !== null || request.decision.createContact || !request.decision.reviewed) fail("DENIED", "DECISION_INVALID");
  const attempt: DiscoveryPending = { request, body: JSON.stringify(request), createdAt: new Date().toISOString(), state: "IN_FLIGHT" };
  try { persist(workspaceId, actorId, attempt); } catch { fail("DENIED", "RECOVERY_STORAGE_REQUIRED"); }
  pending.set(key(workspaceId, actorId), attempt); notify();
  try {
    const result = await committed(await post(workspaceId, attempt.body, true, request), workspaceId, request);
    clear(workspaceId, actorId); return result;
  } catch (error) {
    if (error instanceof DiscoveryClientError && error.outcome === "DENIED") {
      try { clear(workspaceId, actorId); } catch { attempt.state = "UNKNOWN"; notify(); fail("UNKNOWN", "RECOVERY_STORAGE_REQUIRED"); }
      throw error;
    }
    attempt.state = "UNKNOWN"; notify(); fail("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED");
  }
}
export async function recoverDiscovery(workspaceId: string, actorId: string, mode: "reconcile" | "retry" = "reconcile"): Promise<WebsiteSalesDiscoveryReceipt | null> {
  const attempt = load(workspaceId, actorId);
  if (!attempt?.request || attempt.recoveryError || attempt.state !== "UNKNOWN") fail("UNKNOWN", "ORIGINAL_ACTION_REQUIRED");
  if (mode === "retry") {
    if (!attempt.notFound) fail("UNKNOWN", "ORIGINAL_READ_REQUIRED");
    assertSalesWriteBarrier("discovery", workspaceId, actorId);
  }
  const request = attempt.request; attempt.state = "IN_FLIGHT"; attempt.notFound = false; notify();
  try {
    const body = mode === "retry" ? attempt.body : JSON.stringify({ ...JSON.parse(attempt.body), operation: "reconcile" });
    const value = await post(workspaceId, body, true, request);
    if (mode === "reconcile") {
      if (value.contractVersion !== websiteSalesDiscoveryContract || value.workspaceId !== workspaceId || value.projectId !== request.projectId || value.correlationId !== request.correlationId) throw Error();
      if (value.status === "NOT_FOUND" && value.persisted === false) {
        // An in-flight original may still commit. Keep its key and body; never start a replacement.
        attempt.state = "UNKNOWN"; attempt.notFound = true; notify(); return null;
      }
      if (value.status !== "COMMITTED" || value.replayed !== true) throw Error();
    }
    const result = await committed(value, workspaceId, request);
    clear(workspaceId, actorId); return result;
  } catch { attempt.state = "UNKNOWN"; notify(); fail("UNKNOWN", "ORIGINAL_ACTION_UNCONFIRMED"); }
}

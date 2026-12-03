import "server-only";
import { randomUUID } from "node:crypto";
import {
  StudioEnquiryError, parseStudioEnquiryRequest, studioEnquiryHash,
  studioEnquiryProject, studioEnquiryProductionOrigin, studioEnquiryStudioOrigin, studioEnquiryStudioProject,
  studioEnquiryPublicPolicy,
  studioEnquiryRequestOriginAllowed, verifyStudioEnquirySignature, verifyStudioSyntheticTestProof,
  type StudioEnquiryRequest,
} from "./studio-enquiry-contract";

declare const verifiedOwnerTest: unique symbol;
/** Host-only capability. A JSON property or a type assertion cannot mint it. */
export type StudioOwnerTestContext = Readonly<{ [verifiedOwnerTest]: true }>;
export type StudioOwnerTestVerification = Readonly<{
  proofId: string; authorityReference: string; checkedAtMs: number; verifiedAtMs: number; ingressExpiresAtMs: number;
}>;
const contexts = new WeakMap<StudioOwnerTestContext, Readonly<{
  requestHash: string; checkedAtMs: number; expiresAtMs: number;
}>>();
const unavailable = (): never => { throw new StudioEnquiryError("synthetic_test_not_authorized", 403); };

/** Reuse both existing signatures and the existing production scope. No new wire protocol. */
export function verifyStudioOwnerTestRequest(input: {
  request: Pick<Request, "url" | "headers">; rawBody: string; payload: StudioEnquiryRequest;
  env?: NodeJS.ProcessEnv; nowMs?: number;
}): StudioOwnerTestContext | null {
  const { request, rawBody, payload } = input, env = input.env ?? process.env, checkedAtMs = input.nowMs ?? Date.now();
  if (env.VERCEL_ENV !== "production" || !payload.snapshot.syntheticTest) return null;
  if (!Number.isSafeInteger(checkedAtMs) || checkedAtMs <= 0 || env.VERCEL !== "1" ||
      env.VERCEL_PROJECT_ID !== studioEnquiryProject || env.STUDIO_PUBLIC_ENQUIRY_ENABLED !== "1" ||
      !env.STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID?.trim() || env.STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID !== studioEnquiryProject ||
      env.STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN !== studioEnquiryProductionOrigin ||
      env.STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID !== studioEnquiryStudioProject ||
      env.STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN !== studioEnquiryStudioOrigin ||
      payload.snapshot.consent.policyVersion !== studioEnquiryPublicPolicy ||
      !/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA ?? "") ||
      env.STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA !== env.VERCEL_GIT_COMMIT_SHA ||
      !studioEnquiryRequestOriginAllowed(request, env) ||
      request.headers.get("x-studio-origin") !== studioEnquiryStudioOrigin ||
      request.headers.get("x-studio-project-id") !== studioEnquiryStudioProject) unavailable();
  let parsed: StudioEnquiryRequest;
  try { parsed = parseStudioEnquiryRequest(JSON.parse(rawBody)); } catch { return unavailable(); }
  if (JSON.stringify(parsed) !== JSON.stringify(payload) || request.headers.get("idempotency-key") !== payload.operationId ||
      !verifyStudioEnquirySignature(rawBody, request.headers.get("x-novalure-timestamp"),
        request.headers.get("x-novalure-signature"), env.STUDIO_ENQUIRY_SIGNING_SECRET, checkedAtMs) ||
      !verifyStudioSyntheticTestProof(payload, request.headers.get("x-studio-synthetic-test-proof"), env, checkedAtMs)) unavailable();
  const bodyTimestampMs = Number(request.headers.get("x-novalure-timestamp")) * 1000;
  const ownerTimestampMs = Number(request.headers.get("x-studio-synthetic-test-proof")!.split(".")[0]) * 1000;
  const expiresAtMs = Math.min(bodyTimestampMs + 300_000, ownerTimestampMs + 300_000, checkedAtMs + 300_000);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= checkedAtMs) unavailable();
  const context = Object.freeze({}) as StudioOwnerTestContext;
  contexts.set(context, Object.freeze({ requestHash: studioEnquiryHash(JSON.stringify(payload)), checkedAtMs, expiresAtMs }));
  return context;
}

function boundOwnerTestContext(context: StudioOwnerTestContext, payload: StudioEnquiryRequest, nowMs: number) {
  const bound = contexts.get(context);
  if (!bound || payload.action !== "finalize" || !payload.snapshot.syntheticTest ||
      bound.requestHash !== studioEnquiryHash(JSON.stringify(payload))) return unavailable();
  if (!Number.isSafeInteger(nowMs) || nowMs < bound.checkedAtMs || nowMs >= bound.expiresAtMs)
    throw new StudioEnquiryError("owner_test_proof_expired", 403);
  return bound;
}

/** Freshness gate for a new acceptance only, never a lifetime for the durable saved proof. */
export function assertStudioOwnerTestContext(context: StudioOwnerTestContext, payload: StudioEnquiryRequest, nowMs = Date.now()): void {
  boundOwnerTestContext(context, payload, nowMs);
}

/** Called only after locking the original reserved row. DB replaces verifiedAtMs with its own attestation. */
export function createStudioOwnerTestVerification(context: StudioOwnerTestContext, payload: StudioEnquiryRequest,
  nowMs = Date.now()): StudioOwnerTestVerification {
  const bound = boundOwnerTestContext(context, payload, nowMs);
  const proofId = randomUUID();
  return Object.freeze({ proofId, authorityReference: `studio-owner-test-v1:${proofId}`,
    checkedAtMs: bound.checkedAtMs, verifiedAtMs: bound.checkedAtMs, ingressExpiresAtMs: bound.expiresAtMs });
}

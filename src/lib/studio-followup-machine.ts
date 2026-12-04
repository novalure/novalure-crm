import "server-only";
import { createPublicKey, randomUUID, verify } from "node:crypto";
import { CrmCommandError } from "./crm-command";
import { CrmMachineAuthError, getCrmMachineBearer, verifyCrmMachineToken, type CrmMachineAuthOptions } from "./crm-machine-auth";
import { queryAuthenticationRows, withTenantTransaction, type TenantTransactionOptions } from "./db/tenant-client";
import { studioEnquiryCrmProject, studioEnquiryProject } from "./studio-enquiry-contract";
import { websiteSalesWorkspaceId } from "./website-sales-ingestion";
import { assertStudioFollowupArtifactBinding, parseStudioFollowupEnvelope, studioFollowupCommandBytes,
  studioFollowupRequestHash, studioFollowupSemanticEffectKey, type StudioFollowupEnvelope } from "./studio-followup-contract";

const path = "/api/integrations/evelyn/website-sales";
const domain = `website-sales-machine-v1.POST.${path}`;
const responseHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Options = TenantTransactionOptions & { machineAuth?: CrmMachineAuthOptions };
type Principal = { id: string; workspace_id: string; actor_user_id: string; identity_id: string };
type Grant = { id: string; workload_id: string; workspace_id: string; actor_user_id: string; project_id: string;
  form_id: string; scopes: string[]; delegation_public_key: string; receiver_project: string;
  receiver_deployment_id: string; receiver_revision: string; effect_authority_class: string };
function deny(code = "STUDIO_FOLLOWUP_DENIED", status = 403): never {
  throw new CrmCommandError(code, "The Studio operation is not currently authorized.", status);
}
function receiver(request: Request, env: NodeJS.ProcessEnv) {
  const url = new URL(request.url);
  if (request.method !== "POST" || request.headers.has("cookie") || request.headers.has("origin") ||
      url.protocol !== "https:" || url.pathname !== path || url.search || url.hash || url.port || url.username || url.password ||
      env.VERCEL !== "1" || env.VERCEL_ENV !== "production" || env.VERCEL_PROJECT_ID !== studioEnquiryProject ||
      env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== "production" || !env.VERCEL_URL || url.hostname !== env.VERCEL_URL ||
      !/^novalure-[a-z0-9]+-novalure\.vercel\.app$/.test(url.hostname) ||
      !env.VERCEL_DEPLOYMENT_ID || !/^dpl_[A-Za-z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID) ||
      !env.VERCEL_GIT_COMMIT_SHA || !/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA)) deny();
  return { deployment: env.VERCEL_DEPLOYMENT_ID, revision: env.VERCEL_GIT_COMMIT_SHA };
}
function delegation(request: Request) {
  const value = request.headers.get("x-evelyn-delegation") ?? "", parts = value.split(".");
  if (value.length > 2048 || parts.length !== 4 || parts[0] !== "v1" || !uuidV4.test(parts[1]!) ||
      !/^[A-Za-z0-9_-]+$/.test(parts[2]!) || !/^[A-Za-z0-9_-]{86}$/.test(parts[3]!)) deny("STUDIO_DELEGATION_INVALID", 401);
  return { id: parts[1]!, proof: parts[2]!, signature: parts[3]! };
}
function verifySignature(proof: ReturnType<typeof delegation>, grant: Grant, body: StudioFollowupEnvelope, seconds: number) {
  try {
    const key = createPublicKey({ key: Buffer.from(grant.delegation_public_key, "base64url"), type: "spki", format: "der" });
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(`${domain}.${proof.id}.${proof.proof}`), key,
      Buffer.from(proof.signature, "base64url"))) return deny("STUDIO_DELEGATION_INVALID", 401);
    const raw: unknown = JSON.parse(Buffer.from(proof.proof, "base64url").toString("utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return deny("STUDIO_DELEGATION_INVALID", 401);
    const p = raw as Record<string, unknown>;
    if (Object.keys(p).length !== 4 || !["issuedAt", "expiresAt", "nonce", "requestHash"].every(k => Object.hasOwn(p, k)) ||
        !Number.isSafeInteger(p.issuedAt) || !Number.isSafeInteger(p.expiresAt) || Number(p.issuedAt) > seconds + 30 ||
        Number(p.expiresAt) <= seconds || Number(p.expiresAt) <= Number(p.issuedAt) ||
        Number(p.expiresAt) - Number(p.issuedAt) > 300 || !uuidV4.test(String(p.nonce)) ||
        p.requestHash !== studioFollowupRequestHash(body)) return deny("STUDIO_DELEGATION_INVALID", 401);
    return { nonce: String(p.nonce), expiresAt: Number(p.expiresAt) };
  } catch (error) {
    if (error instanceof CrmCommandError) throw error;
    return deny("STUDIO_DELEGATION_INVALID", 401);
  }
}

/** A separate, closed Studio purpose. It never uses the Company-based Sales
 * grants, generic project-write preflight or the existing Core/P1 identity. */
export async function handleStudioFollowupMachine(request: Request, input: unknown, options: Options = {}): Promise<Response> {
  const env = options.machineAuth?.env ?? process.env;
  if (env.CRM_STUDIO_FOLLOWUP_ENABLED !== "1") return Response.json({ code: "STUDIO_FOLLOWUP_DISABLED" }, { status: 503, headers: responseHeaders });
  try {
    const target = receiver(request, env), body = parseStudioFollowupEnvelope(input), proof = delegation(request);
    const token = getCrmMachineBearer(request.headers);
    if (!token) deny("STUDIO_FOLLOWUP_DENIED", 401);
    const claims = await verifyCrmMachineToken(token, options.machineAuth);
    if (claims.workspaceId !== websiteSalesWorkspaceId) deny();
    const identity = [claims.issuer, claims.audience, claims.projectId, claims.ownerId, claims.subject, claims.workspaceId, claims.environment];
    const principals = await queryAuthenticationRows<Principal>(`select * from public.crm_authenticate_studio_service_workload($1,$2,$3,$4,$5,$6::uuid,$7)`, identity, options);
    if (principals.length !== 1) deny();
    const principal = principals[0]!;
    if (principal.identity_id !== "EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY" || principal.workspace_id !== claims.workspaceId) deny();
    if (request.headers.has("x-correlation-id") && request.headers.get("x-correlation-id") !== body.request.execution.correlationId ||
        request.headers.has("idempotency-key")) deny("STUDIO_METADATA_MISMATCH", 400);
    if (body.operation !== "read") assertStudioFollowupArtifactBinding(body.request.command, body.request.execution.a1);
    const now = () => Math.floor((options.machineAuth?.now ?? new Date()).valueOf() / 1000);
    const result = await withTenantTransaction({ workspaceId: principal.workspace_id, actorId: principal.actor_user_id }, async tx => {
      // Same lock before lookup in execute AND UNKNOWN reconciliation. The key
      // is derived server-side from the original, never from a caller/grant.
      await tx.execute("select pg_advisory_xact_lock(hashtextextended($1,0))", [
        `crm-command:${principal.workspace_id}:${studioFollowupSemanticEffectKey(principal.workspace_id, body.request.command.original.operationId)}`,
      ]);
      const current = async () => {
        const fresh = await tx.query<Principal>(`select * from public.crm_authenticate_studio_service_workload($1,$2,$3,$4,$5,$6::uuid,$7)`, identity);
        if (fresh.length !== 1 || fresh[0]!.id !== principal.id || fresh[0]!.actor_user_id !== principal.actor_user_id || claims.expiresAt <= now()) deny();
        const grant = await tx.queryOne<Grant>(`select * from public.crm_lock_studio_service_delegation($1::uuid,$2::uuid,$3,$4)`,
          [principal.id, proof.id, target.deployment, target.revision]);
        if (!grant || grant.workload_id !== principal.id || grant.actor_user_id !== principal.actor_user_id ||
            grant.workspace_id !== principal.workspace_id || grant.project_id !== studioEnquiryCrmProject ||
            grant.receiver_project !== studioEnquiryProject || grant.receiver_deployment_id !== target.deployment ||
            grant.receiver_revision !== target.revision || grant.effect_authority_class !==
              (body.operation === "read" ? "STUDIO_READ" : body.operation === "execute" ? "A1_HOST" : "A1_RECOVERY") ||
            !grant.scopes.includes("crm.studio.intake.confirm") ||
            body.operation === "execute" && !grant.scopes.includes("crm.studio.followup.task") ||
            body.operation !== "execute" && grant.scopes.includes("crm.studio.followup.task")) deny();
        const source = await tx.queryOne<{ matched: boolean }>(`select public.crm_lock_studio_service_source_grant($1::uuid,$2::uuid,$3,$4) as matched`,
          [principal.id, body.request.execution.sourceGrantId, target.deployment, target.revision]);
        if (!source?.matched) deny();
        // The one-case Owner-Test admission may expire before its enclosing
        // SOURCE grant. Revalidate it after a late transport-event lock wait,
        // too. The stored receipt decides live/test; a caller cannot choose it.
        const original = body.request.command.original;
        const transfer = await tx.queryOne<{ matched: boolean }>(`select
          public.crm_studio_source_transfer_matches($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::integer,$7,$8::uuid,$9::uuid,$10,$11,'live',$12::timestamptz)
          or public.crm_studio_source_transfer_matches($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::integer,$7,$8::uuid,$9::uuid,$10,$11,'test',$12::timestamptz) as matched`,
          [principal.id, body.request.execution.sourceGrantId, principal.workspace_id, studioEnquiryCrmProject,
            original.operationId, original.revision, original.payloadHash, original.leadId, original.submissionId,
            target.deployment, target.revision, original.acceptedAt]);
        if (transfer?.matched !== true) deny("STUDIO_SOURCE_TRANSFER_UNCONFIRMED");
        return verifySignature(proof, grant, body, now());
      };
      const transport = await current();
      const recorded = await tx.queryOne<{ recorded: boolean }>(`select public.crm_record_studio_service_nonce($1::uuid,$2::uuid,$3,$4::bigint) as recorded`,
        [proof.id, transport.nonce, studioFollowupRequestHash(body), transport.expiresAt]);
      if (!recorded?.recorded) deny("STUDIO_NONCE_REPLAY", 409);
      const row = await tx.queryOne<{ result: Record<string, unknown> }>(`select public.crm_studio_followup($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::bigint) as result`,
        [principal.id, proof.id, body.request.execution.sourceGrantId, target.deployment, target.revision, body.operation,
          studioFollowupCommandBytes(body.request.command), Math.min(claims.expiresAt, transport.expiresAt)]);
      if (!row?.result || typeof row.result !== "object") deny("STUDIO_FOLLOWUP_UNCONFIRMED", 409);
      const event = await tx.queryOne<{ recorded: boolean }>(`select public.crm_record_studio_service_event($1::uuid,$2::uuid,$3,$4,$5::uuid,$6) as recorded`,
        [proof.id, transport.nonce, body.operation === "execute" ? "crm.studio.followup.task" : "crm.studio.intake.confirm",
          studioFollowupRequestHash(body), typeof row.result.auditReference === "string" ? row.result.auditReference : randomUUID(),
          row.result.status === "NOT_FOUND" ? "NOT_FOUND" : "SUCCESS"]);
      if (!event?.recorded) deny();
      // Recheck TTL/revoke/receiver after all business/audit lock waits. Failure
      // rolls the entire transaction back, including the transport nonce.
      await current();
      return row.result;
    }, options);
    return Response.json({ contractVersion: "website-sales-machine-v1", target: "studio", operation: body.operation,
      correlationId: body.request.execution.correlationId, ...result }, { headers: responseHeaders });
  } catch (error) {
    const known = error instanceof CrmCommandError || error instanceof CrmMachineAuthError;
    const sql = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    return Response.json({ contractVersion: "website-sales-machine-v1", code: known ? error.code : sql === "42501" ? "STUDIO_FOLLOWUP_DENIED" :
      ["23505", "40001", "40P01"].includes(sql) ? "STUDIO_FOLLOWUP_CONFLICT" : "STUDIO_FOLLOWUP_UNAVAILABLE" },
    { status: known ? error.status : sql === "42501" ? 403 : ["23505", "40001", "40P01"].includes(sql) ? 409 : 503, headers: responseHeaders });
  }
}

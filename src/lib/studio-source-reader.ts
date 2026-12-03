import "server-only";
import { createHash } from "node:crypto";
import { CrmMachineAuthError, getCrmMachineBearer, verifyCrmMachineToken, type CrmMachineAuthOptions } from "./crm-machine-auth";
import { CrmCommandError, type TenantTransaction } from "./crm-command";
import { queryRows, withPublicSubmissionTransaction } from "./db/client";
import { readKnowledgeJson } from "./knowledge-center/http";
import { studioEnquiryCrmProject, studioEnquiryProject } from "./studio-enquiry-contract";
import { websiteSalesActorId, websiteSalesFormId, websiteSalesWorkspaceId } from "./website-sales-ingestion";

export const studioSourcePath = "/api/integrations/evelyn/studio/source";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const cursorPattern = /^(0|[1-9][0-9]{0,18})\.[a-f0-9]{64}$/;
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const scope = { workspaceId: websiteSalesWorkspaceId, actorId: websiteSalesActorId };
export type StudioTransferBinding = {
  workspaceId: string; crmProjectId: string; operationId: string; revision: number;
  payloadHash: string; leadId: string; submissionId: string; acceptedAt?: string;
};
export type StudioAcceptedSourceTransfer = StudioTransferBinding & {
  state: "accepted"; acceptedAt: string; syntheticTest: boolean;
};
export type StudioOwnerTestSubject = StudioTransferBinding & {
  acceptedAt: string; formId: string; sourceGrantId: string;
};
export type StudioOwnerTestProof = StudioOwnerTestSubject & {
  proofId: string; status: "VERIFIED_ACTIVE"; authorityReference: string;
  verifiedAtMs: number; expiresAtMs: number;
};
type ReaderOptions = CrmMachineAuthOptions & {
  pool?: NonNullable<Parameters<typeof withPublicSubmissionTransaction>[2]>["pool"];
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, fields: string[]) => Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const iso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
function binding(v: Record<string, unknown>) {
  return v.workspaceId === websiteSalesWorkspaceId && v.crmProjectId === studioEnquiryCrmProject &&
    [v.operationId, v.leadId, v.submissionId].every(x => typeof x === "string" && uuid.test(x)) &&
    typeof v.payloadHash === "string" && hash.test(v.payloadHash) && Number.isSafeInteger(v.revision) && Number(v.revision) > 0;
}
const subjectFields = ["operationId", "revision", "payloadHash", "workspaceId", "crmProjectId", "formId", "leadId", "submissionId", "acceptedAt", "sourceGrantId"];
export function isStudioOwnerTestSubject(v: unknown): v is StudioOwnerTestSubject {
  return object(v) && exact(v, subjectFields) && binding(v) && v.formId === websiteSalesFormId &&
    typeof v.sourceGrantId === "string" && uuid.test(v.sourceGrantId) && iso(v.acceptedAt);
}
export function isStudioOwnerTestProof(v: unknown, subject: StudioOwnerTestSubject, nowMs: number): v is StudioOwnerTestProof {
  return object(v) && exact(v, [...subjectFields, "proofId", "status", "authorityReference", "verifiedAtMs", "expiresAtMs"]) &&
    subjectFields.every(k => v[k] === subject[k as keyof StudioOwnerTestSubject]) &&
    typeof v.proofId === "string" && uuid.test(v.proofId) && v.status === "VERIFIED_ACTIVE" &&
    v.authorityReference === `studio-owner-test-v1:${v.proofId}` && Number.isSafeInteger(v.verifiedAtMs) &&
    Number(v.verifiedAtMs) >= Date.parse(subject.acceptedAt) && Number(v.verifiedAtMs) <= nowMs &&
    Number.isSafeInteger(v.expiresAtMs) && Number(v.expiresAtMs) > nowMs;
}
export function parseStudioSourceInput(v: unknown): { cursor: string | null; limit: number } |
  { operation: "owner_test_proof"; subject: StudioOwnerTestSubject } | null {
  if (!object(v)) return null;
  if (exact(v, ["operation", "subject"]) && v.operation === "owner_test_proof" && isStudioOwnerTestSubject(v.subject)) {
    return { operation: v.operation, subject: v.subject };
  }
  if (!exact(v, ["cursor", "limit"]) || v.cursor !== null && (typeof v.cursor !== "string" || !cursorPattern.test(v.cursor)) ||
    typeof v.limit !== "number" || !Number.isSafeInteger(v.limit) || v.limit < 1 || v.limit > 25) return null;
  return { cursor: v.cursor as string | null, limit: v.limit };
}
function denied(): never { throw new CrmMachineAuthError("STUDIO_SOURCE_DENIED", 403); }
function receiver(request: Request, env: NodeJS.ProcessEnv) {
  const u = new URL(request.url);
  if (request.method !== "POST" || request.headers.has("cookie") || request.headers.has("origin") ||
    u.protocol !== "https:" || u.pathname !== studioSourcePath || u.search || u.hash || u.port || u.username || u.password ||
    env.VERCEL !== "1" || env.VERCEL_ENV !== "production" || env.VERCEL_PROJECT_ID !== studioEnquiryProject ||
    env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== "production" ||
    !env.VERCEL_URL || u.hostname !== env.VERCEL_URL || !/^novalure-[a-z0-9]+-novalure\.vercel\.app$/.test(u.hostname) ||
    !env.VERCEL_DEPLOYMENT_ID || !/^dpl_[A-Za-z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID) ||
    !env.VERCEL_GIT_COMMIT_SHA || !/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA)) denied();
  return { deploymentId: env.VERCEL_DEPLOYMENT_ID, revision: env.VERCEL_GIT_COMMIT_SHA };
}

// Every operation authenticates the same workload and current receiver-bound
// SOURCE grant. Lookup pins narrow that scope; they never select a new scope.
const gateSql = (studio: boolean) => `with principal as materialized (
  select id from public.${studio ? "crm_authenticate_studio_service_workload" : "crm_authenticate_autonomous_workload"}($1,$2,$3,$4,$5,$6::uuid,$7)
  where workspace_id=$6::uuid and identity_id='${studio ? "EVELYN_STUDIO_INTAKE_INTERNAL_IDENTITY" : "EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY"}'
), gate as materialized (
  select p.id,v.grant_id,v.after_seq from principal p
  cross join lateral public.crm_studio_source_position('production',p.id,$8,$9,$10,$11) v
  where clock_timestamp()<to_timestamp($12::double precision)
    ${studio ? "and public.crm_studio_service_source_grant_matches(p.id,v.grant_id,$8,$9)" : ""}
    and exists(select 1 from public.workspace_users a where a.workspace_id=$6::uuid and a.id=$13::uuid
      and a.status='active' and a.role='agent' and a.product_role='novalure_operator')
    and exists(select 1 from public.forms f where f.workspace_id=$6::uuid and f.id=$14::uuid and f.project_id=$15::uuid and f.status='aktiv')
)`;
const pageSql = (studio: boolean) => `${gateSql(studio)}, candidates as materialized (
  select t.* from gate g cross join lateral public.crm_studio_source_candidates(g.id,g.grant_id,g.after_seq,$16::integer+1) t
), page as materialized (
  select c.*,l.id is not null and s.id is not null as scope_valid
  from (select * from candidates order by source_seq limit $16::integer) c
  left join public.leads l on l.workspace_id=c.workspace_id and l.project_id=$15::uuid and l.id=c.lead_id
  left join public.form_submissions s on s.workspace_id=c.workspace_id and s.project_id=$15::uuid and s.id=c.submission_id
    and s.lead_id=c.lead_id and s.form_id=$14::uuid and s.mode=case when c.synthetic_test then 'test' else 'live' end
)
select g.grant_id as "sourceGrantId",coalesce((select bool_and(scope_valid) from page),true) as "scopeValid",
  coalesce((select jsonb_agg(jsonb_build_object('state','accepted','operationId',operation_id,'revision',revision,'payloadHash',payload_hash,
    'workspaceId',workspace_id,'crmProjectId',$15::uuid,'leadId',lead_id,'submissionId',submission_id,
    'acceptedAt',to_char(accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'syntheticTest',synthetic_test)
    order by source_seq) from page),'[]'::jsonb) as events,
  (select count(*)>$16::integer from candidates) as "hasMore",
  (select v.next_cursor from public.crm_studio_source_position('production',g.id,$8,$9,$10,$11,(select max(source_seq) from page)) v) as "nextCursor"
from gate g`;
const proofSql = (studio: boolean) => `${gateSql(studio)} select g.grant_id as "sourceGrantId",
  public.crm_studio_source_owner_test_proof(g.id,g.grant_id,$16::uuid,$17::integer,$18,$19::uuid,$20::uuid,$21::timestamptz) as proof
from gate g where g.grant_id=$22::uuid`;
function accepted(v: unknown): v is StudioAcceptedSourceTransfer {
  return object(v) && exact(v, ["state", "operationId", "revision", "payloadHash", "workspaceId", "crmProjectId", "leadId", "submissionId", "acceptedAt", "syntheticTest"]) &&
    binding(v) && v.state === "accepted" && iso(v.acceptedAt) && typeof v.syntheticTest === "boolean";
}
export async function readStudioSource(request: Request, options: ReaderOptions = {}): Promise<Response> {
  const env = options.env ?? process.env;
  if (env.CRM_STUDIO_SOURCE_ENABLED !== "1") return Response.json({ code: "STUDIO_SOURCE_DISABLED" }, { status: 503, headers });
  try {
    const target = receiver(request, env), bearer = getCrmMachineBearer(request.headers);
    // This server-owned selector is an explicit realm cutover. Never pick an
    // arbitrary identity from two otherwise identical production OIDC claims.
    const principalKind = env.CRM_STUDIO_SOURCE_PRINCIPAL_KIND ?? "CORE_LEGACY";
    if (principalKind !== "CORE_LEGACY" && principalKind !== "STUDIO_SERVICE") denied();
    const studio = principalKind === "STUDIO_SERVICE";
    const credential = request.headers.get("x-evelyn-studio-source") ?? "";
    if (!bearer || !/^[A-Za-z0-9_-]{43}$/.test(credential) || Buffer.from(credential, "base64url").toString("base64url") !== credential) denied();
    const claims = await verifyCrmMachineToken(bearer, options);
    if (claims.workspaceId !== scope.workspaceId) denied();
    const input = parseStudioSourceInput(await readKnowledgeJson(request, ["cursor", "limit", "operation", "subject"], 2048).catch(() => null));
    if (!input) return Response.json({ code: "STUDIO_SOURCE_INVALID_REQUEST" }, { status: 400, headers });
    const lookup = "operation" in input;
    const values: unknown[] = [claims.issuer, claims.audience, claims.projectId, claims.ownerId, claims.subject,
      scope.workspaceId, claims.environment, target.deploymentId, target.revision,
      createHash("sha256").update(credential, "ascii").digest("hex"), lookup ? null : input.cursor,
      claims.expiresAt, scope.actorId, websiteSalesFormId, studioEnquiryCrmProject];
    if (lookup) values.push(input.subject.operationId,input.subject.revision,input.subject.payloadHash,input.subject.leadId,
      input.subject.submissionId,input.subject.acceptedAt,input.subject.sourceGrantId);
    else values.push(input.limit);
    const rows = await withPublicSubmissionTransaction(scope, async () => {
      const [stage] = await queryRows<{ ready: boolean }>(`select
        to_regprocedure('public.crm_studio_source_position(text,uuid,text,text,text,text,bigint)') is not null and
        to_regprocedure('public.crm_studio_source_candidates(uuid,uuid,bigint,integer)') is not null and
        to_regprocedure('public.crm_studio_source_owner_test_proof(uuid,uuid,uuid,integer,text,uuid,uuid,timestamp with time zone)') is not null as ready`);
      if (!stage?.ready) throw new Error("STUDIO_SOURCE_STAGE_REQUIRED");
      return queryRows<{sourceGrantId: string;proof?: unknown;scopeValid?: boolean;events?: unknown;hasMore?: boolean;nextCursor?: string|null}>(lookup ? proofSql(studio) : pageSql(studio), values);
    }, { readOnly: true, pool: options.pool });
    if (rows.length !== 1 || !uuid.test(rows[0].sourceGrantId)) denied();
    const row = rows[0], pins = { sourceGrantId: row.sourceGrantId, receiverRevision: target.revision, receiverDeploymentId: target.deploymentId };
    if (lookup) {
      if (!isStudioOwnerTestProof(row.proof, input.subject, Date.now())) denied();
      return Response.json({ proof: row.proof, ...pins }, { headers });
    }
    if (!row.scopeValid || !Array.isArray(row.events) || !row.events.every(accepted) || row.events.length > input.limit ||
      typeof row.hasMore !== "boolean" || (row.events.length ? typeof row.nextCursor !== "string" || !cursorPattern.test(row.nextCursor) : row.nextCursor !== null)) {
      return Response.json({ code: "STUDIO_SOURCE_PAGE_UNCONFIRMED" }, { status: 409, headers });
    }
    return Response.json({ events: row.events, nextCursor: row.nextCursor, hasMore: row.hasMore, ...pins }, { headers });
  } catch (error) {
    const denied = error instanceof CrmMachineAuthError;
    return Response.json({ code: denied ? "STUDIO_SOURCE_DENIED" : "STUDIO_SOURCE_UNAVAILABLE" }, { status: denied ? error.status : 503, headers });
  }
}

/** Called under the original signed Sales command and checked again before commit. */
export async function assertStudioAcceptedTransfer(tx: TenantTransaction, proof: StudioTransferBinding,
  authority: { workloadId: string; sourceGrantId: string }) {
  const fail = (): never => { throw new CrmCommandError("STUDIO_SOURCE_TRANSFER_UNCONFIRMED", "The original Studio transfer is not currently confirmed.", 409); };
  if (!binding(proof) || !uuid.test(authority.workloadId) || !uuid.test(authority.sourceGrantId) ||
    !iso(proof.acceptedAt)) return fail();
  const ready = await tx.queryOne<{ ready: boolean }>(`select to_regprocedure(
    'public.crm_studio_source_transfer_matches(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,timestamp with time zone)') is not null as ready`);
  const deployment = process.env.VERCEL_DEPLOYMENT_ID, revision = process.env.VERCEL_GIT_COMMIT_SHA;
  if (!ready?.ready || !deployment || !/^dpl_[A-Za-z0-9]+$/.test(deployment) || !revision || !/^[a-f0-9]{40}$/.test(revision)) return fail();
  const row = await tx.queryOne<{ matched: boolean; contactId: string|null; dealId: string|null; syntheticTest: boolean }>(`select
    public.crm_studio_source_transfer_matches($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::integer,$7,$8::uuid,$9::uuid,$11,$12,s.mode,$13::timestamptz) as matched,
    s.contact_id as "contactId",s.deal_id as "dealId",s.mode='test' as "syntheticTest"
    from public.form_submissions s where s.workspace_id=$3::uuid and s.project_id=$4::uuid and s.form_id=$10::uuid
      and s.lead_id=$8::uuid and s.id=$9::uuid and s.mode in ('live','test')`,
  [authority.workloadId,authority.sourceGrantId,proof.workspaceId,proof.crmProjectId,proof.operationId,proof.revision,
    proof.payloadHash,proof.leadId,proof.submissionId,websiteSalesFormId,deployment,revision,proof.acceptedAt ?? null]);
  if (!row?.matched || !row.contactId || !uuid.test(row.contactId) || row.dealId !== null && !uuid.test(row.dealId)) return fail();
  return { dealId: row.dealId, contactId: row.contactId, syntheticTest: row.syntheticTest };
}

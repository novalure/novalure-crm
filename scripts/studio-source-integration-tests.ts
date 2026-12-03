import assert from "node:assert/strict";
import { createHmac, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { AppSession } from "../src/lib/auth/session";
import { getRolePermissions } from "../src/lib/auth/permissions";
import { crmPayloadDigest, withCrmRead } from "../src/lib/crm-command";
import { CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT, type CrmMachineAuthOptions } from "../src/lib/crm-machine-auth";
import { closeLocalTestPool } from "../src/lib/db/local-test-transport";
import { loadCrmNotifications, prepareCrmNotificationDigest } from "../src/lib/db/crm-notifications-repository";
import { withPublicSubmissionTransaction, queryRows } from "../src/lib/db/client";
import type { TenantPool } from "../src/lib/db/tenant-client";
import { websiteSalesIrelandContract, type WebsiteSalesIrelandCommand } from "../src/lib/db/website-sales-ireland-repositories";
import { getProductRoleCapabilities } from "../src/lib/product-model";
import { executeStudioEnquiry } from "../src/lib/studio-enquiry";
import { buildStudioEnquirySignature, parseStudioEnquiryRequest, studioEnquiryHash, verifyStudioEnquirySignature,
  studioEnquiryProject, studioEnquiryProductionOrigin, studioEnquiryStudioOrigin, studioEnquiryStudioProject,
  type StudioEnquiryRequest, type StudioEnquirySnapshot } from "../src/lib/studio-enquiry-contract";
import { verifyStudioOwnerTestRequest, type StudioOwnerTestVerification } from "../src/lib/studio-owner-test-proof";
import { readStudioSource, studioSourcePath, type StudioAcceptedSourceTransfer, type StudioOwnerTestSubject,
  type StudioOwnerTestProof } from "../src/lib/studio-source-reader";
import { handleWebsiteSalesMachine, websiteSalesMachineContract, websiteSalesMachinePath,
  websiteSalesMachineDelegationDomain, type WebsiteSalesMachineOptions, type WebsiteSalesMachineRequest } from "../src/lib/website-sales-machine";
import { startStudioSourceProfileFixture } from "./lib/studio-source-profile-fixture";

type Fixture = Awaited<ReturnType<typeof startStudioSourceProfileFixture>>;
type SourceGrant = Awaited<ReturnType<Fixture["registerSource"]>>;
type Workflow = { id: string; version: number; status: string; evidenceDigest: string; qualificationStatus: string;
  leadId: string | null; dealId: string | null; nextTaskId: string | null; canContact: false };
type MachineReply = { code?: string; status?: string; persisted?: boolean; replayed?: boolean; commandId?: string;
  auditReference?: string; data?: { workflow: Workflow }; currentData?: { workflow: Workflow } };
type SourceReply = { code?: string; events?: StudioAcceptedSourceTransfer[]; proof?: StudioOwnerTestProof;
  sourceGrantId?: string; receiverRevision?: string; receiverDeploymentId?: string; nextCursor?: string | null };
type Case = { original: StudioEnquiryRequest; companyId: string; locationId: string; contactId: string;
  leadId: string; submissionId: string; acceptedAt: string; source: SourceGrant; salesGrantId: string;
  qualifier: WebsiteSalesMachineRequest; verification: StudioOwnerTestVerification | null };

// Request/Response transport and OIDC signatures are synthetic. Database logins,
// authentication functions, registrations, locks, RLS and command writes are real
// in the existing disposable loopback fixture. Nothing contacts a provider.
const bearer = `eyJ${"a".repeat(20)}.${"b".repeat(24)}.${"c".repeat(24)}`;
const secret = "SYNTHETIC-studio-source-integration-signing-secret";
const future = () => new Date(Date.now() + 900_000).toISOString();
const auth = (): CrmMachineAuthOptions => {
  const seconds = Math.floor(Date.now() / 1000);
  return { env: { CRM_MACHINE_AUTH_ENABLED: "1", VERCEL_ENV: "production", NODE_ENV: "production" }, verifier: async () => ({
    payload: { aud: CRM_MACHINE_AUDIENCE, iss: CRM_MACHINE_ISSUER, sub: CRM_MACHINE_SUBJECT,
      project_id: CRM_MACHINE_PROJECT_ID, owner_id: CRM_MACHINE_OWNER_ID, environment: CRM_MACHINE_ENVIRONMENT,
      iat: seconds - 5, nbf: seconds - 5, exp: seconds + 3600, jti: randomUUID() },
    protectedHeader: { alg: "RS256", typ: "JWT", kid: "SYNTHETIC-loopback-verifier" },
  }) } as CrmMachineAuthOptions;
};
function workflow(reply: { status: number; body: MachineReply }) {
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const value = reply.body.data?.workflow;
  assert.ok(value, "The actual machine receipt must contain its canonical workflow");
  return value;
}
function ids(value: Workflow) { return { leadId: value.leadId, dealId: value.dealId, nextTaskId: value.nextTaskId }; }
function reference(c: Case, source = c.source) {
  return { sourceGrantId: source.sourceGrantId, operationId: c.original.operationId, revision: c.original.revision,
    payloadHash: c.original.payloadHash, leadId: c.leadId, submissionId: c.submissionId, acceptedAt: c.acceptedAt };
}
function subject(f: Fixture, c: Case, source = c.source): StudioOwnerTestSubject {
  return { ...reference(c, source), workspaceId: f.studio.workspaceId, crmProjectId: f.studio.projectId, formId: f.studio.formId };
}
function envelope(request: WebsiteSalesIrelandCommand, operation: "execute" | "reconcile" = "execute"): WebsiteSalesMachineRequest {
  return { contractVersion: websiteSalesMachineContract, target: "workflow", operation, request };
}
function command(f: Fixture, companyId: string, locationId: string, operation: WebsiteSalesIrelandCommand["operation"],
  payload: Record<string, unknown>, fields: Partial<WebsiteSalesIrelandCommand> = {}): WebsiteSalesIrelandCommand {
  return { contractVersion: websiteSalesIrelandContract, operation, projectId: f.studio.projectId, companyId, locationId,
    idempotencyKey: randomUUID(), correlationId: randomUUID(), payload, ...fields };
}
function signed(f: Fixture, body: WebsiteSalesMachineRequest, grantId: string) {
  const issuedAt = Math.floor(Date.now() / 1000), payload = Buffer.from(JSON.stringify({ issuedAt, expiresAt: issuedAt + 60,
    nonce: randomUUID(), requestHash: crmPayloadDigest(body) })).toString("base64url");
  return `v1.${grantId}.${payload}.${sign(null, Buffer.from(`${websiteSalesMachineDelegationDomain}.${grantId}.${payload}`), f.pair.privateKey).toString("base64url")}`;
}
async function call(f: Fixture, body: WebsiteSalesMachineRequest, grantId: string,
  options: WebsiteSalesMachineOptions = {}, delegation = signed(f, body, grantId)) {
  const response = await handleWebsiteSalesMachine(new Request(`${f.receiver.origin}${websiteSalesMachinePath}`, { method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-delegation": delegation,
      "idempotency-key": "idempotencyKey" in body.request ? body.request.idempotencyKey : "",
      "x-correlation-id": body.request.correlationId }, body: JSON.stringify(body) }),
  { pool: f.runtimePool as unknown as TenantPool, machineAuth: auth(), ...options });
  return { status: response.status, body: await response.json() as MachineReply };
}
function productionEnv(f: Fixture, email: string): NodeJS.ProcessEnv {
  return { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: studioEnquiryProject,
    VERCEL_URL: new URL(f.receiver.origin).hostname, VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
    VERCEL_GIT_COMMIT_SHA: f.receiver.revision, STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA: f.receiver.revision,
    STUDIO_PUBLIC_ENQUIRY_ENABLED: "1", STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID: "SYNTHETIC-isolated-integration-only",
    STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID: studioEnquiryProject, STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN: studioEnquiryProductionOrigin,
    STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID: studioEnquiryStudioProject, STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN: studioEnquiryStudioOrigin,
    STUDIO_ENQUIRY_SIGNING_SECRET: secret, NOVALURE_STUDIO_SYNTHETIC_TEST_EMAIL: email,
    CRM_STUDIO_SOURCE_ENABLED: "1", CRM_MACHINE_AUTH_ENABLED: "1", NODE_ENV: "production" };
}
async function sourceCall(f: Fixture, source: SourceGrant, body: unknown) {
  const response = await readStudioSource(new Request(`${f.receiver.origin}${studioSourcePath}`, { method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-studio-source": source.sourceCredential },
    body: JSON.stringify(body) }), { ...auth(), env: productionEnv(f, "unused@example.invalid"), pool: f.runtimePool as unknown as TenantPool });
  return { status: response.status, body: await response.json() as SourceReply };
}
async function totals(f: Fixture, c: Case) {
  return (await f.db.admin.query(`select
    (select count(*)::int from leads where workspace_id=$1 and contact_id=$2) as leads,
    (select count(*)::int from deals where workspace_id=$1 and lead_id=$3) as deals,
    (select count(*)::int from tasks where workspace_id=$1 and lead_id=$3) as tasks,
    (select count(*)::int from crm_command_receipts where workspace_id=$1 and idempotency_key=$4) as receipts,
    (select count(*)::int from crm_domain_events where workspace_id=$1 and correlation_id=$5) as events`,
  [f.studio.workspaceId, c.contactId, c.leadId, "idempotencyKey" in c.qualifier.request ? c.qualifier.request.idempotencyKey : "",
    c.qualifier.request.correlationId])).rows[0];
}
async function businessSnapshot(f: Fixture, c: Case) {
  return (await f.db.admin.query(`select jsonb_build_object(
    'lead',(select to_jsonb(l) from leads l where id=$1),
    'deals',(select jsonb_agg(to_jsonb(d) order by d.id) from deals d where lead_id=$1),
    'tasks',(select jsonb_agg(to_jsonb(t) order by t.id) from tasks t where lead_id=$1),
    'workflow',(select to_jsonb(w) from crm_website_sales_workflows w where company_id=$2 and location_id=$3),
    'receipt',(select to_jsonb(r) from crm_command_receipts r where idempotency_key=$4),
    'events',(select jsonb_agg(to_jsonb(e) order by e.nonce) from crm_website_sales_machine_events e where grant_id=$5)
    ) as snapshot`, [c.leadId, c.companyId, c.locationId,
    "idempotencyKey" in c.qualifier.request ? c.qualifier.request.idempotencyKey : "", c.salesGrantId])).rows[0].snapshot;
}
async function actualLeadSlaSelect(file: string, functionName: string) {
  const source = await readFile(file, "utf8"), signature = `export async function ${functionName}(`, start = source.indexOf(signature);
  assert.notEqual(start, -1, `Missing production selector ${functionName}`);
  const end = source.indexOf("\nexport ", start + signature.length), body = source.slice(start, end === -1 ? undefined : end);
  const selected = body.match(/const rows = await queryRows<LeadAlertRow>\(\s*`([^`]+)`\s*,\s*\[input\.session\.workspaceId,\s*input\.limit \?\? 25\]/);
  assert.ok(selected, `Production selector ${functionName} changed; never substitute a mirrored query`);
  assert.match(selected[1], /^\s*select\b/i); assert.doesNotMatch(selected[1], /\$\{/);
  return selected[1];
}

test("Studio SOURCE and Sales qualification preserve original intake and expose fresh-contact scope limits under isolated RLS", { timeout: 240_000 }, async t => {
  const originalEnv = { ...process.env }, f = await startStudioSourceProfileFixture();
  try {
    // Keep the existing local transport guard intact. Production receiver flags
    // are injected solely into request verifiers; only these two exact matcher
    // pins are process-local, and are restored in finally.
    for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) assert.equal(process.env[key], undefined);
    Object.assign(process.env, { NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", DATABASE_URL: f.runtimeDatabaseUrl,
      NOVALURE_ABUSE_SECRET: "SYNTHETIC-isolated-studio-abuse-secret", VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision });
    const runtime = await f.runtimePool.connect();
    try {
      const observed = (await runtime.query("select current_user,session_user,rolsuper,rolbypassrls from pg_roles where rolname=current_user")).rows[0];
      assert.deepEqual(observed, { current_user: "novalure_app", session_user: "novalure_app", rolsuper: false, rolbypassrls: false });
      await assert.rejects(runtime.query("select * from public.crm_studio_source_grants"), /permission denied/);
      await assert.rejects(runtime.query("select * from public.crm_autonomous_workloads"), /permission denied/);
    } finally { runtime.release(); }
    const pipeline = randomUUID();
    // Explicit, wholly SYNTHETIC business setup, not an operator/runtime grant.
    await f.db.admin.query("insert into crm_pipelines(id,workspace_id,project_id,key,name,purpose,is_default) values($1,$2,$3,'studio-source-integration','SYNTHETIC Studio review','novalure_internal',true)", [pipeline, f.studio.workspaceId, f.studio.projectId]);
    await f.db.admin.query("insert into crm_pipeline_stages(pipeline_id,workspace_id,project_id,key,name,position,category) values($1,$2,$3,'qualify','Qualifizieren',0,'work')", [pipeline, f.studio.workspaceId, f.studio.projectId]);
    await f.db.admin.query("update projects set default_pipeline_id=$2 where id=$1", [f.studio.projectId, pipeline]);

    // A preassigned contact is an explicit positive control, not a fully new
    // Studio acquisition. The separate fresh-contact case does not seed one.
    const prepare = async (label: string, options: { proof?: boolean; synthetic?: boolean; preassignedContact?: boolean } = {}): Promise<Case> => {
      const companyId = randomUUID(), locationId = randomUUID(), email = `studio-${randomUUID()}@example.invalid`;
      const preassignedContact = options.preassignedContact !== false;
      let contactId: string = randomUUID();
      await f.db.admin.query("insert into organizations(id,workspace_id,project_id,name,type,division) values($1,$2,$3,$4,'Unternehmen','WEB_DESIGN')", [companyId, f.studio.workspaceId, f.studio.projectId, `SYNTHETIC ${label}`]);
      if (preassignedContact) await f.db.admin.query("insert into contacts(id,workspace_id,project_id,organization_id,name,role,email,consent_label) values($1,$2,$3,$4,'SYNTHETIC Studio contact','Ansprechpartner',$5,'Nur CRM')", [contactId, f.studio.workspaceId, f.studio.projectId, companyId, email]);
      else {
        const existing = (await f.db.admin.query("select count(*)::int as n from contacts where workspace_id=$1 and project_id=$2 and lower(email)=lower($3)", [f.studio.workspaceId, f.studio.projectId, email])).rows[0];
        assert.equal(existing.n, 0, "A fully new Studio contact has no fixture contact or prior canonical match");
      }
      await f.db.admin.query(`insert into crm_company_locations(id,workspace_id,project_id,company_id,location_key,country_code,address,source_url,source_reference,registered_by)
        values($1,$2,$3,$4,$5,'IE','1 SYNTHETIC Street, Dublin','https://example.invalid/studio','SYNTHETIC no research',$6)`,
      [locationId, f.studio.workspaceId, f.studio.projectId, companyId, crmPayloadDigest({ locationId }), f.operator.userId]);
      const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(), confirmedAt: new Date().toISOString(),
        consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" }, files: [], websites: [], syntheticTest: options.synthetic !== false,
        brief: { values: { goals: "SYNTHETIC text-only website request", name: "SYNTHETIC Studio contact", company: `SYNTHETIC ${label}`,
          email, contactMethod: "email" }, summary: "SYNTHETIC internal website review; no external action", openQuestions: [] } };
      const original = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "reserve", operationId: randomUUID(),
        revision: 1, payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
      const source = snapshot.syntheticTest ? await f.admitOwnerTest({ operationId: original.operationId, revision: original.revision,
        payloadHash: original.payloadHash, expiresAt: future() }) : await f.registerSource({ expiresAt: future() });
      assert.equal((await executeStudioEnquiry(original)).status, "reserved");
      const final = { ...original, action: "finalize" as const }, rawBody = JSON.stringify(final), timestamp = String(Math.floor(Date.now() / 1000));
      const ownerProof = timestamp + "." + createHmac("sha256", secret)
        .update(`novalure-studio-synthetic-test-v1.${timestamp}.${original.operationId}.${email}`).digest("base64url");
      const headers = { "content-type": "application/json", "idempotency-key": original.operationId, "x-novalure-timestamp": timestamp,
        "x-novalure-signature": buildStudioEnquirySignature(rawBody, timestamp, secret), "x-studio-origin": studioEnquiryStudioOrigin,
        "x-studio-project-id": studioEnquiryStudioProject, "x-studio-synthetic-test-proof": ownerProof };
      assert.equal(verifyStudioEnquirySignature(rawBody, timestamp, headers["x-novalure-signature"], secret), true);
      const context = verifyStudioOwnerTestRequest({ request: new Request(`${studioEnquiryProductionOrigin}/api/public/website-sales/enquiry`,
        { method: "POST", headers, body: rawBody }), rawBody, payload: final, env: productionEnv(f, email) });
      if (snapshot.syntheticTest) assert.ok(context);
      const result = await executeStudioEnquiry(final, { ownerTestContext: options.proof === false ? null : context });
      assert.equal(result.status, "transmitted");
      if (result.status !== "transmitted") throw new Error("Original accepted receipt missing");
      const row = (await f.db.admin.query(`select t.lead_id,t.submission_id,t.owner_test_verification,
        to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as accepted_at,
        t.snapshot_text,t.payload_hash,s.contact_id,s.deal_id,r.owner_test_verification as source_verification,
        (select c.organization_id from contacts c where c.id=s.contact_id and c.workspace_id=t.workspace_id) as contact_organization_id
        from studio_enquiry_transfers t join form_submissions s on s.id=t.submission_id
        join crm_studio_source_receipts r on r.workspace_id=t.workspace_id and r.operation_id=t.operation_id
        where t.workspace_id=$1 and t.operation_id=$2`, [f.studio.workspaceId, original.operationId])).rows[0];
      assert.ok(row); assert.equal(row.lead_id, result.receipt.crmLeadId); assert.equal(row.submission_id, result.receipt.formSubmissionId);
      if (preassignedContact) assert.equal(row.contact_id, contactId);
      else {
        assert.equal(typeof row.contact_id, "string");
        contactId = String(row.contact_id); // Actual server-persisted contact, not a fixture ID.
        assert.equal(row.contact_organization_id, null, "Fresh Studio intake does not invent a Company association");
      }
      assert.equal(row.deal_id, null, "Lead-only intake creates no Deal");
      assert.equal(row.snapshot_text, JSON.stringify(snapshot)); assert.equal(row.payload_hash, original.payloadHash);
      assert.deepEqual(row.source_verification, row.owner_test_verification);
      if (snapshot.syntheticTest && options.proof !== false) {
        assert.deepEqual(Object.keys(row.owner_test_verification).sort(), ["authorityReference", "checkedAtMs", "ingressExpiresAtMs", "proofId", "verifiedAtMs"]);
        assert.ok(row.owner_test_verification.verifiedAtMs >= Date.parse(row.accepted_at));
      } else assert.equal(row.owner_test_verification, null);
      const salesGrantId = randomUUID();
      await f.register({ ...f.legacy, grantId: salesGrantId, projectId: f.studio.projectId, companyId, locationId,
        scopes: ["crm.website-sales.read", "crm.website-sales.observe", "crm.website-sales.qualify", "crm.website-sales.reconcile"], expiresAt: future() });
      const identity = { workspaceId: f.studio.workspaceId, projectId: f.studio.projectId, companyId, locationId };
      const prospect = { identity, country: "IRELAND", identityStatus: "VERIFIED", domain: null, path: "NO_WEBSITE", ownWebsiteSearch: "NONE_FOUND",
        obstacle: null, platformUrl: null, bookingRoute: "UNKNOWN", need: "EVIDENCED", evidence: ["IDENTITY", "OWN_WEBSITE_SEARCH", "BUSINESS_NEED"].map(kind => ({
          evidenceId: kind.toLowerCase(), identity, kind, sourceUrl: `https://example.invalid/${kind}`, observedAt: new Date(Date.now() - 60_000).toISOString(),
          validUntil: new Date(Date.now() + 86_400_000).toISOString(), validityCondition: "SYNTHETIC isolated evidence remains current",
          finding: "SYNTHETIC scoped source fact", confidence: 0.9 })) };
      const observed = workflow(await call(f, envelope(command(f, companyId, locationId, "observe", { prospect }, { locationVersion: 1 })), salesGrantId));
      assert.equal(observed.qualificationStatus, "READY");
      const c = { original, companyId, locationId, contactId, source, salesGrantId, leadId: String(row.lead_id), submissionId: String(row.submission_id),
        acceptedAt: String(row.accepted_at), verification: row.owner_test_verification as StudioOwnerTestVerification | null };
      return { ...c, qualifier: envelope(command(f, companyId, locationId, "qualify", { contactId, opportunitySummary: "SYNTHETIC original Studio enquiry",
        nextAction: "SYNTHETIC internal review only", expectedEvidenceDigest: observed.evidenceDigest, studioTransfer: {
          sourceGrantId: source.sourceGrantId, operationId: original.operationId, revision: original.revision, payloadHash: original.payloadHash,
          leadId: c.leadId, submissionId: c.submissionId, acceptedAt: c.acceptedAt } }, { expectedVersion: observed.version })) };
    };
    let positive!: Case;
    let containment!: Case;

    await t.test("preassigned canonical contact is a positive control for distinct SOURCE and Sales principals", async () => {
      positive = await prepare("positive");
      assert.notEqual(f.sourceWorkloadId, f.legacy.workloadId);
      const principals = (await f.db.admin.query(`select id,identity_id from crm_autonomous_workloads where id=$1
        union all select id,identity_id from crm_website_sales_machine_workloads where id=$2`, [f.sourceWorkloadId, f.legacy.workloadId])).rows;
      assert.deepEqual(new Set(principals.map(row => row.identity_id)), new Set(["EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY", "EVELYN_WEBSITE_SALES_INTERNAL_IDENTITY"]));
      const page = await sourceCall(f, positive.source, { cursor: null, limit: 25 });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      const event = page.body.events?.find(value => value.operationId === positive.original.operationId);
      assert.ok(event); assert.deepEqual(event, { state: "accepted", operationId: positive.original.operationId,
        revision: positive.original.revision, payloadHash: positive.original.payloadHash, leadId: positive.leadId,
        submissionId: positive.submissionId, acceptedAt: positive.acceptedAt, workspaceId: f.studio.workspaceId,
        crmProjectId: f.studio.projectId, syntheticTest: true });
    });

    await t.test("preassigned-contact positive control keeps one Lead, one normal Deal and one Task on original replay", async () => {
      const proof = await sourceCall(f, positive.source, { operation: "owner_test_proof", subject: subject(f, positive) });
      assert.equal(proof.status, 200, JSON.stringify(proof.body)); assert.equal(proof.body.proof?.proofId, positive.verification?.proofId);
      assert.equal(proof.body.proof?.authorityReference, positive.verification?.authorityReference);
      assert.deepEqual(await totals(f, positive), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      const delegation = signed(f, positive.qualifier, positive.salesGrantId), first = await call(f, positive.qualifier, positive.salesGrantId, {}, delegation);
      const saved = workflow(first); assert.equal(saved.status, "QUALIFIED"); assert.equal(saved.leadId, positive.leadId); assert.ok(saved.dealId); assert.ok(saved.nextTaskId);
      assert.equal(saved.canContact, false);
      assert.deepEqual(await totals(f, positive), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
      const duplicateNonce = await call(f, positive.qualifier, positive.salesGrantId, {}, delegation);
      assert.equal(duplicateNonce.status, 409); assert.equal(duplicateNonce.body.code, "NONCE_REPLAY");
      const replay = await call(f, positive.qualifier, positive.salesGrantId); assert.equal(replay.body.replayed, true); assert.deepEqual(ids(workflow(replay)), ids(saved));
      if (positive.qualifier.operation === "read") throw new Error("Expected original command");
      const reconciled = await call(f, { ...positive.qualifier, operation: "reconcile" }, positive.salesGrantId);
      assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body)); assert.equal(reconciled.body.status, "COMMITTED");
      assert.deepEqual(ids(reconciled.body.data!.workflow), ids(saved)); assert.equal(reconciled.body.commandId, first.body.commandId);
      assert.deepEqual(await totals(f, positive), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
      const persisted = (await f.db.admin.query("select response from crm_command_receipts where id=$1", [first.body.commandId])).rows[0].response;
      assert.deepEqual(ids(persisted.workflow), ids(saved));
      for (const table of ["leads", "deals", "tasks"]) {
        const row: { marker: string | null } = (await f.db.admin.query(`select metadata #>> '{websiteSales,syntheticTest}' as marker from ${table} where id=$1`,
          [table === "leads" ? saved.leadId : table === "deals" ? saved.dealId : saved.nextTaskId])).rows[0];
        assert.equal(row.marker, "true", `${table} inherits the trusted permanent marker`);
      }
      const changed = structuredClone(positive.qualifier);
      changed.request.payload.nextAction = "Changed request is not an original replay";
      assert.equal((await call(f, changed, positive.salesGrantId)).status, 409);
    });

    await t.test("a genuinely lost COMMIT response is UNKNOWN to transport and is resolved only by the original command", async () => {
      const c = await prepare("lost-commit"); let lost = false;
      const interrupted: TenantPool = { connect: async () => {
        const connection = await f.runtimePool.connect(); let business = false;
        return { release: connection.release.bind(connection), query: async (...args: unknown[]) => {
          const sql = String(args[0]);
          if (/insert into crm_website_sales_machine_events/i.test(sql)) business = true;
          const result = await Reflect.apply(connection.query, connection, args);
          if (/^commit$/i.test(sql) && business && !lost) { lost = true; throw new Error("SYNTHETIC response lost after actual COMMIT"); }
          return result;
        } };
      } } as unknown as TenantPool;
      const unknown = await call(f, c.qualifier, c.salesGrantId, { pool: interrupted });
      assert.equal(lost, true); assert.equal(unknown.status, 503);
      assert.deepEqual(await totals(f, c), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
      if (c.qualifier.operation === "read") throw new Error("Expected original command");
      const original = await call(f, { ...c.qualifier, operation: "reconcile" }, c.salesGrantId);
      assert.equal(original.status, 200); assert.equal(original.body.status, "COMMITTED");
      const replay = await call(f, c.qualifier, c.salesGrantId); assert.equal(replay.body.replayed, true);
      assert.deepEqual(ids(workflow(replay)), ids(original.body.data!.workflow));
      assert.deepEqual(await totals(f, c), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
    });

    await t.test("every original tuple field and foreign tenant stay bound before any business write", async () => {
      const c = await prepare("tuple-negatives"), before = await businessSnapshot(f, c);
      const variants = [{ operationId: randomUUID() }, { revision: 2 }, { payloadHash: "b".repeat(64) }, { leadId: randomUUID() },
        { submissionId: randomUUID() }, { acceptedAt: new Date(Date.parse(c.acceptedAt) + 1).toISOString() }, { sourceGrantId: randomUUID() }];
      for (const delta of variants) {
        const bad = structuredClone(c.qualifier);
        if (bad.operation === "read") throw new Error("Expected command");
        bad.request.payload.studioTransfer = { ...reference(c), ...delta };
        const result = await call(f, bad, c.salesGrantId);
        assert.equal(result.status, 409, JSON.stringify(result.body)); assert.equal(result.body.code, "STUDIO_SOURCE_TRANSFER_UNCONFIRMED");
        assert.deepEqual(await businessSnapshot(f, c), before);
      }
      const foreign = structuredClone(c.qualifier); foreign.request.projectId = f.foreignProjectId;
      assert.equal((await call(f, foreign, c.salesGrantId)).status, 403);
      assert.equal((await sourceCall(f, c.source, { operation: "owner_test_proof", subject: { ...subject(f, c), workspaceId: f.foreignWorkspaceId } })).status, 400);
      const foreignRows = await withPublicSubmissionTransaction({ workspaceId: f.foreignWorkspaceId, actorId: f.operator.userId },
        () => queryRows("select operation_id from studio_enquiry_transfers where operation_id=$1", [c.original.operationId]),
        { readOnly: true, pool: f.runtimePool as unknown as TenantPool });
      assert.deepEqual(foreignRows, []); assert.deepEqual(await businessSnapshot(f, c), before);
    });

    await t.test("missing durable HMAC proof, another synthetic operation, current revoke and expiry never expose or qualify a test", async () => {
      const missing = await prepare("missing-proof", { proof: false }), other = await prepare("other-synthetic");
      for (const c of [missing, other]) {
        const source = c === missing ? c.source : missing.source;
        const before = await businessSnapshot(f, c), bad = structuredClone(c.qualifier);
        if (bad.operation === "read") throw new Error("Expected command");
        bad.request.payload.studioTransfer = reference(c, source);
        assert.equal((await sourceCall(f, source, { operation: "owner_test_proof", subject: subject(f, c, source) })).status, 403);
        assert.equal((await call(f, bad, c.salesGrantId)).status, 409);
        const page = await sourceCall(f, source, { cursor: null, limit: 25 }); assert.equal(page.status, 200);
        assert.equal(page.body.events?.some(event => event.operationId === c.original.operationId), false);
        assert.deepEqual(await businessSnapshot(f, c), before);
      }
      const revoked = await prepare("revoked-source"), before = await businessSnapshot(f, revoked);
      await f.revokeSource(revoked.source.sourceGrantId);
      assert.equal((await sourceCall(f, revoked.source, { cursor: null, limit: 25 })).status, 403);
      assert.equal((await call(f, revoked.qualifier, revoked.salesGrantId)).status, 409);
      assert.deepEqual(await businessSnapshot(f, revoked), before);
      const expired = await f.admitOwnerTest({ operationId: other.original.operationId, revision: other.original.revision,
        payloadHash: other.original.payloadHash, expiresAt: new Date(Date.now() - 1000).toISOString() });
      const expiredRequest = structuredClone(other.qualifier);
      if (expiredRequest.operation === "read") throw new Error("Expected command");
      expiredRequest.request.payload.studioTransfer = reference(other, expired);
      const old = await businessSnapshot(f, other);
      const admissionPage = await sourceCall(f, expired, { cursor: null, limit: 25 });
      assert.equal(admissionPage.status, 200);
      assert.equal(admissionPage.body.events?.some(event => event.operationId === other.original.operationId), false);
      assert.equal((await sourceCall(f, expired, { operation: "owner_test_proof", subject: subject(f, other, expired) })).status, 403);
      assert.equal((await call(f, expiredRequest, other.salesGrantId)).status, 409);
      assert.deepEqual(await businessSnapshot(f, other), old);
      const grantExpiry = new Date(Date.now() - 1000).toISOString();
      const expiredGrant = await f.registerSource({ expiresAt: grantExpiry, ownerTest: { operationId: other.original.operationId,
        revision: other.original.revision, payloadHash: other.original.payloadHash, expiresAt: grantExpiry } });
      expiredRequest.request.payload.studioTransfer = reference(other, expiredGrant);
      assert.equal((await sourceCall(f, expiredGrant, { cursor: null, limit: 25 })).status, 403);
      assert.equal((await call(f, expiredRequest, other.salesGrantId)).status, 409);
      assert.deepEqual(await businessSnapshot(f, other), old);
    });

    await t.test("a genuinely new Studio contact passes SOURCE proof but cannot qualify without canonical Company association", async () => {
      const c = await prepare("fresh-unassigned-contact", { preassignedContact: false });
      const page = await sourceCall(f, c.source, { cursor: null, limit: 25 });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      const originalEvent = page.body.events?.find(event => event.operationId === c.original.operationId);
      assert.ok(originalEvent); assert.equal(originalEvent.leadId, c.leadId);
      assert.equal(originalEvent.submissionId, c.submissionId); assert.equal(originalEvent.acceptedAt, c.acceptedAt);
      const proof = await sourceCall(f, c.source, { operation: "owner_test_proof", subject: subject(f, c) });
      assert.equal(proof.status, 200, JSON.stringify(proof.body));
      assert.equal(proof.body.proof?.proofId, c.verification?.proofId);
      const before = await businessSnapshot(f, c);
      assert.deepEqual(await totals(f, c), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      const denied = await call(f, c.qualifier, c.salesGrantId);
      assert.equal(denied.status, 403, JSON.stringify(denied.body));
      assert.equal(denied.body.code, "CONTACT_SCOPE_DENIED");
      assert.deepEqual(await businessSnapshot(f, c), before, "A verified SOURCE tuple does not supply a missing Company association");
      if (c.qualifier.operation === "read") throw new Error("Expected original command");
      const reconcile = { ...c.qualifier, operation: "reconcile" as const };
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await call(f, reconcile, c.salesGrantId);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.status, "NOT_FOUND");
        assert.deepEqual(await totals(f, c), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      }
      // Reconciliation has its normal read-audit events, never business effects.
      const after = await businessSnapshot(f, c);
      for (const key of ["lead", "deals", "tasks", "workflow", "receipt"]) assert.deepEqual(after[key], before[key]);
      assert.equal((await f.db.admin.query("select organization_id from contacts where id=$1 and workspace_id=$2", [c.contactId, f.studio.workspaceId])).rows[0].organization_id, null);
    });

    await t.test("ordinary Studio intake with a preassigned contact keeps the existing Sales qualification behavior", async () => {
      const c = await prepare("ordinary", { synthetic: false }); assert.equal(c.verification, null);
      const page = await sourceCall(f, c.source, { cursor: null, limit: 25 }); assert.equal(page.status, 200);
      assert.equal(page.body.events?.find(event => event.operationId === c.original.operationId)?.syntheticTest, false);
      const value = workflow(await call(f, c.qualifier, c.salesGrantId)); assert.equal(value.leadId, c.leadId);
      assert.deepEqual(await totals(f, c), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
      assert.equal((await f.db.admin.query("select metadata #>> '{websiteSales,syntheticTest}' as marker from tasks where id=$1", [value.nextTaskId])).rows[0].marker, "false");
    });

    await t.test("current admission expires after a successful qualification without erasing its permanent test lineage", async () => {
      const c = await prepare("real-admission-expiry"), expiresAt = new Date(Date.now() + 5000).toISOString();
      const source = await f.admitOwnerTest({ operationId: c.original.operationId, revision: c.original.revision,
        payloadHash: c.original.payloadHash, expiresAt });
      const qualifier = structuredClone(c.qualifier);
      if (qualifier.operation === "read") throw new Error("Expected command");
      qualifier.request.payload.studioTransfer = reference(c, source);
      containment = { ...c, source, qualifier };
      const committed = workflow(await call(f, qualifier, c.salesGrantId));
      assert.equal(committed.leadId, c.leadId); assert.ok(committed.nextTaskId);
      assert.deepEqual(await totals(f, containment), { leads: 1, deals: 1, tasks: 1, receipts: 1, events: 1 });
      // Actual database time crosses this one finite admission; no clock override,
      // expiry UPDATE, trigger change or new authority is used.
      await f.db.admin.query("select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)", [expiresAt]);
      const page = await sourceCall(f, source, { cursor: null, limit: 25 });
      assert.equal(page.status, 200);
      assert.equal(page.body.events?.some(event => event.operationId === c.original.operationId), false);
      assert.equal((await sourceCall(f, source, { operation: "owner_test_proof", subject: subject(f, containment) })).status, 403);
      const before = await businessSnapshot(f, containment);
      assert.equal((await call(f, qualifier, c.salesGrantId)).status, 409);
      assert.deepEqual(await businessSnapshot(f, containment), before);
      const durable = (await f.db.admin.query("select owner_test_verification from studio_enquiry_transfers where operation_id=$1", [c.original.operationId])).rows[0];
      assert.deepEqual(durable.owner_test_verification, c.verification, "Expiry never re-mints or erases the original ingress attestation");
    });

    await t.test("a late SOURCE workload revocation after effects and during actual audit-lock wait rolls everything back", async () => {
      const c = await prepare("late-revoke"), before = await businessSnapshot(f, c);
      let entering!: () => void;
      const reached = new Promise<void>(resolve => { entering = resolve; });
      const observed: TenantPool = { connect: async () => {
        const connection = await f.runtimePool.connect();
        return { release: connection.release.bind(connection), query: async (...args: unknown[]) => {
          if (typeof args[0] === "string" && /insert into crm_website_sales_machine_events/i.test(args[0])) entering();
          return Reflect.apply(connection.query, connection, args);
        } };
      } } as unknown as TenantPool;
      const blocker = await f.db.admin.connect();
      try {
        await blocker.query("begin"); await blocker.query("lock table crm_website_sales_machine_events in share mode");
        const pending = call(f, c.qualifier, c.salesGrantId, { pool: observed });
        await Promise.race([reached, pending.then(result => { throw new Error(`Expected actual audit wait, received ${result.status}: ${JSON.stringify(result.body)}`); })]);
        await f.asAutonomousOwner(client => client.query("update crm_autonomous_workloads set revoked_at=clock_timestamp() where id=$1", [f.sourceWorkloadId]));
        await blocker.query("commit");
        const result = await pending; assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.equal(result.body.code, "STUDIO_SOURCE_WORKLOAD_REQUIRED");
        assert.deepEqual(await businessSnapshot(f, c), before, "Business rows, receipt and audit nonce all roll back together");
      } finally { await blocker.query("rollback"); blocker.release(); }
      // The revoked source stays revoked until the disposable fixture is stopped.
    });

    await t.test("permanent Studio markers suppress actual notification selectors and digests without provider jobs", async () => {
      const saved = (await f.db.admin.query("select next_task_id from crm_website_sales_workflows where company_id=$1 and location_id=$2", [containment.companyId, containment.locationId])).rows[0];
      assert.ok(saved.next_task_id);
      // Explicit QA scheduling setup only: the production Qualify writer leaves
      // due_at empty. The preceding case proved actual admission expiry; its
      // permanent marker must still suppress notifications afterwards.
      const expired = { expiresAt: "2000-01-01T00:00:00.000Z", verifiedAt: "1999-12-31T23:59:00.000Z" };
      await f.db.admin.query("update tasks set due_at=now()-interval '1 hour' where id=$1", [saved.next_task_id]);
      await f.db.admin.query("update leads set sla_due_at=now()-interval '1 hour' where id=$1", [containment.leadId]);
      const overdue = randomUUID(), soon = randomUUID(), ordinaryTask = randomUUID(), markedSoon = randomUUID();
      await f.db.admin.query(`insert into leads(id,workspace_id,project_id,contact_id,assigned_to_user_id,source,type,status,received_at,sla_due_at,metadata)
        values($1,$2,$3,$4,$5,'SYNTHETIC ordinary','Website','Neu',now()-interval '9 days',now()-interval '1 hour','{}'),
          ($6,$2,$3,$4,$5,'SYNTHETIC ordinary','Website','Neu',now()-interval '9 days',now()+interval '1 hour','{}'),
          ($7,$2,$3,$4,$5,'Novalure Studio Form','Website','Neu',now()-interval '9 days',now()+interval '1 hour',$8::jsonb)`,
      [overdue, f.studio.workspaceId, f.studio.projectId, containment.contactId, f.operator.userId, soon, markedSoon,
        JSON.stringify({ websiteSales: { syntheticTest: true, acceptance: expired } })]);
      await f.db.admin.query("insert into tasks(id,workspace_id,project_id,owner_user_id,title,due_at,status,metadata) values($1,$2,$3,$4,'SYNTHETIC ordinary due task',now()-interval '1 hour','open','{}')", [ordinaryTask, f.studio.workspaceId, f.studio.projectId, f.operator.userId]);
      const queues = async () => (await f.db.admin.query("select (select count(*)::int from teams_notification_jobs) as teams,(select count(*)::int from google_notification_jobs) as google")).rows[0];
      const before = await queues();
      for (const [file, name, expected, excluded] of [
        ["src/lib/db/teams-notification-repositories.ts", "queueLeadSlaOverdueAlerts", overdue, containment.leadId],
        ["src/lib/db/teams-notification-repositories.ts", "queueLeadSlaDueSoonAlerts", soon, markedSoon],
        ["src/lib/db/google-notification-repositories.ts", "queueGoogleLeadSlaOverdueAlerts", overdue, containment.leadId],
      ]) {
        const rows = await f.db.admin.query<{ id: string }>(await actualLeadSlaSelect(file, name), [f.studio.workspaceId, 25]);
        assert.ok(rows.rows.some(row => row.id === expected), name); assert.equal(rows.rows.some(row => row.id === excluded), false, name);
      }
      const session = { authenticated: true, source: "database", userId: f.operator.userId, workspaceId: f.studio.workspaceId,
        workspaceName: "SYNTHETIC Studio notification context", name: "SYNTHETIC owner", email: f.operator.email, role: "owner", productRole: "platform_admin",
        permissions: getRolePermissions("owner"), productPermissions: getProductRoleCapabilities("platform_admin") } as AppSession;
      const options = { pool: f.runtimePool as unknown as TenantPool };
      const state = await withCrmRead(session, (tx, current) => loadCrmNotifications(tx, current, f.studio.projectId), options);
      assert.ok(state.items.some(item => item.sourceId === ordinaryTask));
      assert.equal(state.items.some(item => item.sourceId === saved.next_task_id || item.sourceId === containment.leadId), false);
      const digest = await withCrmRead(session, (tx, current) => prepareCrmNotificationDigest(tx, current, f.studio.projectId, randomUUID()), options);
      assert.equal(digest.created, true);
      const stored = (await f.db.admin.query("select notification_keys from crm_notification_digests where workspace_id=$1 and user_id=$2", [f.studio.workspaceId, f.operator.userId])).rows;
      assert.ok(stored.some(row => row.notification_keys.some((key: string) => key.startsWith(`task_due:${ordinaryTask}:`))));
      assert.equal(stored.some(row => row.notification_keys.some((key: string) => key.includes(saved.next_task_id) || key.includes(containment.leadId))), false);
      assert.deepEqual(await queues(), before, "No Teams/Google queue or send function was called");
    });
  } finally {
    try { await closeLocalTestPool(); }
    finally {
      try { await f.stop(); }
      finally {
        for (const key of ["NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "DATABASE_URL", "NOVALURE_ABUSE_SECRET", "VERCEL_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA"]) {
          if (originalEnv[key] === undefined) delete process.env[key]; else process.env[key] = originalEnv[key];
        }
      }
    }
  }
});

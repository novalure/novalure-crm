import assert from "node:assert/strict";
import { createHmac, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { withPublicSubmissionTransaction, queryRows } from "../src/lib/db/client";
import { CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT, type CrmMachineAuthOptions } from "../src/lib/crm-machine-auth";
import { closeLocalTestPool } from "../src/lib/db/local-test-transport";
import type { TenantPool } from "../src/lib/db/tenant-client";
import { websiteSalesIrelandContract } from "../src/lib/db/website-sales-ireland-repositories";
import { executeStudioEnquiry } from "../src/lib/studio-enquiry";
import { buildStudioEnquirySignature, parseStudioEnquiryRequest, studioEnquiryHash, verifyStudioEnquirySignature,
  studioEnquiryProject, studioEnquiryProductionOrigin, studioEnquiryStudioOrigin, studioEnquiryStudioProject,
  type StudioEnquiryRequest, type StudioEnquirySnapshot } from "../src/lib/studio-enquiry-contract";
import { verifyStudioOwnerTestRequest, type StudioOwnerTestVerification } from "../src/lib/studio-owner-test-proof";
import { readStudioSource, studioSourcePath, type StudioAcceptedSourceTransfer, type StudioOwnerTestSubject,
  type StudioOwnerTestProof } from "../src/lib/studio-source-reader";
import { handleWebsiteSalesMachine, websiteSalesMachineContract, websiteSalesMachinePath,
  websiteSalesMachineDelegationDomain, type WebsiteSalesMachineRequest } from "../src/lib/website-sales-machine";
import { startStudioSourceProfileFixture } from "./lib/studio-source-profile-fixture";

type Fixture = Awaited<ReturnType<typeof startStudioSourceProfileFixture>>;
type SourceGrant = Awaited<ReturnType<Fixture["registerSource"]>>;
type Intake = { original: StudioEnquiryRequest; final: StudioEnquiryRequest; source: SourceGrant;
  contactId: string; leadId: string; submissionId: string; acceptedAt: string; verification: StudioOwnerTestVerification | null };
type SourceReply = { events?: StudioAcceptedSourceTransfer[]; proof?: StudioOwnerTestProof; code?: string;
  sourceGrantId?: string; receiverRevision?: string; receiverDeploymentId?: string; nextCursor?: string | null };
const bearer = `eyJ${"a".repeat(20)}.${"b".repeat(24)}.${"c".repeat(24)}`;
const secret = "SYNTHETIC-studio-source-integration-signing-secret";
const future = () => new Date(Date.now() + 900_000).toISOString();
function auth(): CrmMachineAuthOptions {
  const seconds = Math.floor(Date.now() / 1000);
  return { env: { CRM_MACHINE_AUTH_ENABLED: "1", VERCEL_ENV: "production", NODE_ENV: "production" }, verifier: async () => ({
    payload: { aud: CRM_MACHINE_AUDIENCE, iss: CRM_MACHINE_ISSUER, sub: CRM_MACHINE_SUBJECT, project_id: CRM_MACHINE_PROJECT_ID,
      owner_id: CRM_MACHINE_OWNER_ID, environment: CRM_MACHINE_ENVIRONMENT, iat: seconds - 5, nbf: seconds - 5,
      exp: seconds + 3600, jti: randomUUID() }, protectedHeader: { alg: "RS256", typ: "JWT", kid: "SYNTHETIC-loopback-verifier" },
  }) } as CrmMachineAuthOptions;
}
function verifierEnv(f: Fixture, email: string): NodeJS.ProcessEnv {
  return { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: studioEnquiryProject,
    VERCEL_URL: new URL(f.receiver.origin).hostname, VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
    VERCEL_GIT_COMMIT_SHA: f.receiver.revision, STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA: f.receiver.revision,
    STUDIO_PUBLIC_ENQUIRY_ENABLED: "1", STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID: "SYNTHETIC-isolated-integration-only",
    STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID: studioEnquiryProject, STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN: studioEnquiryProductionOrigin,
    STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID: studioEnquiryStudioProject, STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN: studioEnquiryStudioOrigin,
    STUDIO_ENQUIRY_SIGNING_SECRET: secret, NOVALURE_STUDIO_SYNTHETIC_TEST_EMAIL: email,
    CRM_STUDIO_SOURCE_ENABLED: "1", CRM_MACHINE_AUTH_ENABLED: "1", NODE_ENV: "production" };
}
function subject(f: Fixture, c: Intake, source = c.source): StudioOwnerTestSubject {
  return { workspaceId: f.studio.workspaceId, crmProjectId: f.studio.projectId, formId: f.studio.formId,
    sourceGrantId: source.sourceGrantId, operationId: c.original.operationId, revision: c.original.revision,
    payloadHash: c.original.payloadHash, leadId: c.leadId, submissionId: c.submissionId, acceptedAt: c.acceptedAt };
}
async function sourceCall(f: Fixture, source: SourceGrant, body: unknown) {
  const response = await readStudioSource(new Request(`${f.receiver.origin}${studioSourcePath}`, { method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-studio-source": source.sourceCredential },
    body: JSON.stringify(body) }), { ...auth(), env: verifierEnv(f, "unused@example.invalid"), pool: f.runtimePool as unknown as TenantPool });
  return { status: response.status, body: await response.json() as SourceReply };
}
async function sourceMatches(f: Fixture, source: SourceGrant, c: Intake, mode: "live" | "test", projectId = f.studio.projectId) {
  const rows = await withPublicSubmissionTransaction({ actorId: f.studio.actorId, workspaceId: f.studio.workspaceId },
    () => queryRows<{ matched: boolean }>(`select public.crm_studio_source_transfer_matches(
      $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::integer,$7,$8::uuid,$9::uuid,$10,$11,$12,$13::timestamptz) as matched`,
    [source.workloadId, source.sourceGrantId, f.studio.workspaceId, projectId, c.original.operationId,
      c.original.revision, c.original.payloadHash, c.leadId, c.submissionId, f.receiver.deploymentId, f.receiver.revision,
      mode, c.acceptedAt]), { readOnly: false, pool: f.runtimePool as unknown as TenantPool });
  assert.equal(rows.length, 1);
  return rows[0].matched;
}
async function workspaceCounts(f: Fixture) {
  return (await f.db.admin.query(`select
    (select count(*)::int from contacts where workspace_id=$1) as contacts,
    (select count(*)::int from leads where workspace_id=$1) as leads,
    (select count(*)::int from deals where workspace_id=$1) as deals,
    (select count(*)::int from tasks where workspace_id=$1) as tasks,
    (select count(*)::int from form_submissions where workspace_id=$1) as submissions`, [f.studio.workspaceId])).rows[0];
}
async function chainCounts(f: Fixture, c: Intake) {
  return (await f.db.admin.query(`select
    (select count(*)::int from leads where workspace_id=$1 and contact_id=$2) as leads,
    (select count(*)::int from deals where workspace_id=$1 and lead_id=$3) as deals,
    (select count(*)::int from tasks where workspace_id=$1 and lead_id=$3) as tasks`, [f.studio.workspaceId, c.contactId, c.leadId])).rows[0];
}
async function originalRow(f: Fixture, c: Intake) {
  return (await f.db.admin.query("select to_jsonb(t) as original from studio_enquiry_transfers t where workspace_id=$1 and operation_id=$2", [f.studio.workspaceId, c.original.operationId])).rows[0].original;
}

// Only the existing disposable fixture runs here. JWT verification is synthetic;
// actual novalure_app login, owners, authentication functions, RLS and SOURCE
// registration are unchanged. No provider, notification queue or sending call.
// Separate existing WEB_DESIGN machine tests cover receipt/task/UNKNOWN success;
// this canonical Studio project must not be rewritten to manufacture that path.
test("canonical Studio intake and SOURCE proof are real; Sales remains blocked at its first actual resource boundary", { timeout: 240_000 }, async t => {
  const previous = { ...process.env }, f = await startStudioSourceProfileFixture();
  try {
    for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) assert.equal(process.env[key], undefined);
    Object.assign(process.env, { NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", DATABASE_URL: f.runtimeDatabaseUrl,
      NOVALURE_ABUSE_SECRET: "SYNTHETIC-isolated-studio-abuse-secret", VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision });
    const project = (await f.db.admin.query("select division from projects where workspace_id=$1 and id=$2", [f.studio.workspaceId, f.studio.projectId])).rows[0];
    assert.equal(project.division, "REAL_ESTATE_GROWTH", "Preserve the actual original canonical project; no WEB_DESIGN rewrite");
    assert.notEqual(f.legacy.projectId, f.studio.projectId);
    assert.notEqual(f.sourceWorkloadId, f.legacy.workloadId);
    const principals = await withPublicSubmissionTransaction({ actorId: f.studio.actorId, workspaceId: f.studio.workspaceId },
      () => queryRows<{ id: string; workspace_id: string; identity_id: string }>(
        "select id,workspace_id,identity_id from public.crm_authenticate_autonomous_workload($1,$2,$3,$4,$5,$6::uuid,$7)",
        [CRM_MACHINE_ISSUER, CRM_MACHINE_AUDIENCE, CRM_MACHINE_PROJECT_ID, CRM_MACHINE_OWNER_ID, CRM_MACHINE_SUBJECT,
          f.studio.workspaceId, CRM_MACHINE_ENVIRONMENT]), { readOnly: true });
    assert.deepEqual(principals, [{ id: f.sourceWorkloadId, workspace_id: f.studio.workspaceId,
      identity_id: "EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY" }], "The unchanged database authenticator binds exactly one seeded identity");
    const coreGrants = await f.asAutonomousOwner(async c => (await c.query(
      "select count(*)::int as n from public.crm_autonomous_access_grants where workload_id=$1", [f.sourceWorkloadId])).rows[0].n);
    assert.equal(coreGrants, 0, "SOURCE has its own grant; no Core Task grant or dummy anchor authorizes it");
    const runtime = await f.runtimePool.connect();
    try {
      assert.deepEqual((await runtime.query("select current_user,session_user,rolsuper,rolbypassrls from pg_roles where rolname=current_user")).rows[0],
        { current_user: "novalure_app", session_user: "novalure_app", rolsuper: false, rolbypassrls: false });
      await assert.rejects(runtime.query("select * from public.crm_studio_source_grants"), /permission denied/);
      await assert.rejects(runtime.query("select * from public.crm_autonomous_workloads"), /permission denied/);
    } finally { runtime.release(); }
    const identities = (await f.db.admin.query(`select identity_id from crm_autonomous_workloads where id=$1
      union all select identity_id from crm_website_sales_machine_workloads where id=$2`, [f.sourceWorkloadId, f.legacy.workloadId])).rows;
    assert.deepEqual(new Set(identities.map(row => row.identity_id)), new Set(["EVELYN_CRM_AUTONOMOUS_INTERNAL_IDENTITY", "EVELYN_WEBSITE_SALES_INTERNAL_IDENTITY"]));

    const accept = async (persistProof = true, syntheticTest = true): Promise<Intake> => {
      const email = `studio-${randomUUID()}@example.invalid`, before = await workspaceCounts(f);
      assert.equal((await f.db.admin.query("select count(*)::int as n from contacts where workspace_id=$1 and lower(email)=lower($2)", [f.studio.workspaceId, email])).rows[0].n, 0);
      const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(), confirmedAt: new Date().toISOString(),
        consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" }, files: [], websites: [], syntheticTest,
        brief: { values: { goals: "SYNTHETIC text-only website request", name: "SYNTHETIC fresh Studio contact", email, contactMethod: "email" },
          summary: "SYNTHETIC original website enquiry; no external action", openQuestions: [] } };
      const original = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "reserve", operationId: randomUUID(), revision: 1,
        payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
      const source = syntheticTest
        ? await f.admitOwnerTest({ operationId: original.operationId, revision: original.revision, payloadHash: original.payloadHash, expiresAt: future() })
        : await f.registerSource();
      assert.equal((await executeStudioEnquiry(original)).status, "reserved");
      assert.deepEqual(await workspaceCounts(f), before, "Reservation creates no business entity");
      const final = { ...original, action: "finalize" as const }, rawBody = JSON.stringify(final), timestamp = String(Math.floor(Date.now() / 1000));
      const ownerProof = timestamp + "." + createHmac("sha256", secret)
        .update(`novalure-studio-synthetic-test-v1.${timestamp}.${original.operationId}.${email}`).digest("base64url");
      const headers = { "content-type": "application/json", "idempotency-key": original.operationId, "x-novalure-timestamp": timestamp,
        "x-novalure-signature": buildStudioEnquirySignature(rawBody, timestamp, secret), "x-studio-origin": studioEnquiryStudioOrigin,
        "x-studio-project-id": studioEnquiryStudioProject, "x-studio-synthetic-test-proof": ownerProof };
      assert.equal(verifyStudioEnquirySignature(rawBody, timestamp, headers["x-novalure-signature"], secret), true);
      const context = syntheticTest ? verifyStudioOwnerTestRequest({ request: new Request(`${studioEnquiryProductionOrigin}/api/public/website-sales/enquiry`,
        { method: "POST", headers, body: rawBody }), rawBody, payload: final, env: verifierEnv(f, email) }) : null;
      assert.equal(Boolean(context), syntheticTest);
      const result = await executeStudioEnquiry(final, { ownerTestContext: persistProof ? context : null });
      assert.equal(result.status, "transmitted");
      if (result.status !== "transmitted") throw new Error("Original accepted receipt missing");
      const row = (await f.db.admin.query(`select t.lead_id,t.submission_id,t.snapshot_text,t.payload_hash,t.owner_test_verification,
        to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as accepted_at,
        s.contact_id,s.deal_id,c.organization_id,r.owner_test_verification as source_verification
        from studio_enquiry_transfers t join form_submissions s on s.id=t.submission_id and s.workspace_id=t.workspace_id
        join contacts c on c.id=s.contact_id and c.workspace_id=t.workspace_id
        join crm_studio_source_receipts r on r.workspace_id=t.workspace_id and r.operation_id=t.operation_id
        where t.workspace_id=$1 and t.operation_id=$2`, [f.studio.workspaceId, original.operationId])).rows[0];
      assert.ok(row); assert.equal(row.lead_id, result.receipt.crmLeadId); assert.equal(row.submission_id, result.receipt.formSubmissionId);
      assert.equal(row.organization_id, null, "The fresh accepted contact has no invented Company association");
      assert.equal(row.deal_id, null); assert.equal(row.snapshot_text, JSON.stringify(snapshot)); assert.equal(row.payload_hash, original.payloadHash);
      assert.deepEqual(row.source_verification, row.owner_test_verification);
      if (persistProof && syntheticTest) {
        assert.deepEqual(Object.keys(row.owner_test_verification).sort(), ["authorityReference", "checkedAtMs", "ingressExpiresAtMs", "proofId", "verifiedAtMs"]);
        assert.ok(row.owner_test_verification.verifiedAtMs >= Date.parse(row.accepted_at));
      } else assert.equal(row.owner_test_verification, null);
      assert.deepEqual(await workspaceCounts(f), { contacts: before.contacts + 1, leads: before.leads + 1, deals: before.deals,
        tasks: before.tasks, submissions: before.submissions + 1 });
      return { original, final, source, contactId: String(row.contact_id), leadId: String(row.lead_id), submissionId: String(row.submission_id),
        acceptedAt: String(row.accepted_at), verification: row.owner_test_verification as StudioOwnerTestVerification | null };
    };
    let primary!: Intake;
    await t.test("fresh signed Intake yields one original Lead, no Deal/Task, exact SOURCE tuple and durable Owner proof", async () => {
      primary = await accept();
      const page = await sourceCall(f, primary.source, { cursor: null, limit: 25 });
      assert.equal(page.status, 200, JSON.stringify(page.body));
      assert.equal(page.body.sourceGrantId, primary.source.sourceGrantId);
      assert.equal(page.body.receiverRevision, f.receiver.revision); assert.equal(page.body.receiverDeploymentId, f.receiver.deploymentId);
      assert.deepEqual(page.body.events, [{ state: "accepted", operationId: primary.original.operationId, revision: primary.original.revision,
        payloadHash: primary.original.payloadHash, leadId: primary.leadId, submissionId: primary.submissionId, acceptedAt: primary.acceptedAt,
        workspaceId: f.studio.workspaceId, crmProjectId: f.studio.projectId, syntheticTest: true }]);
      const proof = await sourceCall(f, primary.source, { operation: "owner_test_proof", subject: subject(f, primary) });
      assert.equal(proof.status, 200, JSON.stringify(proof.body)); assert.equal(proof.body.proof?.proofId, primary.verification?.proofId);
      assert.equal(proof.body.proof?.authorityReference, primary.verification?.authorityReference);
      assert.deepEqual(await chainCounts(f, primary), { leads: 1, deals: 0, tasks: 0 });
      const before = await originalRow(f, primary), counts = await workspaceCounts(f);
      const replay = await executeStudioEnquiry(primary.final);
      assert.equal(replay.status, "transmitted");
      if (replay.status !== "transmitted") throw new Error("Original replay missing");
      assert.equal(replay.receipt.crmLeadId, primary.leadId); assert.equal(replay.receipt.formSubmissionId, primary.submissionId);
      assert.deepEqual(await originalRow(f, primary), before); assert.deepEqual(await workspaceCounts(f), counts);
      assert.deepEqual((await sourceCall(f, primary.source, { cursor: null, limit: 25 })).body, page.body);
      const repeated = await sourceCall(f, primary.source, { operation: "owner_test_proof", subject: subject(f, primary) });
      assert.deepEqual(repeated.body, proof.body);
    });
    await t.test("owner-pinned grants expose only their exact synthetic original; unpinned grants retain live authority", async () => {
      const live = await accept(false, false), before = await workspaceCounts(f);
      const pinnedPage = await sourceCall(f, primary.source, { cursor: null, limit: 25 });
      assert.equal(pinnedPage.status, 200);
      assert.deepEqual(pinnedPage.body.events?.map(event => event.operationId), [primary.original.operationId]);
      assert.equal(await sourceMatches(f, primary.source, live, "live"), false);
      assert.equal(await sourceMatches(f, primary.source, live, "test"), false);
      assert.equal(await sourceMatches(f, primary.source, primary, "test"), true);
      assert.equal(await sourceMatches(f, primary.source, primary, "live"), false);
      const normalPage = await sourceCall(f, live.source, { cursor: null, limit: 25 });
      assert.equal(normalPage.status, 200);
      assert.deepEqual(normalPage.body.events?.map(event => event.operationId), [live.original.operationId]);
      assert.equal(normalPage.body.events?.[0].syntheticTest, false);
      assert.equal(await sourceMatches(f, live.source, live, "live"), true);
      assert.equal(await sourceMatches(f, live.source, live, "test"), false);
      assert.equal(await sourceMatches(f, live.source, primary, "test"), false);
      assert.deepEqual(await workspaceCounts(f), before, "Grant reads and match checks create no effects");
    });
    await t.test("whole-tuple, missing-proof, another synthetic operation and tenant mismatches never acquire source authority", async () => {
      const before = await originalRow(f, primary), counts = await workspaceCounts(f);
      for (const delta of [{ operationId: randomUUID() }, { revision: 2 }, { payloadHash: "b".repeat(64) }, { leadId: randomUUID() },
        { submissionId: randomUUID() }, { acceptedAt: new Date(Date.parse(primary.acceptedAt) + 1).toISOString() }, { sourceGrantId: randomUUID() }]) {
        assert.equal((await sourceCall(f, primary.source, { operation: "owner_test_proof", subject: { ...subject(f, primary), ...delta } })).status, 403);
      }
      assert.equal((await sourceCall(f, primary.source, { operation: "owner_test_proof", subject: { ...subject(f, primary), workspaceId: f.foreignWorkspaceId } })).status, 400);
      assert.deepEqual(await originalRow(f, primary), before); assert.deepEqual(await workspaceCounts(f), counts);
      const missing = await accept(false), other = await accept();
      for (const c of [missing, other]) {
        const source = c === missing ? c.source : primary.source;
        assert.equal((await sourceCall(f, source, { operation: "owner_test_proof", subject: subject(f, c, source) })).status, 403);
        const page = await sourceCall(f, source, { cursor: null, limit: 25 }); assert.equal(page.status, 200);
        assert.equal(page.body.events?.some(event => event.operationId === c.original.operationId), false);
        assert.deepEqual(await chainCounts(f, c), { leads: 1, deals: 0, tasks: 0 });
      }
    });
    await t.test("existing separate WEB_DESIGN grant rejects canonical Studio Qualify at actual first resource binding", async () => {
      const locationId = f.legacy.locationId; assert.ok(locationId);
      const body: WebsiteSalesMachineRequest = { contractVersion: websiteSalesMachineContract, target: "workflow", operation: "execute", request: {
        contractVersion: websiteSalesIrelandContract, operation: "qualify", projectId: f.studio.projectId,
        companyId: f.legacy.companyId, locationId, expectedVersion: 1, idempotencyKey: randomUUID(), correlationId: randomUUID(),
        // Existing foreign Company/Location are negative controls, never claimed
        // as a Studio association. No READY evidence or canonical Sales grant is seeded.
        payload: { contactId: primary.contactId, opportunitySummary: "SYNTHETIC original Studio enquiry", nextAction: "Internal only",
          expectedEvidenceDigest: "0".repeat(64), studioTransfer: { sourceGrantId: primary.source.sourceGrantId,
            operationId: primary.original.operationId, revision: primary.original.revision, payloadHash: primary.original.payloadHash,
            leadId: primary.leadId, submissionId: primary.submissionId, acceptedAt: primary.acceptedAt } } } };
      const before = await workspaceCounts(f), original = await originalRow(f, primary);
      for (const operation of ["execute", "reconcile"] as const) {
        const request = { ...body, operation }, issuedAt = Math.floor(Date.now() / 1000), encoded = Buffer.from(JSON.stringify({ issuedAt,
          expiresAt: issuedAt + 60, nonce: randomUUID(), requestHash: crmPayloadDigest(request) })).toString("base64url");
        const delegation = `v1.${f.legacy.grantId}.${encoded}.${sign(null, Buffer.from(`${websiteSalesMachineDelegationDomain}.${f.legacy.grantId}.${encoded}`), f.pair.privateKey).toString("base64url")}`;
        const response = await handleWebsiteSalesMachine(new Request(`${f.receiver.origin}${websiteSalesMachinePath}`, { method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "x-evelyn-delegation": delegation }, body: JSON.stringify(request) }),
        { pool: f.runtimePool as unknown as TenantPool, machineAuth: auth() });
        const result = await response.json() as { code?: string };
        assert.equal(response.status, 403, JSON.stringify(result)); assert.equal(result.code, "SALES_RESOURCE_DENIED");
      }
      assert.deepEqual(await workspaceCounts(f), before); assert.deepEqual(await originalRow(f, primary), original);
      assert.deepEqual(await chainCounts(f, primary), { leads: 1, deals: 0, tasks: 0 });
      assert.equal((await f.db.admin.query("select count(*)::int as n from crm_command_receipts where workspace_id=$1 and idempotency_key=$2", [f.studio.workspaceId, body.request.idempotencyKey])).rows[0].n, 0);
      assert.equal((await f.db.admin.query("select organization_id from contacts where id=$1", [primary.contactId])).rows[0].organization_id, null);
    });
    await t.test("actual admission expiry retains the original durable ingress proof and never creates business effects", async () => {
      const expiresAt = new Date(Date.now() + 5000).toISOString();
      const source = await f.admitOwnerTest({ operationId: primary.original.operationId, revision: primary.original.revision,
        payloadHash: primary.original.payloadHash, expiresAt });
      assert.equal((await sourceCall(f, source, { operation: "owner_test_proof", subject: subject(f, primary, source) })).status, 200);
      const before = await originalRow(f, primary), counts = await workspaceCounts(f);
      await f.db.admin.query("select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)", [expiresAt]);
      const page = await sourceCall(f, source, { cursor: null, limit: 25 }); assert.equal(page.status, 200);
      assert.equal(page.body.events?.some(event => event.operationId === primary.original.operationId), false);
      assert.deepEqual(page.body.events, [], "Expired owner pins never fall back to normal live receipts");
      assert.equal((await sourceCall(f, source, { operation: "owner_test_proof", subject: subject(f, primary, source) })).status, 403);
      const replay = await executeStudioEnquiry(primary.final); assert.equal(replay.status, "transmitted");
      assert.deepEqual(await originalRow(f, primary), before); assert.deepEqual(await workspaceCounts(f), counts);
    });
    await t.test("current SOURCE grant expiry and revocation deny reads without rewriting original acceptance", async () => {
      const expiresAt = new Date(Date.now() - 1000).toISOString();
      const expired = await f.registerSource({ expiresAt, ownerTest: { operationId: primary.original.operationId,
        revision: primary.original.revision, payloadHash: primary.original.payloadHash, expiresAt } });
      const before = await originalRow(f, primary), counts = await workspaceCounts(f);
      assert.equal((await sourceCall(f, expired, { cursor: null, limit: 25 })).status, 403);
      await f.revokeSource(primary.source.sourceGrantId);
      assert.equal((await sourceCall(f, primary.source, { cursor: null, limit: 25 })).status, 403);
      assert.equal((await sourceCall(f, primary.source, { operation: "owner_test_proof", subject: subject(f, primary) })).status, 403);
      assert.deepEqual(await originalRow(f, primary), before); assert.deepEqual(await workspaceCounts(f), counts);
      assert.deepEqual(await chainCounts(f, primary), { leads: 1, deals: 0, tasks: 0 });
    });
  } finally {
    try { await closeLocalTestPool(); }
    finally {
      try { await f.stop(); }
      finally {
        for (const key of ["NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "DATABASE_URL", "NOVALURE_ABUSE_SECRET", "VERCEL_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA"]) {
          if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
        }
      }
    }
  }
});

test("Studio sequence lease returns to its grantor and preserves the trigger and project fence", { timeout: 240_000 }, async () => {
  const previous = { ...process.env }, f = await startStudioSourceProfileFixture();
  try {
    Object.assign(process.env, { NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", DATABASE_URL: f.runtimeDatabaseUrl,
      NOVALURE_ABUSE_SECRET: "SYNTHETIC-isolated-studio-abuse-secret", VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision });
    const owner = "crm_website_sales_metadata_owner", tableOwner = "neondb_owner";
    const { granted, revoked } = f.sequenceLeaseEvidence;
    assert.deepEqual({ ...granted, acl: undefined }, { currentUser: owner, sessionUser: tableOwner,
      functionOwner: owner, tableOwner, acl: undefined });
    assert.equal(granted.acl.length, 2);
    assert.ok(granted.acl.some(a => a.grantor === owner && a.grantee === tableOwner && a.privilege === "EXECUTE" && !a.grantable));
    assert.deepEqual(revoked, { currentUser: tableOwner, sessionUser: tableOwner, functionOwner: owner, tableOwner,
      acl: [{ grantor: owner, grantee: owner, privilege: "EXECUTE", grantable: false }] });
    assert.equal((await f.owner.query("select has_function_privilege(current_user,'public.crm_studio_source_sequence()','EXECUTE') as allowed")).rows[0].allowed, false);

    const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(),
      confirmedAt: new Date().toISOString(), consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" },
      files: [], websites: [], syntheticTest: false, brief: { values: { goals: "SYNTHETIC grantor regression",
        name: "SYNTHETIC sequence lease", email: `sequence-${randomUUID()}@example.invalid`, contactMethod: "email" },
        summary: "SYNTHETIC isolated trigger and project-boundary regression", openQuestions: [] } };
    const original = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "reserve", operationId: randomUUID(),
      revision: 1, payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
    const source = await f.registerSource();
    assert.equal((await executeStudioEnquiry(original)).status, "reserved");
    const final = { ...original, action: "finalize" as const }, result = await executeStudioEnquiry(final);
    assert.equal(result.status, "transmitted");
    if (result.status !== "transmitted") throw new Error("Original accepted receipt missing");
    const row = (await f.db.admin.query(`select t.lead_id,t.submission_id,s.contact_id,t.source_seq::text,
      to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as accepted_at,
      r.source_seq::text as receipt_source_seq from studio_enquiry_transfers t
      join form_submissions s on s.workspace_id=t.workspace_id and s.id=t.submission_id
      join crm_studio_source_receipts r on r.workspace_id=t.workspace_id and r.operation_id=t.operation_id
      where t.workspace_id=$1 and t.operation_id=$2`, [f.studio.workspaceId, original.operationId])).rows[0];
    assert.ok(row && /^[1-9][0-9]*$/.test(row.source_seq));
    assert.equal(row.receipt_source_seq, row.source_seq);
    assert.equal(row.lead_id, result.receipt.crmLeadId); assert.equal(row.submission_id, result.receipt.formSubmissionId);
    const intake: Intake = { original, final, source, contactId: String(row.contact_id), leadId: String(row.lead_id),
      submissionId: String(row.submission_id), acceptedAt: String(row.accepted_at), verification: null };
    assert.equal(await sourceMatches(f, source, intake, "live"), true);
    assert.notEqual(f.projectId, f.studio.projectId);
    assert.equal(await sourceMatches(f, source, intake, "live", f.projectId), false);
    assert.deepEqual(await chainCounts(f, intake), { leads: 1, deals: 0, tasks: 0 });
  } finally {
    try { await closeLocalTestPool(); }
    finally {
      try { await f.stop(); }
      finally {
        for (const key of ["NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "DATABASE_URL", "NOVALURE_ABUSE_SECRET", "VERCEL_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA"]) {
          if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
        }
      }
    }
  }
});

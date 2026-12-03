import assert from "node:assert/strict";
import { createHmac, randomUUID, sign } from "node:crypto";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { crmPayloadDigest } from "../src/lib/crm-command";
import { CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID,
  CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT, type CrmMachineAuthOptions } from "../src/lib/crm-machine-auth";
import { closeLocalTestPool } from "../src/lib/db/local-test-transport";
import type { TenantPool } from "../src/lib/db/tenant-client";
import type { StudioServiceScope } from "../src/lib/db/studio-service-registration";
import { executeStudioEnquiry } from "../src/lib/studio-enquiry";
import { buildStudioEnquirySignature, parseStudioEnquiryRequest, studioEnquiryHash, studioEnquiryProductionOrigin,
  studioEnquiryProject, studioEnquiryStudioOrigin, studioEnquiryStudioProject, type StudioEnquirySnapshot } from "../src/lib/studio-enquiry-contract";
import { verifyStudioOwnerTestRequest } from "../src/lib/studio-owner-test-proof";
import { readStudioSource, studioSourcePath } from "../src/lib/studio-source-reader";
import { handleWebsiteSalesMachine, websiteSalesMachinePath, websiteSalesMachineDelegationDomain } from "../src/lib/website-sales-machine";
import { studioFollowupContract, studioFollowupMachineContract, studioFollowupCommandBytes, studioFollowupCommandDigest, studioFollowupSemanticEffectKey,
  type StudioFollowupEnvelope, type StudioFollowupEffectCommand, type StudioFollowupOriginal, type StudioFollowupReadData,
  type StudioFollowupReceipt, type StudioFollowupA1Execution } from "../src/lib/studio-followup-contract";
import { startStudioFollowupProfileFixture, type FollowupGrant, type FollowupReadGrant } from "./lib/studio-followup-profile-fixture";

type Fixture = Awaited<ReturnType<typeof startStudioFollowupProfileFixture>>;
type Case = { original: StudioFollowupOriginal; contactId: string; grant: FollowupReadGrant; command: StudioFollowupEffectCommand };
type Reply = { code?: string; status?: string; persisted?: boolean; data?: StudioFollowupReadData; receipt?: StudioFollowupReceipt };
const bearer = "eyJ" + "a".repeat(20) + "." + "b".repeat(24) + "." + "c".repeat(24);
const secret = "SYNTHETIC-studio-followup-intake-signature";
const future = () => new Date(Date.now() + 900_000).toISOString();
function env(f: Fixture, email = "unused@example.invalid"): NodeJS.ProcessEnv {
  return { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: studioEnquiryProject,
    VERCEL_URL: new URL(f.receiver.origin).hostname, VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
    VERCEL_GIT_COMMIT_SHA: f.receiver.revision, CRM_MACHINE_AUTH_ENABLED: "1", NODE_ENV: "production",
    CRM_STUDIO_FOLLOWUP_ENABLED: "1", CRM_STUDIO_SOURCE_ENABLED: "1", CRM_STUDIO_SOURCE_PRINCIPAL_KIND: "STUDIO_SERVICE",
    STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA: f.receiver.revision, STUDIO_PUBLIC_ENQUIRY_ENABLED: "1",
    STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID: "SYNTHETIC isolated original intake", STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID: studioEnquiryProject,
    STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN: studioEnquiryProductionOrigin, STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID: studioEnquiryStudioProject,
    STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN: studioEnquiryStudioOrigin, STUDIO_ENQUIRY_SIGNING_SECRET: secret,
    NOVALURE_STUDIO_SYNTHETIC_TEST_EMAIL: email };
}
function auth(f: Fixture): CrmMachineAuthOptions {
  const seconds = Math.floor(Date.now() / 1000);
  return { env: env(f), verifier: async () => ({ payload: { aud: CRM_MACHINE_AUDIENCE, iss: CRM_MACHINE_ISSUER,
    sub: CRM_MACHINE_SUBJECT, project_id: CRM_MACHINE_PROJECT_ID, owner_id: CRM_MACHINE_OWNER_ID, environment: CRM_MACHINE_ENVIRONMENT,
    iat: seconds - 5, nbf: seconds - 5, exp: seconds + 3600, jti: randomUUID() },
    protectedHeader: { alg: "RS256", typ: "JWT", kid: "SYNTHETIC isolated JWT verifier" } }) } as CrmMachineAuthOptions;
}
// Synthetic references represent the separately tested existing fenced host.
// No native #039 issuer/fence/custody qualification is claimed by this CRM test.
function a1(f: Fixture, command: StudioFollowupEffectCommand): StudioFollowupA1Execution {
  return { requestId: randomUUID(), sourceVersion: "1", packageDigest: "b".repeat(64), actionsDigest: "c".repeat(64),
    decisionId: randomUUID(), decisionVersion: "1", tenantId: f.workspaceId, projectId: f.studio.projectId,
    missionId: randomUUID(), taskId: randomUUID(), attemptId: randomUUID(), coordinatorId: randomUUID(), reservationId: randomUUID(),
    leaseVersion: "1", registryVersion: "1", revision: f.receiver.revision, effectId: randomUUID(), targetId: randomUUID(),
    targetDigest: "d".repeat(64), artifactDigest: studioFollowupCommandDigest(command), fences: [{ resource: "CRM_OPERATION_LOCK", fence: "1" }] };
}
function envelope(f: Fixture, c: Case, operation: "execute" | "reconcile"): StudioFollowupEnvelope {
  return { contractVersion: studioFollowupMachineContract, target: "studio", operation, request: { command: c.command,
    execution: { sourceGrantId: c.grant.sourceGrantId, correlationId: randomUUID(), a1: a1(f, c.command) } } };
}
function readEnvelope(c: Case): StudioFollowupEnvelope {
  return { contractVersion: studioFollowupMachineContract, target: "studio", operation: "read", request: {
    command: { contractVersion: studioFollowupContract, original: c.original },
    execution: { sourceGrantId: c.grant.sourceGrantId, correlationId: randomUUID() } } };
}
async function call(f: Fixture, body: unknown, grant: FollowupGrant, pool: TenantPool = f.runtimePool as unknown as TenantPool,
  headers: Record<string, string> = {}) {
  const issuedAt = Math.floor(Date.now() / 1000), proof = Buffer.from(JSON.stringify({ issuedAt, expiresAt: issuedAt + 60,
    nonce: randomUUID(), requestHash: crmPayloadDigest(body) })).toString("base64url");
  const signature = sign(null, Buffer.from(websiteSalesMachineDelegationDomain + "." + grant.delegationId + "." + proof), grant.signingKey.privateKey).toString("base64url");
  const response = await handleWebsiteSalesMachine(new Request(f.receiver.origin + websiteSalesMachinePath, { method: "POST",
    headers: { authorization: "Bearer " + bearer, "content-type": "application/json",
      "x-evelyn-delegation": "v1." + grant.delegationId + "." + proof + "." + signature, ...headers }, body: JSON.stringify(body) }),
  { pool, machineAuth: auth(f) });
  return { status: response.status, body: await response.json() as Reply };
}
async function counts(f: Fixture, c: Case) {
  return (await f.db.admin.query(`select
    (select count(*)::int from leads where workspace_id=$1 and contact_id=$2) as leads,
    (select count(*)::int from deals where workspace_id=$1 and lead_id=$3) as deals,
    (select count(*)::int from tasks where workspace_id=$1 and lead_id=$3) as tasks,
    (select count(*)::int from crm_command_receipts where workspace_id=$1 and idempotency_key=$4) as receipts,
    (select count(*)::int from crm_domain_events where workspace_id=$1 and resource_id=$3 and event_type='studio.followup.confirmed') as events`,
  [f.workspaceId, c.contactId, c.original.leadId, studioFollowupSemanticEffectKey(f.workspaceId, c.original.operationId)])).rows[0];
}
async function source(f: Fixture, grant: FollowupReadGrant, principalKind = "STUDIO_SERVICE") {
  const response = await readStudioSource(new Request(f.receiver.origin + studioSourcePath, { method: "POST",
    headers: { authorization: "Bearer " + bearer, "content-type": "application/json", "x-evelyn-studio-source": grant.sourceCredential },
    body: JSON.stringify({ cursor: null, limit: 25 }) }), { ...auth(f), env: { ...env(f), CRM_STUDIO_SOURCE_PRINCIPAL_KIND: principalKind },
    pool: f.runtimePool as unknown as TenantPool });
  return { status: response.status, body: await response.json() as { events?: { operationId: string }[] } };
}
// Copy only an actual registered delegation's immutable descriptor, while the
// native BEFORE INSERT trigger still validates the new principal/key/class.
async function insertDelegation(client: PoolClient, template: string, id: string, principal: string, publicKey: string) {
  return client.query(`insert into public.crm_studio_service_delegations(id,workload_id,workspace_id,actor_user_id,project_id,form_id,
    scopes,delegation_public_key,receiver_project,receiver_deployment_id,receiver_revision,effect_authority_class,authority_reference,expires_at)
    select $1::uuid,$2::uuid,workspace_id,actor_user_id,project_id,form_id,scopes,$3::text,
      receiver_project,receiver_deployment_id,receiver_revision,effect_authority_class,authority_reference,expires_at
    from public.crm_studio_service_delegations where id=$4::uuid returning id`, [id, principal, publicKey, template]);
}

test("dedicated Studio purpose, current SOURCE and one original internal follow-up use the real isolated PostgreSQL profile", { timeout: 240_000 }, async t => {
  const previous = { ...process.env }, f = await startStudioFollowupProfileFixture(), originalFetch = globalThis.fetch;
  const external: string[] = [];
  try {
    const companiesBefore: number = (await f.db.admin.query("select count(*)::int as n from organizations where workspace_id=$1", [f.workspaceId])).rows[0].n;
    for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) assert.equal(process.env[key], undefined);
    Object.assign(process.env, { NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", DATABASE_URL: f.runtimeDatabaseUrl,
      NOVALURE_ABUSE_SECRET: "SYNTHETIC isolated followup abuse secret", VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision });
    globalThis.fetch = async input => { external.push(input instanceof Request ? input.url : String(input)); throw new Error("No external transport in isolated Studio tests"); };
    const accept = async (options: { admissionExpiresAt?: string; delegationExpiresAt?: string; sourceExpiresAt?: string;
      scopes?: readonly StudioServiceScope[] } = {}): Promise<Case> => {
      const email = "fresh-studio-" + randomUUID() + "@example.invalid";
      const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(),
        confirmedAt: new Date().toISOString(), consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" },
        files: [], websites: [], syntheticTest: true, brief: { values: { goals: "SYNTHETIC website request", email, contactMethod: "email" },
          summary: "SYNTHETIC original brief; budget and timeline remain unknown.", openQuestions: ["When is the intended launch?"] } };
      const original = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "reserve", operationId: randomUUID(), revision: 1,
        payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
      const grant = await f.delegateStudio({ scopes: options.scopes, expiresAt: options.delegationExpiresAt,
        sourceExpiresAt: options.sourceExpiresAt, ownerTest: { operationId: original.operationId, revision: original.revision,
          payloadHash: original.payloadHash, expiresAt: options.admissionExpiresAt ?? options.sourceExpiresAt ?? options.delegationExpiresAt ?? future() } });
      assert.equal(grant.authorityClass, "STUDIO_READ"); assert.ok(grant.sourceGrantId && grant.sourceCredential);
      const readGrant: FollowupReadGrant = { ...grant, authorityClass: "STUDIO_READ",
        sourceGrantId: grant.sourceGrantId, sourceCredential: grant.sourceCredential };
      assert.equal((await executeStudioEnquiry(original)).status, "reserved");
      const final = { ...original, action: "finalize" as const }, rawBody = JSON.stringify(final), timestamp = String(Math.floor(Date.now() / 1000));
      const ownerProof = timestamp + "." + createHmac("sha256", secret)
        .update("novalure-studio-synthetic-test-v1." + timestamp + "." + original.operationId + "." + email).digest("base64url");
      const headers = { "content-type": "application/json", "idempotency-key": original.operationId, "x-novalure-timestamp": timestamp,
        "x-novalure-signature": buildStudioEnquirySignature(rawBody, timestamp, secret), "x-studio-origin": studioEnquiryStudioOrigin,
        "x-studio-project-id": studioEnquiryStudioProject, "x-studio-synthetic-test-proof": ownerProof };
      const context = verifyStudioOwnerTestRequest({ request: new Request(studioEnquiryProductionOrigin + "/api/public/website-sales/enquiry",
        { method: "POST", headers, body: rawBody }), rawBody, payload: final, env: env(f, email) });
      assert.ok(context);
      const result = await executeStudioEnquiry(final, { ownerTestContext: context }); assert.equal(result.status, "transmitted");
      if (result.status !== "transmitted") throw new Error("No actual original acceptance");
      const row = (await f.db.admin.query(`select t.lead_id,t.submission_id,t.owner_test_verification,l.contact_id,l.version,c.organization_id,
        to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as accepted_at
        from studio_enquiry_transfers t join leads l on l.id=t.lead_id and l.workspace_id=t.workspace_id
        join contacts c on c.id=l.contact_id and c.workspace_id=l.workspace_id where t.operation_id=$1`, [original.operationId])).rows[0];
      assert.ok(row.owner_test_verification); assert.equal(row.organization_id, null);
      assert.equal(row.lead_id, result.receipt.crmLeadId); assert.equal(row.submission_id, result.receipt.formSubmissionId);
      const binding: StudioFollowupOriginal = { operationId: original.operationId, revision: original.revision, payloadHash: original.payloadHash,
        leadId: String(row.lead_id), submissionId: String(row.submission_id), acceptedAt: String(row.accepted_at) };
      return { original: binding, contactId: String(row.contact_id), grant: readGrant, command: { contractVersion: studioFollowupContract, original: binding,
        expectedLeadVersion: Number(row.version), qualification: { outcome: "needs_information",
          summary: "SYNTHETIC internal follow-up; confirm budget and launch timeline.", missingInformation: ["budget", "timeline"] } } };
    };
    let c!: Case, receipt!: StudioFollowupReceipt;
    await t.test("real purpose has no login or generic Deal rights and original facts are readable before any A1 publication", async () => {
      c = await accept({ scopes: ["crm.studio.source.read", "crm.studio.intake.confirm"] });
      assert.notEqual(f.principalId, f.sourceWorkloadId); assert.notEqual(f.studioActor.id, f.studio.actorId);
      const runtime = await f.runtimePool.connect();
      try {
        assert.deepEqual((await runtime.query("select current_user,session_user from pg_roles where rolname=current_user")).rows[0],
          { current_user: "novalure_app", session_user: "novalure_app" });
        await assert.rejects(runtime.query("select * from crm_studio_service_principals"), /permission denied/);
        await assert.rejects(runtime.query("select * from crm_studio_service_delegations"), /permission denied/);
      } finally { runtime.release(); }
      await assert.rejects(f.db.admin.query("update auth_identities set credential_state='active' where id=$1", [f.studioActor.authIdentityId]),
        /SERVICE_IDENTITY_NONINTERACTIVE_REQUIRED/);
      await assert.rejects(f.db.admin.query("update project_pipeline_permissions set can_edit_deals=true where user_id=$1 and project_id=$2", [f.studioActor.id, f.studio.projectId]),
        /STUDIO_SERVICE_PROJECT_READ_ONLY/);
      const polled = await source(f, c.grant); assert.equal(polled.status, 200);
      assert.ok(polled.body.events?.some(event => event.operationId === c.original.operationId));
      assert.equal((await source(f, c.grant, "CORE_LEGACY")).status, 403, "Same OIDC cannot relabel a Studio credential as Core");
      const read = await call(f, readEnvelope(c), c.grant); assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.equal(read.body.data?.leadVersion, c.command.expectedLeadVersion);
      assert.deepEqual(read.body.data?.qualificationFacts.values, { goals: "SYNTHETIC website request",
        email: (await f.db.admin.query("select email from contacts where id=$1", [c.contactId])).rows[0].email, contactMethod: "email" });
      assert.equal(read.body.data?.qualificationFacts.summary, "SYNTHETIC original brief; budget and timeline remain unknown.");
      assert.equal((await call(f, envelope(f, c, "execute"), c.grant)).status, 403, "Facts scope does not imply Task scope");
      assert.deepEqual(await counts(f, c), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
    });
    await t.test("read, effect and recovery keys are distinct and never imply each other's authority", async () => {
      const keys = [c.grant, f.effectGrant, f.recoveryGrant].map(grant => grant.input.publicKey);
      assert.equal(new Set(keys).size, 3);
      assert.equal(c.grant.authorityClass, "STUDIO_READ");
      assert.equal(f.effectGrant.authorityClass, "A1_HOST");
      assert.equal(f.recoveryGrant.authorityClass, "A1_RECOVERY");
      assert.equal(f.effectGrant.input.source, undefined); assert.equal(f.recoveryGrant.input.source, undefined);
      assert.equal((await call(f, envelope(f, c, "execute"), f.recoveryGrant)).status, 403, "Recovery never executes");
      assert.equal((await call(f, envelope(f, c, "reconcile"), f.effectGrant)).status, 403, "Effect signer never reconciles");
      assert.equal((await call(f, readEnvelope(c), f.effectGrant)).status, 403, "Effect signer never replaces the facts reader");
      const mismatchedSigner = { ...f.effectGrant, signingKey: f.recoveryGrant.signingKey };
      assert.equal((await call(f, envelope(f, c, "execute"), mismatchedSigner)).status, 401, "A different class SPKI cannot sign this grant");
      assert.deepEqual(await counts(f, c), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
    });
    await t.test("native registry rejects a read SPKI in either effect class, including historical principal rotation", async () => {
      for (const template of [f.effectGrant, f.recoveryGrant]) {
        const id = randomUUID();
        await assert.rejects(f.registerStudio({ ...template.input, delegationId: id, publicKey: c.grant.input.publicKey }),
          { code: "42501", message: "STUDIO_SERVICE_KEY_CLASS_REUSE_DENIED" });
        assert.equal((await f.db.admin.query("select count(*)::int as n from crm_studio_service_delegations where id=$1", [id])).rows[0].n, 0);
      }
      // Real historical revocation and replacement within one intentionally
      // rolled-back metadata transaction; existing Core/P1 rows stay untouched.
      const replacement = randomUUID();
      await f.asMetadataOwner(async client => {
        await client.query("begin isolation level read committed");
        try {
          await client.query("update crm_studio_service_delegations set revoked_at=clock_timestamp() where workload_id=$1 and revoked_at is null", [f.principalId]);
          await client.query("update crm_studio_service_principals set revoked_at=clock_timestamp() where id=$1 returning id", [f.principalId]);
          assert.equal((await client.query(`insert into crm_studio_service_principals(id,identity_id,workspace_id,actor_user_id,issuer,audience,
            project_id,owner_id,subject,environment,authority_reference,expires_at)
            select $1::uuid,identity_id,workspace_id,actor_user_id,issuer,audience,project_id,owner_id,subject,environment,authority_reference,expires_at
            from crm_studio_service_principals where id=$2::uuid and revoked_at is not null returning id`, [replacement, f.principalId])).rowCount, 1);
          for (const template of [f.effectGrant, f.recoveryGrant]) {
            await client.query("savepoint historical_key");
            await assert.rejects(insertDelegation(client, template.delegationId, randomUUID(), replacement, c.grant.input.publicKey),
              { code: "42501", message: "STUDIO_SERVICE_KEY_CLASS_REUSE_DENIED" });
            await client.query("rollback to savepoint historical_key");
          }
          assert.equal((await client.query("select count(*)::int as n from crm_studio_service_delegations where workload_id=$1", [replacement])).rows[0].n, 0);
        } finally { await client.query("rollback"); }
      });
      assert.equal((await f.db.admin.query("select count(*)::int as n from crm_studio_service_principals where id=$1", [replacement])).rows[0].n, 0);
      assert.equal((await call(f, readEnvelope(c), c.grant)).status, 200, "Original current principal/delegation restored exactly by rollback");
      assert.deepEqual(await counts(f, c), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
    });
    await t.test("native delegation INSERT refuses REPEATABLE READ while the real registrar uses READ COMMITTED", async () => {
      const rejectedId = randomUUID();
      await f.asMetadataOwner(async client => {
        await client.query("begin isolation level repeatable read");
        try {
          assert.equal((await client.query("show transaction_isolation")).rows[0].transaction_isolation, "repeatable read");
          await assert.rejects(insertDelegation(client, f.effectGrant.delegationId, rejectedId, f.principalId, f.effectGrant.input.publicKey),
            { code: "25001", message: "STUDIO_SERVICE_READ_COMMITTED_REQUIRED" });
        } finally { await client.query("rollback"); }
      });
      assert.equal((await f.db.admin.query("select count(*)::int as n from crm_studio_service_delegations where id=$1", [rejectedId])).rows[0].n, 0);
      const normalId = randomUUID();
      const normal = await f.registerStudio({ ...f.effectGrant.input, delegationId: normalId });
      assert.equal(normal.status, "REGISTERED"); assert.equal(normal.delegationId, normalId);
      assert.equal((await f.db.admin.query("select effect_authority_class from crm_studio_service_delegations where id=$1", [normalId])).rows[0].effect_authority_class, "A1_HOST");
    });
    await t.test("a runtime SOURCE lock blocks a second metadata connection's read-delegation revoke until rollback", async () => {
      const locked = await accept(), reader = await f.runtimePool.connect();
      const parameters = [f.principalId, locked.grant.sourceGrantId, f.receiver.deploymentId, f.receiver.revision];
      try {
        await reader.query("begin isolation level read committed");
        await reader.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)", [f.workspaceId, f.studioActor.id]);
        assert.equal((await reader.query("select public.crm_lock_studio_service_source_grant($1::uuid,$2::uuid,$3,$4) as allowed", parameters)).rows[0].allowed, true);
        await f.asMetadataOwner(async writer => {
          await writer.query("begin isolation level read committed");
          try {
            await writer.query("set local lock_timeout='100ms'");
            await writer.query("set local statement_timeout='2s'");
            await writer.query("savepoint blocked_revoke");
            await assert.rejects(writer.query("update crm_studio_service_delegations set revoked_at=clock_timestamp() where id=$1 returning id", [locked.grant.delegationId]),
              { code: "55P03" }, "The separate read delegation must be held by the native SOURCE lock");
            await writer.query("rollback to savepoint blocked_revoke");
            await reader.query("rollback");
            assert.equal((await writer.query("update crm_studio_service_delegations set revoked_at=clock_timestamp() where id=$1 returning id", [locked.grant.delegationId])).rowCount, 1);
            await writer.query("commit");
          } finally { await writer.query("rollback"); }
        });
        assert.equal((await reader.query("select public.crm_studio_service_source_grant_matches($1::uuid,$2::uuid,$3,$4) as allowed", parameters)).rows[0].allowed, false);
        assert.equal((await source(f, locked.grant)).status, 403);
        assert.deepEqual(await counts(f, locked), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      } finally { await reader.query("rollback"); reader.release(); }
    });
    await t.test("native effect SQL rejects null mode and a null missing-information member without business effects", async () => {
      const negative = await accept(), before = await counts(f, negative), runtime = await f.runtimePool.connect();
      const malformed = { ...negative.command, qualification: { ...negative.command.qualification, missingInformation: [null] } };
      try {
        for (const variant of [
          { mode: null, grant: f.recoveryGrant, bytes: studioFollowupCommandBytes(negative.command), message: "STUDIO_FOLLOWUP_DENIED" },
          { mode: "execute", grant: f.effectGrant, bytes: JSON.stringify(malformed), message: "STUDIO_FOLLOWUP_FACT_MISMATCH" },
        ]) {
          await runtime.query("begin isolation level read committed");
          try {
            await runtime.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)", [f.workspaceId, f.studioActor.id]);
            await assert.rejects(runtime.query("select public.crm_studio_followup($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::text,$7::text,$8::bigint)",
              [f.principalId, variant.grant.delegationId, negative.grant.sourceGrantId, f.receiver.deploymentId, f.receiver.revision,
                variant.mode, variant.bytes, Math.floor(Date.now() / 1000) + 60]), { code: "42501", message: variant.message });
          } finally { await runtime.query("rollback"); }
          assert.deepEqual(await counts(f, negative), before);
        }
      } finally { runtime.release(); }
    });
    await t.test("sufficient internal follow-up preserves missing budget/timeline and persists exactly one Task and immutable receipt", async () => {
      c = { ...c, command: { ...c.command, qualification: { ...c.command.qualification, outcome: "sufficient_for_internal_follow_up" } } };
      const full = f.effectGrant;
      const request = envelope(f, c, "execute"); // Source admission belongs only to its separate read delegation.
      if (request.operation === "read") throw new Error("Expected effect");
      const body = { ...request, request: { ...request.request, execution: { ...request.request.execution, sourceGrantId: c.grant.sourceGrantId } } };
      const result = await call(f, body, full); assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.status, "COMMITTED"); assert.equal(result.body.persisted, true); assert.ok(result.body.receipt);
      receipt = result.body.receipt; assert.equal(receipt.original.leadId, c.original.leadId);
      assert.equal(receipt.commandDigest, studioFollowupCommandDigest(c.command)); assert.equal(receipt.replayed, false);
      assert.deepEqual(await counts(f, c), { leads: 1, deals: 0, tasks: 1, receipts: 1, events: 1 });
      assert.equal((await f.db.admin.query("select organization_id from contacts where id=$1", [c.contactId])).rows[0].organization_id, null);
      const task = (await f.db.admin.query("select lead_id,contact_id,metadata from tasks where id=$1", [receipt.nextTaskId])).rows[0];
      assert.equal(task.lead_id, c.original.leadId); assert.equal(task.contact_id, c.contactId);
      assert.equal(task.metadata.websiteSales.syntheticTest, true);
      assert.deepEqual(task.metadata.studioFollowup.qualification, c.command.qualification);
      assert.deepEqual(task.metadata.studioFollowup.qualification.missingInformation, ["budget", "timeline"]);
      const persisted = (await f.db.admin.query(`select l.metadata#>'{studioFollowup,qualification}' as qualification,
        r.request_hash,r.response from leads l join crm_command_receipts r on r.resource_id=l.id and r.id=$2 where l.id=$1`,
      [c.original.leadId, receipt.receiptId])).rows[0];
      assert.deepEqual(persisted.qualification, c.command.qualification, "Missing original facts are never rewritten as supplied facts");
      assert.equal(persisted.request_hash, studioFollowupCommandDigest(c.command));
      assert.equal(persisted.response.receipt.commandDigest, studioFollowupCommandDigest(c.command));
      await assert.rejects(f.db.admin.query("update crm_command_receipts set response='{}'::jsonb where id=$1", [receipt.receiptId]), /immutable|append/i);
      const replay = await call(f, body, full); assert.equal(replay.status, 200); assert.equal(replay.body.receipt?.replayed, true);
      assert.equal(replay.body.receipt?.nextTaskId, receipt.nextTaskId);
      const rotated = await f.delegateStudio({ authorityClass: "A1_RECOVERY" });
      const reconcile = envelope(f, c, "reconcile");
      if (reconcile.operation === "read") throw new Error("Expected effect");
      const originalSource = { ...reconcile, request: { ...reconcile.request, execution: { ...reconcile.request.execution, sourceGrantId: c.grant.sourceGrantId } } };
      const again = await call(f, originalSource, rotated); assert.equal(again.status, 200);
      assert.equal(again.body.receipt?.receiptId, receipt.receiptId); assert.equal(again.body.receipt?.nextTaskId, receipt.nextTaskId);
      const changed = { ...c, command: { ...c.command, qualification: { ...c.command.qualification, summary: "Changed business bytes" } } };
      const conflicting = envelope(f, changed, "execute");
      if (conflicting.operation === "read") throw new Error("Expected effect");
      const conflictBody = { ...conflicting, request: { ...conflicting.request, execution: { ...conflicting.request.execution, sourceGrantId: c.grant.sourceGrantId } } };
      assert.equal((await call(f, conflictBody, full)).status, 409);
      assert.equal((await call(f, body, full, undefined, { "idempotency-key": randomUUID() })).status, 400);
      assert.deepEqual(await counts(f, c), { leads: 1, deals: 0, tasks: 1, receipts: 1, events: 1 });
    });
    await t.test("missing A1, stale Lead version and invalid original fail with no new business effects", async () => {
      const negative = await accept(), before = await counts(f, negative), body = envelope(f, negative, "execute");
      if (body.operation === "read") throw new Error("Expected effect");
      const missing = { ...body, request: { ...body.request, execution: { sourceGrantId: negative.grant.sourceGrantId, correlationId: randomUUID() } } };
      assert.equal((await call(f, missing, f.effectGrant)).status, 400);
      const stale = { ...negative, command: { ...negative.command, expectedLeadVersion: negative.command.expectedLeadVersion + 1 } };
      assert.equal((await call(f, envelope(f, stale, "execute"), f.effectGrant)).status, 409);
      const foreign = { ...negative, command: { ...negative.command, original: { ...negative.original, leadId: randomUUID() } } };
      assert.equal((await call(f, envelope(f, foreign, "execute"), f.effectGrant)).status, 403);
      assert.deepEqual(await counts(f, negative), before);
      const absent = await call(f, envelope(f, negative, "reconcile"), f.recoveryGrant);
      assert.equal(absent.status, 200); assert.equal(absent.body.status, "NOT_FOUND");
      assert.deepEqual(await counts(f, negative), before);
    });
    await t.test("actual COMMIT response loss reconciles original command with no second Lead or Task", async () => {
      const unknown = await accept(); let lost = false;
      const pool: TenantPool = { connect: async () => {
        const client = await f.runtimePool.connect(); let effect = false;
        return { release: client.release.bind(client), query: async (...args: unknown[]) => {
          if (typeof args[0] === "string" && args[0].includes("select public.crm_studio_followup(")) effect = true;
          const result = await Reflect.apply(client.query, client, args);
          if (String(args[0]).toLowerCase() === "commit" && effect && !lost) { lost = true; throw new Error("SYNTHETIC lost response after actual COMMIT"); }
          return result;
        } };
      } } as unknown as TenantPool;
      assert.equal((await call(f, envelope(f, unknown, "execute"), f.effectGrant, pool)).status, 503); assert.equal(lost, true);
      assert.deepEqual(await counts(f, unknown), { leads: 1, deals: 0, tasks: 1, receipts: 1, events: 1 });
      const original = await call(f, envelope(f, unknown, "reconcile"), f.recoveryGrant); assert.equal(original.status, 200);
      assert.ok(original.body.receipt); const id = original.body.receipt.nextTaskId;
      assert.equal((await call(f, envelope(f, unknown, "execute"), f.effectGrant)).body.receipt?.nextTaskId, id);
      assert.deepEqual(await counts(f, unknown), { leads: 1, deals: 0, tasks: 1, receipts: 1, events: 1 });
    });
    await t.test("Owner-Test admission expiring after the real transport event rolls back every staged effect and nonce", async () => {
      const coreBefore = await f.coreProfile();
      const roles = async () => (await f.owner.query(`select roleid,member,grantor,admin_option,inherit_option,set_option
        from pg_auth_members order by roleid,member,grantor`)).rows;
      const rolesBefore = await roles();
      const expiry = (await f.db.admin.query("select clock_timestamp()+interval '5 seconds' as expires_at")).rows[0].expires_at;
      assert.ok(expiry instanceof Date);
      const admissionExpiresAt = expiry.toISOString();
      const late = await accept({ admissionExpiresAt, sourceExpiresAt: future(), delegationExpiresAt: future() });
      const leadBefore = (await f.db.admin.query("select version,metadata from leads where id=$1", [late.original.leadId])).rows[0];
      let eventNonce: string | undefined, transportExpiresAt: number | undefined, effectPersisted = false, delayed = false;
      const pool: TenantPool = { connect: async () => {
        const client = await f.runtimePool.connect();
        return { release: client.release.bind(client), query: async (...args: unknown[]) => {
          const result = await Reflect.apply(client.query, client, args);
          if (typeof args[0] === "string" && args[0].includes("select public.crm_record_studio_service_nonce(")) {
            assert.equal(result.rows[0].recorded, true);
            const values = args[1]; assert.ok(Array.isArray(values));
            assert.equal(typeof values[3], "number"); transportExpiresAt = values[3];
          }
          if (typeof args[0] === "string" && args[0].includes("select public.crm_studio_followup(")) {
            assert.equal(result.rows[0].result.persisted, true);
            assert.equal(result.rows[0].result.status, "COMMITTED");
            assert.equal(typeof result.rows[0].result.receipt.nextTaskId, "string");
            effectPersisted = true;
          }
          if (typeof args[0] === "string" && args[0].includes("select public.crm_record_studio_service_event(")) {
            assert.equal(delayed, false);
            assert.equal(result.rows[0].recorded, true, "The native transport-event INSERT really succeeded inside the still-open transaction");
            const values = args[1];
            assert.ok(Array.isArray(values)); assert.equal(values[0], f.effectGrant.delegationId);
            assert.equal(typeof values[1], "string"); eventNonce = values[1];
            assert.equal(effectPersisted, true); assert.ok(transportExpiresAt);
            await client.query("select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)", [admissionExpiresAt]);
            // Read protected registry rows through the existing finite metadata
            // lease, never by granting the runtime login private-table access.
            const lifetime = await f.asMetadataOwner(async metadata => (await metadata.query(`select s.owner_test_expires_at<=clock_timestamp() as admission_expired,
              s.expires_at>clock_timestamp() as source_current,to_timestamp($4::double precision)>clock_timestamp() as signature_current,
              reader.expires_at>clock_timestamp() as read_current,host.expires_at>clock_timestamp() as effect_current,
              recovery.expires_at>clock_timestamp() as recovery_current
              from crm_studio_source_grants s
              join crm_studio_service_delegations reader on reader.id=s.studio_delegation_id
              join crm_studio_service_delegations host on host.id=$2
              join crm_studio_service_delegations recovery on recovery.id=$3 where s.id=$1`,
            [late.grant.sourceGrantId, f.effectGrant.delegationId, f.recoveryGrant.delegationId, transportExpiresAt])).rows[0]);
            assert.deepEqual(lifetime, { admission_expired: true, source_current: true, signature_current: true,
              read_current: true, effect_current: true, recovery_current: true });
            delayed = true;
          }
          return result;
        } };
      } } as unknown as TenantPool;
      const rejected = await call(f, envelope(f, late, "execute"), f.effectGrant, pool);
      assert.equal(delayed, true, "The request reached the real event after valid initial admission and business SQL");
      assert.ok(eventNonce); assert.equal(rejected.status, 403, JSON.stringify(rejected.body));
      assert.equal(rejected.body.code, "STUDIO_SOURCE_TRANSFER_UNCONFIRMED");
      assert.deepEqual((await f.db.admin.query("select version,metadata from leads where id=$1", [late.original.leadId])).rows[0], leadBefore);
      assert.deepEqual(await counts(f, late), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      const rolledBack = await f.asMetadataOwner(async client => (await client.query(`select
        (select count(*)::int from crm_studio_service_nonces where grant_id=$1 and nonce=$2) as nonces,
        (select count(*)::int from crm_studio_service_events where grant_id=$1 and nonce=$2) as transport_events`,
      [f.effectGrant.delegationId, eventNonce])).rows[0]);
      assert.deepEqual(rolledBack, { nonces: 0, transport_events: 0 });
      assert.equal((await f.db.admin.query("select count(*)::int as n from audit_logs where entity_id=$1 and action='studio.followup.confirm'", [late.original.leadId])).rows[0].n, 0);
      assert.deepEqual(await f.coreProfile(), coreBefore);
      assert.deepEqual(await roles(), rolesBefore);
    });
    await t.test("current SOURCE/delegation revoke and actual TTL expiry stop fresh operations", async () => {
      const revoked = await accept();
      await f.asMetadataOwner(async client => { await client.query("update crm_studio_source_grants set revoked_at=clock_timestamp() where id=$1", [revoked.grant.sourceGrantId]); });
      assert.equal((await call(f, envelope(f, revoked, "execute"), f.effectGrant)).status, 403);
      const delegated = await accept();
      await f.asMetadataOwner(async client => { await client.query("update crm_studio_service_delegations set revoked_at=clock_timestamp() where id=$1", [delegated.grant.delegationId]); });
      assert.equal((await call(f, readEnvelope(delegated), delegated.grant)).status, 403);
      const expiresAt = new Date(Date.now() + 5000).toISOString();
      const expired = await accept({ sourceExpiresAt: expiresAt, admissionExpiresAt: expiresAt });
      const committed = await call(f, envelope(f, expired, "execute"), f.effectGrant); assert.equal(committed.status, 200, JSON.stringify(committed.body));
      assert.ok(committed.body.receipt);
      await f.db.admin.query("select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)", [expiresAt]);
      assert.equal((await call(f, envelope(f, expired, "reconcile"), f.recoveryGrant)).status, 403);
      const marker = (await f.db.admin.query("select metadata #>> '{websiteSales,syntheticTest}' as marker from tasks where id=$1", [committed.body.receipt.nextTaskId])).rows[0];
      assert.equal(marker.marker, "true", "Admission expiry cannot make this test Task eligible for ordinary notifications");
      assert.deepEqual(await counts(f, revoked), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      assert.deepEqual(await counts(f, delegated), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
      const delegationExpiresAt = new Date(Date.now() + 5000).toISOString();
      const timedDelegation = await accept({ delegationExpiresAt });
      assert.equal((await call(f, readEnvelope(timedDelegation), timedDelegation.grant)).status, 200);
      await f.db.admin.query("select pg_sleep(greatest(0,extract(epoch from $1::timestamptz-clock_timestamp()))+0.02)", [delegationExpiresAt]);
      assert.equal((await call(f, readEnvelope(timedDelegation), timedDelegation.grant)).status, 403);
      assert.deepEqual(await counts(f, timedDelegation), { leads: 1, deals: 0, tasks: 0, receipts: 0, events: 0 });
    });
    assert.deepEqual(await f.coreProfile(), f.beforeCore, "No Core/P1 identity, grant, ACL or function was changed by Studio operations");
    assert.equal((await f.db.admin.query("select count(*)::int as n from organizations where workspace_id=$1", [f.workspaceId])).rows[0].n,
      companiesBefore, "Original Studio intake and follow-up create no Company");
    assert.deepEqual(external, [], "No provider, email, calendar, model or Teams request");
  } finally {
    globalThis.fetch = originalFetch;
    try { await closeLocalTestPool(); }
    finally { try { await f.stop(); } finally {
      for (const key of ["NODE_ENV", "CRM_LOCAL_TEST_DATABASE", "DATABASE_URL", "NOVALURE_ABUSE_SECRET", "VERCEL_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA"]) {
        if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
      }
    } }
  }
});

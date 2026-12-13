import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { startStudioFollowupProfileFixture } from "./lib/studio-followup-profile-fixture";
import { LocalSalesPool } from "./lib/local-sales-db.mjs";
import { executeStudioEnquiry } from "../src/lib/studio-enquiry";
import { buildStudioEnquirySignature, parseStudioEnquiryRequest, studioEnquiryHash, studioEnquiryProductionOrigin,
  studioEnquiryProject, studioEnquiryStudioOrigin, studioEnquiryStudioProject, type StudioEnquirySnapshot } from "../src/lib/studio-enquiry-contract";
import { verifyStudioOwnerTestRequest } from "../src/lib/studio-owner-test-proof";
import { digestSecretariatTestDecision, secretariatTestDecisionBytes } from "../src/lib/booking/secretariat-decision-contract";

const META = "crm_website_sales_metadata_owner", IDENTITY = "crm_website_sales_service_identity_owner";
const sql = (name: string) => readFile(`migrations/staged/studio_secretariat_booking_${name}.sql`, "utf8");
const secret = "SYNTHETIC-only-owner-transport-test-secret";

// Only the existing disposable loopback fixture and invented test records are
// used. Test-only EXECUTE leases are never deployment instructions. A database
// result here does not establish a trusted host, a provider fence, or consent.
test("synthetic Owner decision and transport scope on isolated PostgreSQL", { timeout: 240_000 }, async t => {
  const previous = { ...process.env }, f = await startStudioFollowupProfileFixture();
  const originalFetch = globalThis.fetch;
  let testLeases = false, executorPool: InstanceType<typeof LocalSalesPool> | undefined;
  try {
    Object.assign(process.env, { NODE_ENV: "test", CRM_LOCAL_TEST_DATABASE: "1", DATABASE_URL: f.runtimeDatabaseUrl,
      NOVALURE_ABUSE_SECRET: "SYNTHETIC isolated owner transport abuse secret", VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision });
    globalThis.fetch = async () => { throw new Error("External transport forbidden in isolated test"); };
    await f.db.admin.query("create role novalure_secretariat_booking_executor login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication");

    const install = await f.owner.connect();
    try {
      await install.query("begin");
      await install.query(await readFile("migrations/111_booking_public_channels.sql", "utf8"));
      await install.query(`grant ${META} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await install.query(await sql("prepare"));
      await install.query(`set local role ${META}`);
      await install.query(await sql("pilot"));
      await install.query("reset role");
      await install.query(await sql("finalize"));
      await install.query(`grant create on schema public to ${META}`);
      await install.query(`set local role ${META}`);
      const defaults = async () => (await install.query("select defaclnamespace,defaclobjtype,defaclacl from pg_default_acl where defaclrole=current_user::regrole order by defaclnamespace,defaclobjtype")).rows;
      const beforeDefaults = await defaults();
      // Simulate pre-existing, unexpectedly permissive defaults for this
      // synthetic role. Each new function/table must explicitly revoke them.
      await install.query("alter default privileges in schema public grant execute on functions to novalure_secretariat_booking_executor");
      await install.query("alter default privileges in schema public grant select,insert,update,delete,truncate,references,trigger on tables to novalure_secretariat_booking_executor");
      await install.query(await sql("owner_decision_metadata"));
      await install.query(await sql("transport"));
      await install.query(await sql("claim"));
      await install.query(await sql("executor_principal"));
      await install.query(await sql("executor_source"));
      await install.query(await sql("executor_transport"));
      await install.query("alter default privileges in schema public revoke execute on functions from novalure_secretariat_booking_executor");
      await install.query("alter default privileges in schema public revoke select,insert,update,delete,truncate,references,trigger on tables from novalure_secretariat_booking_executor");
      assert.deepEqual(await defaults(),beforeDefaults,"Synthetic default ACL must be restored exactly");
      for (const table of ["crm_secretariat_booking_owner_decisions","crm_secretariat_booking_transport_nonces"]) {
        assert.equal((await install.query("select has_table_privilege('novalure_secretariat_booking_executor',$1::regclass,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as allowed",[`public.${table}`])).rows[0].allowed,false);
      }
      for (const signature of ["crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid)",
        "crm_secretariat_booking_lock_transport(uuid,text)","crm_secretariat_booking_consume_nonce(uuid,text,text,uuid,bigint)",
        "crm_secretariat_booking_claim_preflight(uuid,uuid,uuid,text,text)","crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text)",
        "crm_secretariat_booking_executor_source(uuid,text,uuid)", "crm_secretariat_booking_executor_lock(uuid,text,uuid)",
        "crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid)"]) {
        assert.equal((await install.query("select has_function_privilege('novalure_secretariat_booking_executor',$1::regprocedure,'EXECUTE') as allowed",[`public.${signature}`])).rows[0].allowed,false);
      }
      // These ACLs are deliberately temporary in this disposable database.
      await install.query(`grant execute on function public.crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid) to ${IDENTITY}`);
      await install.query("grant execute on function public.crm_secretariat_booking_lock_transport(uuid,text), public.crm_secretariat_booking_consume_nonce(uuid,text,text,uuid,bigint) to novalure_app");
      await install.query("grant execute on function public.crm_secretariat_booking_claim_preflight(uuid,uuid,uuid,text,text) to novalure_app");
      await install.query("grant execute on function public.crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text), public.crm_secretariat_booking_executor_source(uuid,text,uuid), public.crm_secretariat_booking_executor_lock(uuid,text,uuid), public.crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid) to novalure_secretariat_booking_executor");
      await install.query("reset role");
      await install.query(`grant ${IDENTITY} to neondb_owner with admin false,inherit false,set true granted by current_user`);
      await install.query(`grant create on schema public to ${IDENTITY}`);
      await install.query(`set local role ${IDENTITY}`);
      const identityDefaults = await defaults();
      await install.query("alter default privileges in schema public grant execute on functions to novalure_secretariat_booking_executor");
      await install.query(await sql("owner_decision_identity"));
      await install.query("alter default privileges in schema public revoke execute on functions from novalure_secretariat_booking_executor");
      assert.deepEqual(await defaults(),identityDefaults,"Identity-owner default ACL must be restored exactly");
      assert.equal((await install.query("select has_function_privilege('novalure_secretariat_booking_executor','public.crm_secretariat_booking_decide(uuid,uuid,text)'::regprocedure,'EXECUTE') as allowed")).rows[0].allowed,false);
      await install.query("grant execute on function public.crm_secretariat_booking_decide(uuid,uuid,text) to novalure_app");
      await install.query("reset role");
      await install.query(`revoke create on schema public from ${IDENTITY},${META}`);
      await install.query(`revoke ${IDENTITY} from neondb_owner granted by current_user`);
      await install.query(`revoke ${META} from neondb_owner granted by current_user`);
      await install.query("commit");
      testLeases = true;
    } catch (error) { await install.query("rollback"); throw error; } finally { install.release(); }

    const email = `synthetic-${randomUUID()}@example.invalid`, expiresAt = new Date(Date.now() + 900_000).toISOString();
    const snapshot: StudioEnquirySnapshot = { schemaVersion: "studio-enquiry-snapshot-v1", conversationId: randomUUID(),
      confirmedAt: new Date().toISOString(), consent: { privacy: true, policyVersion: "studio-enquiry-2026-10-19" }, files: [], websites: [],
      syntheticTest: true, brief: { values: { goals: "SYNTHETIC local test", email, contactMethod: "email" },
        summary: "SYNTHETIC original", openQuestions: [] } };
    const original = parseStudioEnquiryRequest({ version: "studio-enquiry-v1", action: "reserve", operationId: randomUUID(), revision: 1,
      payloadHash: studioEnquiryHash(JSON.stringify(snapshot)), snapshot });
    const source = await f.delegateStudio({ ownerTest: { operationId: original.operationId, revision: original.revision,
      payloadHash: original.payloadHash, expiresAt } });
    assert.ok(source.sourceGrantId);
    assert.equal((await executeStudioEnquiry(original)).status, "reserved");
    const final = { ...original, action: "finalize" as const }, rawBody = JSON.stringify(final), timestamp = String(Math.floor(Date.now() / 1000));
    const ownerProof = timestamp + "." + createHmac("sha256", secret).update("novalure-studio-synthetic-test-v1." + timestamp + "." + original.operationId + "." + email).digest("base64url");
    const headers = { "content-type": "application/json", "idempotency-key": original.operationId, "x-novalure-timestamp": timestamp,
      "x-novalure-signature": buildStudioEnquirySignature(rawBody, timestamp, secret), "x-studio-origin": studioEnquiryStudioOrigin,
      "x-studio-project-id": studioEnquiryStudioProject, "x-studio-synthetic-test-proof": ownerProof };
    const env = { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_ID: studioEnquiryProject,
      VERCEL_URL: new URL(f.receiver.origin).hostname, VERCEL_DEPLOYMENT_ID: f.receiver.deploymentId,
      VERCEL_GIT_COMMIT_SHA: f.receiver.revision, NODE_ENV: "production" as const, STUDIO_PUBLIC_ENQUIRY_RELEASE_SHA: f.receiver.revision,
      STUDIO_PUBLIC_ENQUIRY_ENABLED: "1", STUDIO_PUBLIC_ENQUIRY_APPROVAL_ID: "SYNTHETIC isolated intake",
      STUDIO_PUBLIC_ENQUIRY_CRM_PROJECT_ID: studioEnquiryProject, STUDIO_PUBLIC_ENQUIRY_CRM_ORIGIN: studioEnquiryProductionOrigin,
      STUDIO_PUBLIC_ENQUIRY_STUDIO_PROJECT_ID: studioEnquiryStudioProject, STUDIO_PUBLIC_ENQUIRY_STUDIO_ORIGIN: studioEnquiryStudioOrigin,
      STUDIO_ENQUIRY_SIGNING_SECRET: secret, NOVALURE_STUDIO_SYNTHETIC_TEST_EMAIL: email };
    const ownerContext = verifyStudioOwnerTestRequest({ request: new Request(studioEnquiryProductionOrigin + "/api/public/website-sales/enquiry",
      { method: "POST", headers, body: rawBody }), rawBody, payload: final, env });
    assert.ok(ownerContext);
    assert.equal((await executeStudioEnquiry(final, { ownerTestContext: ownerContext })).status, "transmitted");
    const receipt = (await f.db.admin.query(`select t.lead_id,t.submission_id,l.contact_id,
      to_char(t.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as accepted_at
      from studio_enquiry_transfers t join leads l on l.id=t.lead_id and l.workspace_id=t.workspace_id where t.operation_id=$1`, [original.operationId])).rows[0];
    assert.ok(receipt?.contact_id);

    const organizer = f.operator.userId, connection = randomUUID(), publication = randomUUID(), assignment = randomUUID();
    const organizerRow = (await f.db.admin.query("select name from workspace_users where id=$1 and workspace_id=$2", [organizer, f.workspaceId])).rows[0];
    assert.equal(typeof organizerRow?.name, "string");
    await f.db.admin.query("insert into booking_calendar_connections(id,workspace_id,user_id,provider,status,account_id,write_calendar_id) values($1,$2,$3,'microsoft','connected','synthetic-account','synthetic-calendar')", [connection, f.workspaceId, organizer]);
    await f.db.admin.query("insert into booking_publications(id,workspace_id,owner_id,public_id,config) values($1,$2,$3,$4,$5::jsonb)", [publication, f.workspaceId, organizer, `synthetic-${randomUUID()}`,JSON.stringify({title:"Synthetischer Termin"})]);
    await f.db.admin.query("insert into booking_publication_assignments(id,workspace_id,publication_id,organizer_id,kind,provider) values($1,$2,$3,$4,'teams','microsoft')", [assignment, f.workspaceId, publication, organizer]);
    const grantId = randomUUID(), decisionId = randomUUID(), key = generateKeyPairSync("ed25519");
    const keyBytes = key.publicKey.export({ format: "der", type: "spki" });
    const now = Date.now(), notBefore = new Date(now - 1000).toISOString(), grantExpires = new Date(now + 600_000).toISOString();
    const start = new Date(now + 86400000).toISOString(), end = new Date(now + 88200000).toISOString();
    const decision = { contractVersion: "crm-secretariat-booking-test-decision-v2", mode: "test", grantId, decisionId,
      principalId: f.principalId, delegationKeyDigest: createHash("sha256").update(keyBytes).digest("hex"),
      ownerUserId: f.studioOwner.userId, ownerIdentityId: f.studioOwner.authIdentityId!, ownerSessionId: f.studioOwner.authSessionId!, ownerPreparedAt: new Date().toISOString(),
      workspaceId: f.workspaceId, projectId: f.studio.projectId, actorUserId: f.studioActor.id, sourceGrantId: source.sourceGrantId,
      originalOperationId: original.operationId, originalRevision: original.revision, originalPayloadHash: original.payloadHash,
      originalLeadId: receipt.lead_id, originalSubmissionId: receipt.submission_id, originalContactId: receipt.contact_id, originalAcceptedAt: receipt.accepted_at,
      targetContactId: receipt.contact_id, organizerId: organizer, publicationId: publication, publicationRevision: 1, appointmentTypeId: assignment,
      connectionId: connection, connectionRevision: 1, calendarId: "synthetic-calendar", appointmentKind: "teams",eventTitle:"Synthetischer Termin",
      organizerName:organizerRow.name.trim(),testRecipientDigest:createHash("sha256").update(email.trim().toLowerCase(),"utf8").digest("hex"),testConsent:true,
      selectedStart: start, selectedEnd: end, availabilityDate: start.slice(0, 10), timeZone: "UTC", consentReference: randomUUID(),
      summaryDigest: "a".repeat(64), holdKey: randomUUID(), receiverDeploymentId: f.receiver.deploymentId, receiverRevision: f.receiver.revision,
      notBefore, expiresAt: grantExpires };
    await f.asMetadataOwner(async c => { await c.query(`insert into crm_secretariat_booking_pilot_grants(id,principal_id,delegation_public_key,source_grant_id,
      workspace_id,project_id,actor_user_id,original_operation_id,original_revision,original_payload_hash,original_lead_id,original_submission_id,original_contact_id,original_accepted_at,
      target_contact_id,organizer_id,publication_id,publication_revision,appointment_type_id,connection_id,connection_revision,calendar_id,appointment_kind,event_title,test_recipient_digest,selected_start,selected_end,
      availability_date,time_zone,decision_id,consent_reference,summary_digest,hold_key,receiver_deployment_id,receiver_revision,authority_reference,not_before,expires_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,1,$18,$19,$20,$21,$22,'Synthetischer Termin',$35,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,'SYNTHETIC isolated fixture',$33,$34)`,
    [grantId,f.principalId,keyBytes.toString("base64url"),source.sourceGrantId,f.workspaceId,f.studio.projectId,f.studioActor.id,original.operationId,original.revision,original.payloadHash,
      receipt.lead_id,receipt.submission_id,receipt.contact_id,receipt.accepted_at,receipt.contact_id,organizer,publication,assignment,connection,1,"synthetic-calendar","teams",start,end,
      decision.availabilityDate,"UTC",decisionId,decision.consentReference,decision.summaryDigest,decision.holdKey,f.receiver.deploymentId,f.receiver.revision,notBefore,grantExpires,decision.testRecipientDigest]); });

    const runtime = await f.runtimePool.connect();
    const settings = (await runtime.query("select current_setting('neon.project_id') as project,current_setting('neon.branch_id') as branch")).rows[0];
    if (![settings.project,settings.branch].every(value => typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value))) throw new Error("ISOLATED_TEST_CONTEXT_INVALID");
    executorPool = new LocalSalesPool({ host:"127.0.0.1",port:f.db.port,database:"neondb",user:"novalure_secretariat_booking_executor",max:2,
      options:`-c neon.project_id=${settings.project} -c neon.branch_id=${settings.branch}` });
    const executor = await executorPool.connect();
    const configure = async (actor: string, workspace = f.workspaceId) => runtime.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)", [workspace, actor]);
    const configureExecutor = async (actor: string, workspace = f.workspaceId) => executor.query("select set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true)", [workspace, actor]);
    const cloneGrant = async (project: string, expires = grantExpires) => {
      const id = randomUUID(), decisionId = randomUUID(), publicKey = generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"});
      await f.asMetadataOwner(async c => c.query(`insert into crm_secretariat_booking_pilot_grants(id,principal_id,delegation_public_key,source_grant_id,
        workspace_id,project_id,actor_user_id,original_operation_id,original_revision,original_payload_hash,original_lead_id,original_submission_id,original_contact_id,original_accepted_at,
        target_contact_id,organizer_id,publication_id,publication_revision,appointment_type_id,connection_id,connection_revision,calendar_id,appointment_kind,event_title,test_recipient_digest,selected_start,selected_end,
        availability_date,time_zone,decision_id,consent_reference,summary_digest,hold_key,receiver_deployment_id,receiver_revision,authority_reference,not_before,expires_at)
        select $2,principal_id,$3,source_grant_id,workspace_id,$4,actor_user_id,original_operation_id,original_revision,original_payload_hash,original_lead_id,original_submission_id,
        original_contact_id,original_accepted_at,target_contact_id,organizer_id,publication_id,publication_revision,appointment_type_id,connection_id,connection_revision,calendar_id,appointment_kind,event_title,test_recipient_digest,
        selected_start,selected_end,availability_date,time_zone,$5,consent_reference,summary_digest,hold_key,receiver_deployment_id,receiver_revision,authority_reference,not_before,$6
        from crm_secretariat_booking_pilot_grants where id=$1`, [grantId,id,publicKey.toString("base64url"),project,decisionId,expires]));
      return {...decision,grantId:id,decisionId,projectId:project,expiresAt:expires,
        delegationKeyDigest:createHash("sha256").update(publicKey).digest("hex")};
    };
    const waitForSourceLock = async (pid: number) => {
      for (let attempt=0;attempt<120;attempt++) {
        if ((await f.db.admin.query("select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1",[pid])).rows[0]?.waiting) return;
        await new Promise(resolve => setTimeout(resolve,25));
      }
      throw new Error("Synthetic source lock was not reached");
    };
    try {
      await t.test("current synthetic Owner/MFA records the matching decision", async () => {
        await runtime.query("begin"); await configure(organizer);
        const row = (await runtime.query("select crm_secretariat_booking_decide($1,$2,$3) as digest", [grantId,decision.ownerSessionId,secretariatTestDecisionBytes(decision).toString("utf8")])).rows[0];
        assert.equal(row.digest, digestSecretariatTestDecision(decision)); await runtime.query("commit");
      });
      await t.test("same-project transport consumes a nonce only once", async () => {
        await runtime.query("begin"); await configure(f.studioActor.id);
        const digest = digestSecretariatTestDecision(decision), nonce = randomUUID(), expires = Math.floor(Date.now()/1000)+60;
        assert.equal((await runtime.query("select crm_secretariat_booking_lock_transport($1,$2) as key", [grantId,digest])).rows[0].key, keyBytes.toString("base64url"));
        const query = "select crm_secretariat_booking_consume_nonce($1,$2,$3,$4,$5) as accepted";
        assert.equal((await runtime.query(query,[grantId,digest,"b".repeat(64),nonce,expires])).rows[0].accepted,true);
        assert.equal((await runtime.query(query,[grantId,digest,"b".repeat(64),nonce,expires])).rows[0].accepted,false);
        assert.equal((await runtime.query(query,[grantId,digest,"c".repeat(64),nonce,expires])).rows[0].accepted,false);
        assert.equal((await runtime.query(query,[grantId,digest,"b".repeat(64),randomUUID(),Math.floor(Date.now()/1000)-1])).rows[0].accepted,false);
        await runtime.query("commit");
      });
      await t.test("dedicated test login resolves the synthetic principal and permitted Source", async () => {
        const claims = await f.asMetadataOwner(async c => (await c.query("select issuer,audience,project_id,owner_id,subject,workspace_id,environment from crm_studio_service_principals where id=$1",[f.principalId])).rows[0]);
        await executor.query("begin");
        const found = (await executor.query("select * from crm_secretariat_booking_executor_principal($1,$2,$3,$4,$5,$6,$7)",
          [claims.issuer,claims.audience,claims.project_id,claims.owner_id,claims.subject,claims.workspace_id,claims.environment])).rows;
        assert.deepEqual(found,[{principal_id:f.principalId,workspace_id:f.workspaceId,actor_user_id:f.studioActor.id}]);
        await configureExecutor(found[0].actor_user_id,found[0].workspace_id);
        const digest = digestSecretariatTestDecision(decision), nonce = randomUUID(), expires = Math.floor(Date.now()/1000)+60;
        assert.equal((await executor.query("select crm_secretariat_booking_executor_source($1,$2,$3) as allowed",[grantId,digest,f.principalId])).rows[0].allowed,true);
        assert.equal((await executor.query("select crm_secretariat_booking_executor_source($1,$2,$3) as allowed",[grantId,digest,randomUUID()])).rows[0].allowed,false);
        assert.equal((await executor.query("select crm_secretariat_booking_executor_lock($1,$2,$3) as key",[grantId,digest,f.principalId])).rows[0].key,keyBytes.toString("base64url"));
        const consume="select crm_secretariat_booking_executor_consume($1,$2,$3,$4,$5,$6) as accepted";
        assert.equal((await executor.query(consume,[grantId,digest,"d".repeat(64),nonce,expires,f.principalId])).rows[0].accepted,true);
        assert.equal((await executor.query(consume,[grantId,digest,"d".repeat(64),nonce,expires,f.principalId])).rows[0].accepted,false);
        assert.equal((await executor.query(consume,[grantId,digest,"e".repeat(64),nonce,expires,f.principalId])).rows[0].accepted,false);
        await executor.query("commit");
        await executor.query("begin"); await configureExecutor(f.studioActor.id,f.foreignWorkspaceId);
        assert.equal((await executor.query("select crm_secretariat_booking_executor_source($1,$2,$3) as allowed",[grantId,digest,f.principalId])).rows[0].allowed,false);
        await executor.query("rollback");
      });
      await t.test("null or malformed Claim action is denied", async () => {
        for (const payload of [{action:null,body:{bookingId:randomUUID(),consent:true,summary:{}}},
          {action:"confirm",body:null},{action:"confirm",body:[]}]) {
          await runtime.query("begin"); await configure(f.studioActor.id);
          await assert.rejects(runtime.query("select crm_secretariat_booking_claim_preflight($1,$2,$3,$4,$5)",
            [grantId,randomUUID(),randomUUID(),JSON.stringify(payload),"{}"]), (error: unknown) =>
              typeof error === "object" && error !== null && "code" in error && error.code === "42501");
          await runtime.query("rollback");
        }
      });
      await t.test("foreign workspace and mismatched owner are denied", async () => {
        await runtime.query("begin"); await configure(f.studioActor.id, f.foreignWorkspaceId);
        assert.equal((await runtime.query("select crm_secretariat_booking_lock_transport($1,$2) as key",[grantId,digestSecretariatTestDecision(decision)])).rows[0].key,null);
        await runtime.query("rollback");
        await runtime.query("begin"); await configure(f.studioActor.id);
        await assert.rejects(runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[grantId,decision.ownerSessionId,secretariatTestDecisionBytes(decision).toString("utf8")]), (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "42501");
        await runtime.query("rollback");
      });
      await t.test("a different project in the same workspace is denied", async () => {
        const foreign = await cloneGrant(f.projectId);
        await runtime.query("begin"); await configure(organizer);
        await assert.rejects(runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[foreign.grantId,decision.ownerSessionId,secretariatTestDecisionBytes(foreign).toString("utf8")]), (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "42501");
        await runtime.query("rollback");
        // Deliberately seed a synthetic decision row for this invalid grant to
        // ensure the Source function itself, not just missing Decision, rejects it.
        await f.asMetadataOwner(async c => c.query(`insert into crm_secretariat_booking_owner_decisions(grant_id,decision_id,decision_hash,owner_user_id,owner_identity_id,owner_session_id,owner_prepared_at)
          values($1,$2,$3,$4,$5,$6,$7)`,[foreign.grantId,foreign.decisionId,digestSecretariatTestDecision(foreign),foreign.ownerUserId,foreign.ownerIdentityId,foreign.ownerSessionId,foreign.ownerPreparedAt]));
        await executor.query("begin"); await configureExecutor(f.studioActor.id);
        assert.equal((await executor.query("select crm_secretariat_booking_executor_source($1,$2,$3) as allowed",[foreign.grantId,digestSecretariatTestDecision(foreign),f.principalId])).rows[0].allowed,false);
        await executor.query("rollback");
      });
      await t.test("stale MFA is denied before an owner decision", async () => {
        await f.db.admin.query("update auth_sessions set mfa_verified_at=clock_timestamp()-interval '16 minutes' where id=$1",[decision.ownerSessionId]);
        try {
          await runtime.query("begin"); await configure(organizer);
          await assert.rejects(runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[grantId,decision.ownerSessionId,secretariatTestDecisionBytes(decision).toString("utf8")]), (error: unknown) =>
            typeof error === "object" && error !== null && "code" in error && error.code === "42501");
          await runtime.query("rollback");
        } finally { await f.db.admin.query("update auth_sessions set mfa_verified_at=clock_timestamp() where id=$1",[decision.ownerSessionId]); }
      });
      await t.test("owner candidate expiring during a source lock does not record a decision", async () => {
        const timed = await cloneGrant(f.studio.projectId);
        timed.ownerPreparedAt = new Date(Date.now()-297_000).toISOString();
        const lock = await f.db.admin.connect();
        try {
          await lock.query("begin");
          await lock.query("select id from crm_studio_source_grants where id=$1 for update",[source.sourceGrantId]);
          await runtime.query("begin"); await configure(organizer);
          const pid = (await runtime.query("select pg_backend_pid() as pid")).rows[0].pid;
          const denied = assert.rejects(runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",
            [timed.grantId,decision.ownerSessionId,secretariatTestDecisionBytes(timed).toString("utf8")]), (error: unknown) =>
              typeof error === "object" && error !== null && "code" in error && error.code === "42501");
          await waitForSourceLock(pid);
          await new Promise(resolve => setTimeout(resolve,Math.max(0,Date.parse(timed.ownerPreparedAt)+300_100-Date.now())));
          await lock.query("commit"); await denied; await runtime.query("rollback");
          const count = await f.asMetadataOwner(async c => (await c.query("select count(*)::int as n from crm_secretariat_booking_owner_decisions where grant_id=$1",[timed.grantId])).rows[0].n);
          assert.equal(count,0);
        } finally { await lock.query("rollback"); lock.release(); }
      });
      await t.test("transport grant expiring during a source lock cannot return a key", async () => {
        const expires = new Date(Date.now()+5_000).toISOString(), timed = await cloneGrant(f.studio.projectId,expires);
        timed.ownerPreparedAt = new Date().toISOString();
        await runtime.query("begin"); await configure(organizer);
        await runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[timed.grantId,decision.ownerSessionId,secretariatTestDecisionBytes(timed).toString("utf8")]);
        await runtime.query("commit");
        const lock = await f.db.admin.connect();
        try {
          await lock.query("begin"); await lock.query("select id from crm_studio_source_grants where id=$1 for update",[source.sourceGrantId]);
          await runtime.query("begin"); await configure(f.studioActor.id);
          const pid = (await runtime.query("select pg_backend_pid() as pid")).rows[0].pid;
          const pending = runtime.query("select crm_secretariat_booking_lock_transport($1,$2) as key",[timed.grantId,digestSecretariatTestDecision(timed)]);
          await waitForSourceLock(pid);
          await new Promise(resolve => setTimeout(resolve,Math.max(0,Date.parse(expires)+100-Date.now())));
          await lock.query("commit"); assert.equal((await pending).rows[0].key,null); await runtime.query("rollback");
        } finally { await lock.query("rollback"); lock.release(); }
      });
      await t.test("dedicated executor rejects a grant expiring during the Source lock", async () => {
        const expires = new Date(Date.now()+5_000).toISOString(), timed = await cloneGrant(f.studio.projectId,expires);
        timed.ownerPreparedAt = new Date().toISOString();
        await runtime.query("begin"); await configure(organizer);
        await runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[timed.grantId,decision.ownerSessionId,secretariatTestDecisionBytes(timed).toString("utf8")]);
        await runtime.query("commit");
        const lock = await f.db.admin.connect();
        try {
          await lock.query("begin"); await lock.query("select id from crm_studio_source_grants where id=$1 for update",[source.sourceGrantId]);
          await executor.query("begin"); await configureExecutor(f.studioActor.id);
          const pid=(await executor.query("select pg_backend_pid() as pid")).rows[0].pid;
          const pending=executor.query("select crm_secretariat_booking_executor_lock($1,$2,$3) as key",[timed.grantId,digestSecretariatTestDecision(timed),f.principalId]);
          await waitForSourceLock(pid);
          await new Promise(resolve => setTimeout(resolve,Math.max(0,Date.parse(expires)+100-Date.now())));
          await lock.query("commit"); assert.equal((await pending).rows[0].key,null); await executor.query("rollback");
        } finally { await lock.query("rollback"); lock.release(); }
      });
      await t.test("revoked Source delegation cannot authorize owner decision or transport", async () => {
        const fresh = await cloneGrant(f.studio.projectId); fresh.ownerPreparedAt = new Date().toISOString();
        await f.asMetadataOwner(async c => c.query("update crm_studio_service_delegations set revoked_at=clock_timestamp() where id=$1",[source.delegationId]));
        await runtime.query("begin"); await configure(f.studioActor.id);
        assert.equal((await runtime.query("select crm_secretariat_booking_lock_transport($1,$2) as key",[grantId,digestSecretariatTestDecision(decision)])).rows[0].key,null);
        await runtime.query("rollback");
        await executor.query("begin"); await configureExecutor(f.studioActor.id);
        assert.equal((await executor.query("select crm_secretariat_booking_executor_source($1,$2,$3) as allowed",[grantId,digestSecretariatTestDecision(decision),f.principalId])).rows[0].allowed,false);
        await executor.query("rollback");
        await runtime.query("begin"); await configure(organizer);
        await assert.rejects(runtime.query("select crm_secretariat_booking_decide($1,$2,$3)",[fresh.grantId,decision.ownerSessionId,secretariatTestDecisionBytes(fresh).toString("utf8")]), (error: unknown) =>
          typeof error === "object" && error !== null && "code" in error && error.code === "42501");
        await runtime.query("rollback");
      });
    } finally { await executor.query("rollback"); executor.release(); await runtime.query("rollback"); runtime.release(); }
  } finally {
    try {
      if (testLeases) {
        await f.asRole(IDENTITY, async c => c.query("revoke execute on function public.crm_secretariat_booking_decide(uuid,uuid,text) from novalure_app"));
        await f.asMetadataOwner(async c => c.query(`revoke execute on function public.crm_secretariat_booking_record_owner_decision(uuid,text,uuid,uuid,uuid) from ${IDENTITY};
          revoke execute on function public.crm_secretariat_booking_lock_transport(uuid,text), public.crm_secretariat_booking_consume_nonce(uuid,text,text,uuid,bigint),
            public.crm_secretariat_booking_claim_preflight(uuid,uuid,uuid,text,text) from novalure_app;
          revoke execute on function public.crm_secretariat_booking_executor_principal(text,text,text,text,text,uuid,text), public.crm_secretariat_booking_executor_source(uuid,text,uuid),
            public.crm_secretariat_booking_executor_lock(uuid,text,uuid), public.crm_secretariat_booking_executor_consume(uuid,text,text,uuid,bigint,uuid) from novalure_secretariat_booking_executor`));
      }
    } finally { await executorPool?.end(); globalThis.fetch = originalFetch; for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous); await f.stop(); }
  }
});

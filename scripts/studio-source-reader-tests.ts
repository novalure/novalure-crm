import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CRM_MACHINE_AUDIENCE, CRM_MACHINE_ENVIRONMENT, CRM_MACHINE_ISSUER,
  CRM_MACHINE_OWNER_ID, CRM_MACHINE_PROJECT_ID, CRM_MACHINE_SUBJECT,
  type CrmMachineAuthOptions,
} from "../src/lib/crm-machine-auth";
import { studioEnquiryCrmProject, studioEnquiryProject } from "../src/lib/studio-enquiry-contract";
import {
  isStudioOwnerTestProof, isStudioOwnerTestSubject, parseStudioSourceInput,
  assertStudioAcceptedTransfer, readStudioSource, studioSourcePath, type StudioOwnerTestProof, type StudioOwnerTestSubject,
} from "../src/lib/studio-source-reader";
import { websiteSalesFormId, websiteSalesWorkspaceId } from "../src/lib/website-sales-ingestion";
import type { TenantTransaction } from "../src/lib/crm-command";

test("Studio qualification cannot omit its accepted timestamp before reaching SQL", async () => {
  const tx = { queryOne: async () => { throw new Error("SQL must not be reached"); } } as unknown as TenantTransaction;
  await assert.rejects(assertStudioAcceptedTransfer(tx, {
    workspaceId: websiteSalesWorkspaceId, crmProjectId: studioEnquiryCrmProject,
    operationId: "11111111-1111-4111-8111-111111111111", revision: 1, payloadHash: "a".repeat(64),
    leadId: "22222222-2222-4222-8222-222222222222", submissionId: "33333333-3333-4333-8333-333333333333",
  }, { workloadId: "44444444-4444-4444-8444-444444444444", sourceGrantId: "55555555-5555-4555-8555-555555555555" }),
  { code: "STUDIO_SOURCE_TRANSFER_UNCONFIRMED" });
});

// Pure format and early HTTP-denial tests only. OIDC verification is injected,
// and the pool below cannot open a connection. These cases do not attest SQL,
// RLS, a real workload/source grant, persisted owner proof, or live authority.
const now = new Date("2026-12-03T12:00:00.000Z"), nowMs = now.valueOf();
const subject: StudioOwnerTestSubject = {
  operationId: "11111111-1111-4111-8111-111111111111", revision: 1,
  payloadHash: "a".repeat(64), workspaceId: websiteSalesWorkspaceId,
  crmProjectId: studioEnquiryCrmProject, formId: websiteSalesFormId,
  leadId: "22222222-2222-4222-8222-222222222222",
  submissionId: "33333333-3333-4333-8333-333333333333",
  acceptedAt: "2026-01-01T00:00:00.000Z",
  sourceGrantId: "44444444-4444-4444-8444-444444444444",
};
const proofId = "55555555-5555-4555-8555-555555555555";
const proof: StudioOwnerTestProof = {
  ...subject, proofId, status: "VERIFIED_ACTIVE",
  authorityReference: `studio-owner-test-v1:${proofId}`,
  verifiedAtMs: nowMs - 1_000, expiresAtMs: nowMs + 60_000,
};
const foreignId = "66666666-6666-4666-8666-666666666666";

test("Studio SOURCE accepts only the exact ten-field owner-test subject", () => {
  assert.equal(isStudioOwnerTestSubject(subject), true);
  assert.equal(Object.keys(subject).length, 10);
  assert.equal(isStudioOwnerTestSubject({ ...subject, syntheticTest: true }), false);
  for (const field of Object.keys(subject)) {
    const missing: Record<string, unknown> = { ...subject };
    delete missing[field];
    assert.equal(isStudioOwnerTestSubject(missing), false, `missing ${field}`);
  }
  for (const value of [null, [], "subject", 1]) assert.equal(isStudioOwnerTestSubject(value), false);
});

test("Studio owner-test subject binds fixed tenant/project/form and canonical receipt values", () => {
  const invalid: Record<string, unknown>[] = [
    { workspaceId: foreignId }, { crmProjectId: foreignId }, { formId: foreignId },
    { operationId: "not-a-uuid" }, { leadId: "" }, { submissionId: "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF" },
    { sourceGrantId: "not-a-grant" }, { payloadHash: "A".repeat(64) }, { payloadHash: "a".repeat(63) },
    { revision: 0 }, { revision: -1 }, { revision: 1.5 }, { revision: "1" },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { acceptedAt: "2026-01-01T00:00:00Z" }, { acceptedAt: "2026-01-01T01:00:00.000+01:00" },
    { acceptedAt: "2026-02-30T00:00:00.000Z" }, { acceptedAt: "2026-01-01T00:00:00.000001Z" },
  ];
  for (const change of invalid) {
    assert.equal(isStudioOwnerTestSubject({ ...subject, ...change }), false, JSON.stringify(change));
  }
});

test("Studio owner-test proof has exactly five additional fields and active current authorization", () => {
  assert.equal(Object.keys(proof).length, 15);
  // An old accepted receipt remains eligible only through its current source /
  // owner proof; the former intake-HMAC timestamp is not the response lifetime.
  assert.ok(nowMs - Date.parse(subject.acceptedAt) > 300_000);
  assert.equal(isStudioOwnerTestProof(proof, subject, nowMs), true);
  assert.equal(isStudioOwnerTestProof({ ...proof, extra: true }, subject, nowMs), false);
  for (const field of ["proofId", "status", "authorityReference", "verifiedAtMs", "expiresAtMs"]) {
    const missing: Record<string, unknown> = { ...proof };
    delete missing[field];
    assert.equal(isStudioOwnerTestProof(missing, subject, nowMs), false, `missing ${field}`);
  }
  for (const value of [null, [], "proof"]) assert.equal(isStudioOwnerTestProof(value, subject, nowMs), false);
});

test("Studio owner-test proof cannot authorize another original receipt or source grant", () => {
  const changed: Record<keyof StudioOwnerTestSubject, unknown> = {
    operationId: foreignId, revision: 2, payloadHash: "b".repeat(64), workspaceId: foreignId,
    crmProjectId: foreignId, formId: foreignId, leadId: foreignId, submissionId: foreignId,
    acceptedAt: "2026-01-01T00:00:00.001Z", sourceGrantId: foreignId,
  };
  for (const [field, value] of Object.entries(changed)) {
    assert.equal(isStudioOwnerTestProof({ ...proof, [field]: value }, subject, nowMs), false, field);
  }
});

test("Studio owner-test proof rejects revoked, stale, future and malformed authorization", () => {
  const invalid: Record<string, unknown>[] = [
    { status: "REVOKED" }, { status: "VERIFIED" }, { status: "VERIFIED_ACTIVE", revokedAtMs: nowMs },
    { proofId: "not-a-uuid" }, { proofId: foreignId },
    { authorityReference: "owner-approved" }, { authorityReference: `studio-owner-test-v1:${foreignId}` },
    { verifiedAtMs: Date.parse(subject.acceptedAt) - 1 }, { verifiedAtMs: nowMs + 1 },
    { verifiedAtMs: nowMs - 0.5 }, { verifiedAtMs: String(nowMs) },
    { expiresAtMs: nowMs }, { expiresAtMs: nowMs - 1 }, { expiresAtMs: nowMs + 0.5 },
    { expiresAtMs: String(nowMs + 60_000) }, { expiresAtMs: Number.POSITIVE_INFINITY },
  ];
  for (const change of invalid) {
    assert.equal(isStudioOwnerTestProof({ ...proof, ...change }, subject, nowMs), false, JSON.stringify(change));
  }
});

test("Studio SOURCE page request is bounded and cannot accept caller scope or admission flags", () => {
  const cursor = `12.${"b".repeat(64)}`;
  assert.deepEqual(parseStudioSourceInput({ cursor: null, limit: 1 }), { cursor: null, limit: 1 });
  assert.deepEqual(parseStudioSourceInput({ cursor, limit: 25 }), { cursor, limit: 25 });
  const invalid: unknown[] = [
    null, [], {}, { cursor: null }, { limit: 1 },
    ...[0, 26, -1, 1.5, "1", Number.POSITIVE_INFINITY].map(limit => ({ cursor: null, limit })),
    ...["", `01.${"b".repeat(64)}`, `-1.${"b".repeat(64)}`, `1.${"B".repeat(64)}`, 1]
      .map(value => ({ cursor: value, limit: 1 })),
    { cursor: null, limit: 1, workspaceId: subject.workspaceId },
    { cursor: null, limit: 1, syntheticTest: true },
    { cursor: null, limit: 1, ownerAcceptance: proof },
  ];
  for (const value of invalid) assert.equal(parseStudioSourceInput(value), null, JSON.stringify(value));
});

test("Studio SOURCE proof lookup accepts only the original exact subject without caller proof", () => {
  const input = { operation: "owner_test_proof", subject };
  assert.deepEqual(parseStudioSourceInput(input), input);
  assert.equal(parseStudioSourceInput({ ...input, proof }), null);
  assert.equal(parseStudioSourceInput({ ...input, cursor: null, limit: 1 }), null);
  assert.equal(parseStudioSourceInput({ ...input, operation: "owner_accept" }), null);
  assert.equal(parseStudioSourceInput({ ...input, subject: { ...subject, payloadHash: "" } }), null);
  assert.deepEqual(input, { operation: "owner_test_proof", subject }, "lookup parsing does not rewrite the original");
});

const host = "novalure-unitproof-novalure.vercel.app";
const sourceCredential = Buffer.alloc(32, 7).toString("base64url");
const fakeToken = `eyJ${"a".repeat(20)}.${"b".repeat(24)}.${"c".repeat(24)}`;
type ReaderOptions = NonNullable<Parameters<typeof readStudioSource>[1]>;
type ReaderPool = NonNullable<ReaderOptions["pool"]>;
type VerificationResult = Awaited<ReturnType<NonNullable<CrmMachineAuthOptions["verifier"]>>>;

function runtime(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test", CRM_STUDIO_SOURCE_ENABLED: "1", CRM_MACHINE_AUTH_ENABLED: "1",
    VERCEL: "1", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production",
    VERCEL_PROJECT_ID: studioEnquiryProject, VERCEL_URL: host,
    VERCEL_DEPLOYMENT_ID: "dpl_SyntheticOwnerTest", VERCEL_GIT_COMMIT_SHA: "f".repeat(40),
  };
}

function mockedVerification(): VerificationResult {
  const seconds = Math.floor(nowMs / 1000);
  return {
    payload: {
      aud: CRM_MACHINE_AUDIENCE, environment: CRM_MACHINE_ENVIRONMENT,
      exp: seconds + 60, iat: seconds - 1, nbf: seconds - 1, iss: CRM_MACHINE_ISSUER,
      jti: "77777777-7777-4777-8777-777777777777", owner_id: CRM_MACHINE_OWNER_ID,
      project_id: CRM_MACHINE_PROJECT_ID, sub: CRM_MACHINE_SUBJECT,
    },
    protectedHeader: { alg: "RS256", typ: "JWT", kid: "synthetic-unit-verifier" },
  } as VerificationResult;
}

function harness(rejectVerification = false) {
  const calls = { verification: 0, database: 0 };
  const options: ReaderOptions = {
    env: runtime(), now,
    verifier: async () => {
      calls.verification++;
      if (rejectVerification) throw new Error("SYNTHETIC_VERIFICATION_DENIED");
      return mockedVerification();
    },
    pool: { async connect() { calls.database++; throw new Error("UNIT_DATABASE_ACCESS_FORBIDDEN"); } } as unknown as ReaderPool,
  };
  return { calls, options };
}

function request({ url = `https://${host}${studioSourcePath}`, method = "POST", body = JSON.stringify({ cursor: null, limit: 1 }),
  headerChanges = {} }: { url?: string; method?: string; body?: string; headerChanges?: Record<string, string | null> } = {}) {
  const requestHeaders = new Headers({
    authorization: `Bearer ${fakeToken}`, "content-type": "application/json", "x-evelyn-studio-source": sourceCredential,
  });
  for (const [key, value] of Object.entries(headerChanges)) {
    if (value === null) requestHeaders.delete(key); else requestHeaders.set(key, value);
  }
  return new Request(url, { method, headers: requestHeaders, ...(method === "GET" ? {} : { body }) });
}

async function assertResponse(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { code });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
}

test("Studio SOURCE is off by default before identity or database access", async () => {
  for (const flag of [undefined, "0", "true"]) {
    const h = harness();
    h.options.env!.CRM_STUDIO_SOURCE_ENABLED = flag;
    await assertResponse(await readStudioSource(request(), h.options), 503, "STUDIO_SOURCE_DISABLED");
    assert.deepEqual(h.calls, { verification: 0, database: 0 });
  }
});

test("Studio SOURCE rejects browser/session requests and any other URL before verification", async () => {
  const cases: Parameters<typeof request>[0][] = [
    { headerChanges: { cookie: "synthetic-session=not-authority" } }, { headerChanges: { cookie: "" } },
    { headerChanges: { origin: `https://${host}` } }, { headerChanges: { origin: "null" } },
    { method: "GET" }, { url: `https://${host}${studioSourcePath}?cursor=0` },
    { url: `https://${host}${studioSourcePath}#source` }, { url: `https://${host}/api/other` },
    { url: `http://${host}${studioSourcePath}` }, { url: `https://${host}:444${studioSourcePath}` },
    { url: `https://novalure-other-novalure.vercel.app${studioSourcePath}` },
    { url: `https://www.novalure-crm.app${studioSourcePath}` },
  ];
  for (const change of cases) {
    const h = harness();
    await assertResponse(await readStudioSource(request(change), h.options), 403, "STUDIO_SOURCE_DENIED");
    assert.deepEqual(h.calls, { verification: 0, database: 0 }, JSON.stringify(change));
  }
});

test("Studio SOURCE requires actual immutable production receiver metadata", async () => {
  const invalid: Partial<NodeJS.ProcessEnv>[] = [
    { VERCEL: undefined }, { VERCEL_ENV: "preview" }, { VERCEL_TARGET_ENV: "preview" },
    { VERCEL_PROJECT_ID: "prj_SyntheticOther" }, { VERCEL_URL: undefined },
    { VERCEL_URL: "novalure-feature-novalure.vercel.app" },
    { VERCEL_DEPLOYMENT_ID: undefined }, { VERCEL_DEPLOYMENT_ID: "not-a-deployment" },
    { VERCEL_GIT_COMMIT_SHA: undefined }, { VERCEL_GIT_COMMIT_SHA: "f".repeat(39) },
  ];
  for (const change of invalid) {
    const h = harness();
    Object.assign(h.options.env!, change);
    await assertResponse(await readStudioSource(request(), h.options), 403, "STUDIO_SOURCE_DENIED");
    assert.deepEqual(h.calls, { verification: 0, database: 0 }, JSON.stringify(change));
  }
});

test("Studio SOURCE rejects absent or noncanonical machine credentials before verification", async () => {
  const invalid: Record<string, string | null>[] = [
    { authorization: null }, { authorization: "Bearer not-a-token" },
    { "x-evelyn-studio-source": null }, { "x-evelyn-studio-source": "a".repeat(42) },
    { "x-evelyn-studio-source": `${sourceCredential}=` },
    // Same decoded bytes, different padding bits: the exact credential wire is required.
    { "x-evelyn-studio-source": `${sourceCredential.slice(0, -1)}d` },
  ];
  for (const headerChanges of invalid) {
    const h = harness();
    await assertResponse(await readStudioSource(request({ headerChanges }), h.options), 403, "STUDIO_SOURCE_DENIED");
    assert.deepEqual(h.calls, { verification: 0, database: 0 });
  }
});

test("Studio SOURCE propagates machine verifier denial without touching a database", async () => {
  const h = harness(true);
  await assertResponse(await readStudioSource(request(), h.options), 401, "STUDIO_SOURCE_DENIED");
  assert.deepEqual(h.calls, { verification: 1, database: 0 });
});

test("Studio SOURCE with mocked verified identity rejects malformed wire bodies before any SQL", async () => {
  const invalid: NonNullable<Parameters<typeof request>[0]>[] = [
    { body: "{" }, { body: "[]" }, { body: JSON.stringify({ cursor: null, limit: 26 }) },
    { body: JSON.stringify({ cursor: null, limit: 1, workspaceId: subject.workspaceId }) },
    { body: JSON.stringify({ operation: "owner_test_proof", subject: { ...subject, revision: 0 } }) },
    { body: JSON.stringify({ operation: "owner_test_proof", subject, proof }) },
    { body: "x".repeat(2049) }, { headerChanges: { "content-type": "text/plain" } },
  ];
  for (const change of invalid) {
    const h = harness();
    await assertResponse(await readStudioSource(request(change), h.options), 400, "STUDIO_SOURCE_INVALID_REQUEST");
    assert.deepEqual(h.calls, { verification: 1, database: 0 });
  }
});

import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { after, before, beforeEach, mock, test } from "node:test";
import { pathToFileURL } from "node:url";
import { consentVersion, type CallbackRequest } from "../src/lib/developer-callback/contract";

// Exercise the real handlers, signature and cron authorization checks, and worker.
// Only storage and telephony are replaced. No credentials or live URLs are needed.
const moduleUrl = (file: string) => pathToFileURL(resolve(file)).href;
const intakeUrl = "https://crm.example.invalid/api/integrations/developer-callback";
const cronUrl = "https://crm.example.invalid/api/cron/developer-callbacks";
const now = Date.parse("2026-12-29T10:00:15Z");
const clientHash = "a".repeat(64);
const contact = {
  submissionId: randomUUID(), language: "es", name: "Synthetic", email: "example@example.invalid",
  phone: "+353890110123", company: "Example", role: "developer", inquiry: "Proyecto de prueba",
  services: ["project_presentation"], contactMethod: "ai", callbackWindow: "next",
  aiCallbackConsent: true, consentVersion,
};
const env = {
  NODE_ENV: "test" as const,
  VERCEL_ENV: "production", NOVALURE_CALLBACK_SECRET: randomUUID(), CRON_SECRET: randomUUID(),
  NOVALURE_AI_CALLBACK_ENABLED: "true", CRM_CALLBACK_DAILY_LIMIT: "5", CRM_CALLBACK_MAX_COST_CENTS: "600",
};
const previous = process.env;
class CallbackConflictError extends Error {}
const events: string[] = [];
let clock = now;
let ready = true, limited = false, fault = "", queued: CallbackRequest | undefined;
let rateInput: unknown;

mock.module(moduleUrl("src/lib/db/public-submission-abuse-repository.ts"), { namedExports: {
  consumePublicSubmissionRateLimits: async (input: unknown) => {
    events.push("rate");
    rateInput = input;
    if (fault === "rate") throw Error("private counter error");
    return { allowed: !limited };
  },
} });
mock.module(moduleUrl("src/lib/developer-callback/repository.ts"), { namedExports: {
  CallbackConflictError,
  enqueueCallback: async (value: CallbackRequest) => {
    events.push("enqueue");
    if (fault === "conflict") throw new CallbackConflictError("private conflict");
    if (fault === "write") throw Error("private database error");
    const replayed = Boolean(queued);
    queued = value;
    return { replayed };
  },
  pendingCallbackCalls: async () => {
    events.push("pending");
    if (fault === "read") throw Error("private database error");
    return [];
  },
  claimCallback: async () => {
    events.push("claim");
    const request = queued;
    if (!request || request.contactMethod !== "ai" || Date.parse(request.scheduledAt) > clock) return null;
    queued = undefined;
    return { submissionId: request.submissionId, request };
  },
  recordCallbackCall: async () => { events.push("record"); },
  completeCallback: async () => { events.push("close"); },
} });
mock.module(moduleUrl("src/lib/developer-callback/vapi.ts"), { namedExports: {
  vapiConfigured: () => ready,
  startVapiCall: async () => {
    events.push("dispatch");
    if (fault === "dispatch") throw Error("private provider error");
    return randomUUID();
  },
  pollVapiCall: async () => { throw Error("unexpected provider read"); },
} });
let intake: typeof import("../src/app/api/integrations/developer-callback/route");
let cron: typeof import("../src/app/api/cron/developer-callbacks/route");
before(async () => {
  process.env = { ...env };
  mock.method(Date, "now", () => clock);
  mock.method(globalThis, "fetch", async () => { events.push("network"); throw Error("HTTP blocked"); });
  intake = await import("../src/app/api/integrations/developer-callback/route");
  cron = await import("../src/app/api/cron/developer-callbacks/route");
});
beforeEach(() => {
  process.env = { ...env };
  clock = now;
  events.length = 0;
  ready = true;
  limited = false;
  fault = "";
  queued = undefined;
  rateInput = undefined;
});
after(() => { process.env = previous; mock.restoreAll(); });

function payload(changes: object = {}) {
  return JSON.stringify({ source: "novalure.eu", clientHash, contact: { ...contact, ...changes } });
}
function signed(raw = payload(), timestamp = now, signedContent = raw) {
  const signature = createHmac("sha256", env.NOVALURE_CALLBACK_SECRET)
    .update(`callback-v1.${timestamp}.${signedContent}`).digest("hex");
  return new Request(intakeUrl, {
    method: "POST", body: raw,
    headers: { "content-type": "application/json", "x-novalure-timestamp": String(timestamp), "x-novalure-signature": signature },
  });
}
async function submit(request: Request, status: number) {
  const response = await intake.POST(request);
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { accepted: status === 202 });
}
function cronRequest(authorization = "Bearer " + env.CRON_SECRET, method = "GET", suffix = "") {
  return new Request(cronUrl + suffix, { method, headers: authorization ? { authorization } : {} });
}
async function run(request: Request, status: number, body: object) {
  const response = await cron.GET(request);
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), body);
}

test("intake rejects previews, unsupported media, oversized bodies and malformed UTF-8 before storage", async () => {
  process.env.VERCEL_ENV = "preview";
  await submit(signed(), 404);
  process.env.VERCEL_ENV = "production";
  const form = signed();
  form.headers.set("content-type", "text/plain");
  await submit(form, 415);
  const inflated = signed();
  inflated.headers.set("content-length", "16385");
  await submit(inflated, 413);
  const oversized = signed("ñ".repeat(8193));
  oversized.headers.set("content-length", "1");
  await submit(oversized, 413);
  const options = { method: "POST", headers: { "content-type": "application/json" } };
  await submit(new Request(intakeUrl, options), 400);
  await submit(new Request(intakeUrl, { ...options, body: new Uint8Array([0xc3, 0x28]) }), 400);
  assert.deepEqual(events, []);
});

test("only recent website signatures over the exact request are accepted", async () => {
  const unsigned = signed();
  unsigned.headers.delete("x-novalure-signature");
  await submit(unsigned, 401);
  await submit(signed(payload(), now - 300_001), 401);
  await submit(signed(payload(), now + 300_001), 401);
  await submit(signed(payload() + " ", now, payload()), 401);
  process.env.NOVALURE_CALLBACK_SECRET = env.CRON_SECRET;
  await submit(signed(), 401);
  delete process.env.NOVALURE_CALLBACK_SECRET;
  await submit(signed(), 401);
  assert.deepEqual(events, []);
});

test("each form role can request a call with any valid service selection and separate consent", async () => {
  for (const role of ["developer", "agent", "other", ""]) {
    for (const service of ["project_presentation", "campaigns", "qualification_handover", "full_journey", "other", "unsure"]) {
      const request = { submissionId: randomUUID(), role, services: [service] };
      await submit(signed(payload({ ...request, aiCallbackConsent: false })), 400);
      await submit(signed(payload(request)), 202);
      assert.equal(queued?.submissionId, request.submissionId);
      assert.equal(queued?.role, role);
      assert.deepEqual(queued?.services, [service]);
    }
  }
  assert.equal(events.filter(event => event === "enqueue").length, 24);
  assert.equal(events.includes("dispatch"), false);
});

test("a valid signature cannot bypass consent, role, number, tenant or scheduling boundaries", async () => {
  await submit(signed("{"), 400);
  await submit(signed(payload().replace("novalure.eu", "example.invalid")), 400);
  for (const change of [{ aiCallbackConsent: false }, { consentVersion: "stale" }, { role: "admin" }, { role: null },
    { phone: "+12025550123" }, { workspaceId: randomUUID() }, { scheduledAt: new Date(now).toISOString() },
    { contactMethod: "human" }, { assistantId: randomUUID() }]) await submit(signed(payload(change)), 400);
  assert.deepEqual(events, []);
});

test("AI intake fails closed when disabled or unconfigured while a manual request can still be queued", async () => {
  for (const flags of [{ NOVALURE_AI_CALLBACK_ENABLED: "false" }, { NOVALURE_WORKERS_PAUSED: "1" },
    { CRM_CALLBACK_DAILY_LIMIT: "0" }, { CRM_CALLBACK_MAX_COST_CENTS: "0" },
    { CRM_CALLBACK_MAX_COST_CENTS: "599" }, { CRM_CALLBACK_MAX_COST_CENTS: "601" }]) {
    process.env = { ...env, ...flags };
    await submit(signed(), 503);
  }
  process.env = { ...env };
  ready = false;
  await submit(signed(), 503);
  assert.deepEqual(events, []);
  await submit(signed(payload({ contactMethod: "human", aiCallbackConsent: false, consentVersion: "" })), 202);
  assert.equal(queued?.contactMethod, "human");
  assert.deepEqual(events, ["rate", "enqueue"]);
  ready = true;
  clock += 60_000;
  await run(cronRequest(), 200, { ok: true, started: 0, completed: 0, errors: 0 });
  assert.deepEqual(events, ["rate", "enqueue", "pending", "claim"]);
});

test("rate limit and storage errors are private and cannot dispatch calls", async () => {
  limited = true;
  await submit(signed(), 429);
  limited = false;
  fault = "rate";
  await submit(signed(), 503);
  assert.deepEqual(events, ["rate", "rate"]);
  fault = "conflict";
  await submit(signed(), 409);
  fault = "write";
  await submit(signed(), 503);
  assert.deepEqual(events, ["rate", "rate", "rate", "enqueue", "rate", "enqueue"]);
});

test("signed submission and replay return minimal receipts, only the authorized cron starts a call", async () => {
  await submit(signed(), 202);
  await submit(signed(), 202);
  assert.deepEqual(rateInput, { policies: [{ keyHash: clientHash, limit: 5, windowSeconds: 3600 }] });
  assert.deepEqual(queued, {
    ...contact, requestedAt: new Date(now).toISOString(), scheduledAt: "2026-12-29T10:01:00.000Z",
    expiresAt: "2027-01-02T10:01:00.000Z",
  });
  assert.deepEqual(events, ["rate", "enqueue", "rate", "enqueue"]);
  clock += 60_000;
  await run(cronRequest(), 200, { ok: true, started: 1, completed: 0, errors: 0 });
  assert.deepEqual(events.slice(4), ["pending", "claim", "dispatch", "record"]);
  await run(cronRequest(), 200, { ok: true, started: 0, completed: 0, errors: 0 });
  assert.equal(events.filter(event => event === "dispatch").length, 1);
});

test("cron rejects missing, wrong or confused credentials, GET parameters and other methods", async () => {
  for (const request of [cronRequest(""), cronRequest(env.CRON_SECRET), cronRequest("Bearer " + env.NOVALURE_CALLBACK_SECRET),
    cronRequest(undefined, "HEAD"), cronRequest(undefined, "POST"), cronRequest(undefined, "GET", "?force=1")]) {
    await run(request, 401, { ok: false });
  }
  delete process.env.CRON_SECRET;
  process.env.NOVALURE_ALLOW_UNAUTHENTICATED_CRON_LOCAL = "1";
  await run(cronRequest(""), 401, { ok: false });
  assert.deepEqual(events, []);
});

test("cron pauses on preview, paused workers or missing configuration and can reconcile with new calls disabled", async () => {
  for (const flags of [{ VERCEL_ENV: "preview" }, { NOVALURE_WORKERS_PAUSED: "1" }]) {
    process.env = { ...env, ...flags };
    await run(cronRequest(), 200, { ok: true, paused: true });
  }
  process.env = { ...env };
  ready = false;
  await run(cronRequest(), 200, { ok: true, paused: true });
  assert.deepEqual(events, []);
  ready = true;
  process.env.NOVALURE_AI_CALLBACK_ENABLED = "false";
  await run(cronRequest(), 200, { ok: true, started: 0, completed: 0, errors: 0 });
  assert.deepEqual(events, ["pending"]);
});

test("cron withholds private error data and closes ambiguous dispatches", async () => {
  fault = "read";
  await run(cronRequest(), 503, { ok: false });
  fault = "dispatch";
  await submit(signed(), 202);
  clock += 60_000;
  await run(cronRequest(), 503, { ok: false, started: 0, completed: 0, errors: 1 });
  assert.deepEqual(events, ["pending", "rate", "enqueue", "pending", "claim", "dispatch", "close"]);
});

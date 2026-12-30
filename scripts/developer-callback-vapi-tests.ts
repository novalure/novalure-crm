import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { beforeEach, type TestContext } from "node:test";
import { consentVersion, type CallbackRequest } from "../src/lib/developer-callback/contract";
import { pollVapiCall, startVapiCall, vapiConfigured } from "../src/lib/developer-callback/vapi";

const api = "https://api.vapi.ai/call";
const assistantId = randomUUID(), phoneNumberId = randomUUID(), outputId = randomUUID(), callId = randomUUID();
const number = "+353890110123"; // ComReg's reserved drama range. All HTTP is mocked.
const ids = { en: assistantId, de: randomUUID(), es: randomUUID() };
const env = {
  DEVELOPER_CALLBACK_VAPI_DE_ASSISTANT_ID: ids.de,
  DEVELOPER_CALLBACK_VAPI_ES_ASSISTANT_ID: ids.es,
  NODE_ENV: "test" as const,
  DEVELOPER_CALLBACK_VAPI_API_KEY: "synthetic-only-do-not-use",
  DEVELOPER_CALLBACK_VAPI_ASSISTANT_ID: assistantId,
  DEVELOPER_CALLBACK_VAPI_PHONE_NUMBER_ID: phoneNumberId,
  DEVELOPER_CALLBACK_VAPI_OUTPUT_ID: outputId,
};
const call = { id: callId, type: "outboundPhoneCall", assistantId, phoneNumberId, customer: { number } };
const ended = { ...call, status: "ended", endedReason: "customer-ended-call", endedAt: new Date(0).toISOString() };
const output = (outcome: string) => ({ structuredOutputs: { [outputId]: { result: { outcome } } } });

function request(): CallbackRequest {
  return {
    submissionId: randomUUID(), phone: number, language: "en", contactMethod: "ai", aiCallbackConsent: true,
    requestedAt: new Date(Date.now() - 60_000).toISOString(), scheduledAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    name: "Synthetic only", email: "private@example.invalid", inquiry: "do not send this text",
    company: "Example", role: "developer", services: ["project_presentation"], callbackWindow: "next", consentVersion,
  };
}

beforeEach((t) => {
  assert.ok("mock" in t);
  const prior = process.env;
  process.env = { ...env };
  t.after(() => { process.env = prior; });
  t.mock.method(Date, "now", () => Date.parse("2026-12-29T10:00:00Z"));
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unmocked transport blocked"); });
});

function transport(t: TestContext, respond: () => Promise<Response> | Response) {
  const requests: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return respond();
  });
  return requests;
}

test("one scheduled request per language pins the assistant, bounds expiry and preserves the fixed overrides", async (t) => {
  let selected = ids.en;
  const requests = transport(t, () => Response.json({...call, assistantId: selected}, { status: 201 }));
  assert.equal(vapiConfigured(), true);
  for (const [language, name, transparency] of [
    ["en", "English", /AI assistant/], ["de", "German", /KI-Assistenz/], ["es", "Spanish", /inteligencia artificial/],
  ] as const) {
    selected = ids[language];
    const input = { ...request(), language };
    assert.equal(await startVapiCall(input), callId);
    const { url, init } = requests.at(-1)!;
    assert.equal(url, api);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + env.DEVELOPER_CALLBACK_VAPI_API_KEY);
    const body = JSON.parse(String(init.body));
    const greeting = body.assistantOverrides.firstMessage;
    assert.match(greeting, transparency);
    assert.match(greeting, /NovaLure/);
    assert.doesNotMatch(greeting, /@|Synthetic|\d/);
    assert.deepEqual(body, {
      assistantId: ids[language], assistantVersion: language === "en" ? "v6" : "v3", phoneNumberId, customer: { number },
      schedulePlan: { earliestAt: "2026-12-29T10:00:15.000Z", latestAt: "2026-12-29T10:00:59.000Z" },
      assistantOverrides: {
        firstMessageMode: "assistant-speaks-first", firstMessage: greeting,
        variableValues: { callbackLanguage: name },
        maxDurationSeconds: 180, voicemailDetection: { provider: "vapi" }, voicemailMessage: "",
        serverMessages: [],
        artifactPlan: {
          recordingEnabled: false, loggingEnabled: false, pcapEnabled: false, transcriptPlan: { enabled: false },
          structuredOutputIds: [outputId],
        },
      },
    });
  }
  assert.equal(requests.length, 3);
});

test("reconciliation accepts each configured entry voice with the same call and customer", async (t) => {
  let selected = ids.en;
  transport(t, () => Response.json({ ...ended, assistantId: selected, artifact: output("interested") }));
  for (selected of Object.values(ids)) {
    assert.equal((await pollVapiCall(callId, request()))?.outcome, "interested");
  }
});

test("a different language cannot acknowledge dispatch, even within the allowlist", async (t) => {
  transport(t, () => Response.json(call, { status: 201 }));
  await assert.rejects(startVapiCall({...request(), language:"de"}), /VAPI_DISPATCH_UNCERTAIN/);
  process.env.DEVELOPER_CALLBACK_VAPI_DE_ASSISTANT_ID = ids.es;
  assert.equal(vapiConfigured(), false);
});

test("Vapi can start only within the chosen Dublin window in winter and summer", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const requests = transport(t, () => Response.json(call, { status: 201 }));
  for (const [time, callbackWindow, latestAt] of [
    ["2026-12-29T11:59:20Z", "morning", "2026-12-29T11:59:59.000Z"],
    ["2026-06-29T10:59:20Z", "morning", "2026-06-29T10:59:59.000Z"],
    ["2026-12-29T17:59:20Z", "next", "2026-12-29T17:59:59.000Z"],
    ["2026-06-29T16:59:20Z", "afternoon", "2026-06-29T16:59:59.000Z"],
    ["2026-06-29T10:59:20Z", "next", "2026-06-29T11:00:35.000Z"],
  ] as const) {
    now = Date.parse(time);
    await startVapiCall({ ...request(), callbackWindow, expiresAt: new Date(now + 120_000).toISOString() });
    const body = JSON.parse(String(requests.at(-1)!.init.body));
    assert.deepEqual(body.schedulePlan, { earliestAt: new Date(now + 15_000).toISOString(), latestAt });
  }
  assert.equal(requests.length, 5);
});

test("no POST if the window or request expires before a scheduling interval remains", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const requests = transport(t, () => Response.json(call, { status: 201 }));
  await assert.rejects(startVapiCall({ ...request(), expiresAt: new Date(now + 16_000).toISOString() }), /VAPI_INVALID_REQUEST/);
  for (const [time, callbackWindow] of [
    ["2026-06-29T10:59:44Z", "morning"], ["2026-12-29T17:59:50Z", "afternoon"],
    ["2026-06-29T16:59:59Z", "next"],
  ] as const) {
    now = Date.parse(time);
    await assert.rejects(startVapiCall({ ...request(), callbackWindow }), /VAPI_INVALID_REQUEST/);
  }
  assert.equal(requests.length, 0);
});

test("roles never change the outbound call or send a profession to Vapi", async (t) => {
  const requests = transport(t, () => Response.json(call, { status: 201 }));
  for (const role of ["developer", "agent", "other", ""] as const) {
    await assert.rejects(startVapiCall({ ...request(), role, aiCallbackConsent: false }), /VAPI_INVALID_REQUEST/);
    assert.equal(await startVapiCall({ ...request(), role }), callId);
  }
  assert.equal(requests.length, 4);
  assert.equal(new Set(requests.map(({ init }) => init.body)).size, 1);
});

test("missing configuration, invalid input, path injection and expired requests never dispatch", async (t) => {
  const requests = transport(t, () => Response.json(call, { status: 201 }));
  for (const key of Object.keys(env).filter(key => key.startsWith("DEVELOPER_CALLBACK_VAPI_"))) {
    delete process.env[key];
    assert.equal(vapiConfigured(), false);
    await assert.rejects(startVapiCall(request()), /VAPI_NOT_CONFIGURED/);
    process.env = { ...env };
  }
  for (const change of [{ phone: number + " ext 1" }, { phone: "+12025550123" }, { language: "fr" }, { language: "constructor" },
    { role: "admin" }, { role: null }, { role: undefined }, { contactMethod: "human" }, { aiCallbackConsent: false }, { consentVersion: "stale" },
    { callbackWindow: "afternoon" }, { scheduledAt: new Date(Date.now() + 60_000).toISOString() },
    { expiresAt: "invalid" }, { expiresAt: new Date(0).toISOString() }, { submissionId: "" }]) {
    await assert.rejects(startVapiCall({ ...request(), ...change } as CallbackRequest), /VAPI_INVALID_REQUEST/);
  }
  await assert.rejects(pollVapiCall("../other", request()), /VAPI_INVALID_REQUEST/);
  assert.equal(requests.length, 0);
});

test("late, failed, malformed, redirected and oversized responses never cause a second POST or expose provider data", async (t) => {
  const scenarios = [
    () => { throw new Error("private provider failure"); },
    () => new Response("private provider failure", { status: 429 }),
    () => new Response("unavailable", { status: 503 }),
    () => Response.redirect("https://example.invalid/", 307),
    () => new Response("{", { status: 201 }),
    () => Response.json(call, { status: 201, headers: { "content-length": "1048577" } }),
    () => new Response(" ".repeat(1_048_577), { status: 201 }),
    () => Response.json({ calls: [call] }, { status: 201 }),
    () => Response.json({ ...call, id: "bad" }, { status: 201 }),
    () => Response.json({ ...call, assistantId: randomUUID() }, { status: 201 }),
  ];
  let issue = scenarios[0];
  const requests = transport(t, () => issue());
  for (issue of scenarios) {
    const input = request();
    const pending = startVapiCall(input);
    await assert.rejects(startVapiCall(input), /VAPI_ALREADY_ATTEMPTED/);
    await assert.rejects(pending, { message: "VAPI_DISPATCH_UNCERTAIN" });
    await assert.rejects(startVapiCall({ ...input }), /VAPI_ALREADY_ATTEMPTED/);
  }
  assert.equal(requests.length, scenarios.length);
});

test("a single deadline bounds both headers and body even when the provider ignores abort", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stalled: Promise<Response> = new Promise(() => {});
  const requests = transport(t, () => stalled);
  const first = startVapiCall(request());
  t.mock.timers.tick(8_001);
  await assert.rejects(first, /VAPI_DISPATCH_UNCERTAIN/);
  assert.ok(requests[0].init.signal?.aborted);
  let cancelled = false;
  stalled = Promise.resolve(new Response(new ReadableStream({
    cancel() { cancelled = true; return new Promise<void>(() => {}); },
  })));
  const second = pollVapiCall(callId, request());
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_001);
  await assert.rejects(second, /VAPI_READ_FAILED/);
  assert.ok(cancelled);
  assert.equal(requests.length, 2);
});

test("GET is bound to the exact outbound call, assistant, calling number and E.164 destination", async (t) => {
  let change: object = {};
  const requests = transport(t, () => Response.json({ ...ended, artifact: output("interested"), ...change }));
  for (change of [{ id: randomUUID() }, { type: "inboundPhoneCall" }, { assistantId: randomUUID() },
    { phoneNumberId: randomUUID() }, { customer: {} }, { customer: { number: "+12025550124" } }]) {
    await assert.rejects(pollVapiCall(callId, request()), /VAPI_IDENTITY_MISMATCH/);
  }
  change = { status: "unknown" };
  await assert.rejects(pollVapiCall(callId, request()), /VAPI_INVALID_STATE/);
  for (const { url, init } of requests) {
    assert.equal(url, api + "/" + callId);
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
  }
});

test("wait for analysis, trust only the selected typed result, and never copy transcript or free text", async (t) => {
  let change: object = {};
  transport(t, () => Response.json({
    ...ended, transcript: "private transcript", analysis: { structuredData: { outcome: "interested" } }, ...change,
  }));
  for (const status of ["scheduled", "queued", "ringing", "in-progress", "forwarding"]) {
    change = { status, artifact: output("interested") };
    assert.equal(await pollVapiCall(callId, request()), null);
  }
  change = { endedAt: new Date(Date.now()).toISOString(), artifact: { messages: ["private message"] } };
  assert.equal(await pollVapiCall(callId, request()), null);
  for (const item of [undefined, null, {}, { result: "interested" }, { result: { outcome: "unexpected" } },
    { result: { outcome: "interested", note: "private free text" } }]) {
    change = { artifact: { structuredOutputs: { [randomUUID()]: { result: { outcome: "interested" } }, [outputId]: item } } };
    const result = await pollVapiCall(callId, request());
    assert.equal(result?.outcome, "unknown");
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  for (const outcome of ["interested", "human_requested", "later", "declined", "do_not_call", "no_answer", "failed", "unknown"]) {
    change = { artifact: output(outcome) };
    assert.equal((await pollVapiCall(callId, request()))?.outcome, outcome);
  }
});

test("a later GET can recover a request after silence or a withdrawal after a dropped call", async (t) => {
  const recent = { ...ended, endedAt: new Date(Date.now() - 60_000).toISOString() };
  let state: object = {};
  const requests = transport(t, () => Response.json(state));
  for (const [endedReason, outcome] of [
    ["silence-timed-out", "human_requested"], ["silence-timed-out", "do_not_call"],
    ["worker-shutdown", "do_not_call"], ["phone-call-provider-closed-websocket", "do_not_call"],
    ["call.in-progress.error-vapifault-worker-died", "do_not_call"],
  ]) {
    state = { ...recent, endedReason };
    assert.equal(await pollVapiCall(callId, request()), null);
    state = { ...recent, endedReason, artifact: { structuredOutputs: { [outputId]: { result: null } } } };
    assert.equal(await pollVapiCall(callId, request()), null);
    state = { ...recent, endedReason, artifact: output(outcome) };
    assert.equal((await pollVapiCall(callId, request()))?.outcome, outcome);
  }
  assert.ok(requests.every(({ url, init }) => url === api + "/" + callId && init.method === "GET"));
});

test("only potential conversations wait for analysis and missing results never imply interest", async (t) => {
  let state: object = {};
  transport(t, () => Response.json(state));
  const recent = { ...ended, endedAt: new Date(Date.now() - 299_999).toISOString() };
  for (const [endedReason, outcome] of [
    ["silence-timed-out", "unknown"], ["worker-shutdown", "failed"],
    ["phone-call-provider-closed-websocket", "failed"], ["unrecognized-provider-reason", "unknown"],
  ]) {
    state = { ...recent, endedReason };
    assert.equal(await pollVapiCall(callId, request()), null);
    state = { ...recent, endedReason, endedAt: new Date(Date.now() - 300_000).toISOString() };
    assert.equal((await pollVapiCall(callId, request()))?.outcome, outcome);
  }
  state = { ...ended, endedReason: "worker-shutdown", endedAt: null };
  assert.equal(await pollVapiCall(callId, request()), null);
  state = { ...recent, endedReason: "customer-did-not-answer" };
  assert.equal((await pollVapiCall(callId, request()))?.outcome, "no_answer");
  state = { ...recent, endedReason: "call.start.error-get-transport" };
  assert.equal((await pollVapiCall(callId, request()))?.outcome, "failed");
});

test("missed calls and technical faults cannot turn into positive enquiries, withdrawal takes priority", async (t) => {
  let endedReason = "", outcome = "interested";
  transport(t, () => Response.json({ ...ended, endedReason, artifact: output(outcome) }));
  for (endedReason of ["voicemail", "customer-busy", "customer-did-not-answer"]) {
    assert.equal((await pollVapiCall(callId, request()))?.outcome, "no_answer");
  }
  endedReason = "unrecognized-provider-reason";
  assert.equal((await pollVapiCall(callId, request()))?.outcome, "unknown");
  for (endedReason of ["sip-outbound-unallocated-number", "worker-shutdown", "twilio-failed-to-connect-call"]) {
    assert.equal((await pollVapiCall(callId, request()))?.outcome, "failed");
  }
  outcome = "do_not_call";
  assert.equal((await pollVapiCall(callId, request()))?.outcome, "do_not_call");
});

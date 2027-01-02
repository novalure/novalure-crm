import "server-only";
import { z } from "zod";
import { allowedWindows, callbackRole, canDial, consentVersion, type CallbackRequest, type CallbackResult } from "./contract";

const endpoint = "https://api.vapi.ai/call";
const maxBytes = 1_048_576;
const uuid = z.uuid();
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const firstMessages = {
  en: "Hello, I’m NovaLure’s AI assistant. Did you request this callback, and is now a good time to talk?",
  de: "Guten Tag, hier ist die KI-Assistenz von NovaLure. Haben Sie diesen Rückruf angefordert und passt es Ihnen gerade?",
  es: "Hola, soy el asistente de inteligencia artificial de NovaLure. ¿Solicitó esta llamada y le viene bien hablar ahora?",
};
const languages = { en: "English", de: "German", es: "Spanish" };
const notes = {
  interested: "Interesse am Projektgespräch geäußert.",
  human_requested: "Persönliches Gespräch gewünscht.",
  later: "Gespräch zu einem späteren Zeitpunkt gewünscht.",
  declined: "Gespräch abgelehnt.",
  do_not_call: "Keine weiteren Anrufe gewünscht.",
  no_answer: "Keine Person erreicht.",
  failed: "Rückruf technisch fehlgeschlagen.",
  unknown: "Kein eindeutiges Gesprächsergebnis. Manuell prüfen.",
} satisfies Record<CallbackResult["outcome"], string>;

const configuration = z.object({
  token: z.string().regex(/^[!-~]{16,4096}$/),
  assistantId: uuid,
  germanId: uuid,
  spanishId: uuid,
  phoneNumberId: uuid,
  outputId: uuid,
});

function config() {
  const parsed = configuration.safeParse({
    germanId: process.env.DEVELOPER_CALLBACK_VAPI_DE_ASSISTANT_ID,
    spanishId: process.env.DEVELOPER_CALLBACK_VAPI_ES_ASSISTANT_ID,
    token: process.env.DEVELOPER_CALLBACK_VAPI_API_KEY,
    assistantId: process.env.DEVELOPER_CALLBACK_VAPI_ASSISTANT_ID,
    phoneNumberId: process.env.DEVELOPER_CALLBACK_VAPI_PHONE_NUMBER_ID,
    outputId: process.env.DEVELOPER_CALLBACK_VAPI_OUTPUT_ID,
  });
  if (!parsed.success || new Set([parsed.data.assistantId, parsed.data.germanId, parsed.data.spanishId]).size !== 3) throw new Error("VAPI_NOT_CONFIGURED");
  return parsed.data;
}

export function vapiConfigured(): boolean {
  try { config(); return true; } catch { return false; }
}

// Bound both the time and the decoded size, including chunked replies. Never
// expose provider errors, call data, or response bodies in logs or exceptions.
async function requestCall(token: string, operation: { body: string } | { id: string }): Promise<unknown> {
  const posting = "body" in operation;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(); controller.abort(); }, 8_000);
  });
  const send = async () => {
    const response = await fetch(posting ? endpoint : `${endpoint}/${operation.id}`, {
      method: posting ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json",
        ...(posting ? { "Content-Type": "application/json" } : {}) },
      ...(posting ? { body: operation.body } : {}),
      signal: controller.signal, redirect: "error", cache: "no-store",
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error();
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    controller.signal.addEventListener("abort", cancel, { once: true });
    try {
      if (controller.signal.aborted || response.status !== (posting ? 201 : 200) ||
          Number(response.headers.get("content-length")) > maxBytes) throw new Error();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes || chunks.length >= 8192) throw new Error();
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } finally {
      controller.signal.removeEventListener("abort", cancel);
      cancel();
    }
  };
  try {
    return await Promise.race([send(), deadline]);
  } catch {
    throw new Error(posting ? "VAPI_DISPATCH_UNCERTAIN" : "VAPI_READ_FAILED");
  } finally {
    clearTimeout(timer);
  }
}

const callIdentity = z.object({
  id: uuid, type: z.literal("outboundPhoneCall"), assistantId: uuid, phoneNumberId: uuid,
  customer: z.object({ number: phone }),
});

function matchesCall(raw: unknown, cfg: ReturnType<typeof config>, number: string, expectedId?: string) {
  const call = callIdentity.safeParse(raw);
  if (call.success && (expectedId ? call.data.assistantId === expectedId :
      [cfg.assistantId, cfg.germanId, cfg.spanishId].includes(call.data.assistantId)) && call.data.phoneNumberId === cfg.phoneNumberId &&
      call.data.customer.number === number) return call.data.id;
  return null;
}

// The worker must commit its durable one-way claim before invoking this
// function. This additional local guard catches accidental duplicate calls
// in the same process, even if a POST times out. Never retry a POST.
const attempted = new Map<string, number>();

export async function startVapiCall(request: CallbackRequest): Promise<string> {
  const cfg = config();
  const { submissionId, language, phone: number, expiresAt } = request;
  const now = Date.now();
  const expiry = Date.parse(expiresAt);
  if (!z.uuidv4().safeParse(submissionId).success || !phone.safeParse(number).success || !canDial(number) ||
      request.contactMethod !== "ai" || request.aiCallbackConsent !== true || !callbackRole.safeParse(request.role).success ||
      request.consentVersion !== consentVersion || !allowedWindows(now).includes(request.callbackWindow) ||
      typeof language !== "string" || !Object.hasOwn(languages, language) ||
      !(Date.parse(request.scheduledAt) <= now && now < expiry)) {
    throw new Error("VAPI_INVALID_REQUEST");
  }
  // Dublin's windows change on whole UTC hours in both winter and summer.
  // The next hour is the only possible boundary within the next 75 seconds.
  const nextHour = now - now % 3_600_000 + 3_600_000;
  const earliest = now + 15_000;
  const latest = Math.min(earliest + 60_000, expiry - 1_000,
    allowedWindows(nextHour).includes(request.callbackWindow) ? Infinity : nextHour - 1_000);
  if (latest <= earliest) throw new Error("VAPI_INVALID_REQUEST");
  for (const [id, until] of attempted) if (until <= now) attempted.delete(id);
  const key = submissionId.toLowerCase();
  if (attempted.has(key)) throw new Error("VAPI_ALREADY_ATTEMPTED");
  attempted.set(key, expiry);

  // Never take a provider ID from form data. Pin the reviewed versions for the three entry voices.
  const assistantId = { en: cfg.assistantId, de: cfg.germanId, es: cfg.spanishId }[language];
  const body = JSON.stringify({
    assistantId, assistantVersion: language === "en" ? "v6" : "v3", phoneNumberId: cfg.phoneNumberId,
    schedulePlan: { earliestAt: new Date(earliest).toISOString(), latestAt: new Date(latest).toISOString() },
    customer: { number },
    assistantOverrides: {
      firstMessageMode: "assistant-speaks-first",
      firstMessage: firstMessages[language],
      variableValues: { callbackLanguage: languages[language] },
      maxDurationSeconds: 180,
      voicemailDetection: { provider: "vapi" }, voicemailMessage: "",
      serverMessages: [],
      artifactPlan: {
        recordingEnabled: false, loggingEnabled: false, pcapEnabled: false,
        transcriptPlan: { enabled: false }, structuredOutputIds: [cfg.outputId],
      },
    },
  });
  const id = matchesCall(await requestCall(cfg.token, { body }), cfg, number, assistantId);
  if (!id) throw new Error("VAPI_DISPATCH_UNCERTAIN");
  return id;
}

const callState = z.object({
  status: z.enum(["scheduled", "queued", "ringing", "in-progress", "forwarding", "ended"]),
  endedReason: z.string().nullish(),
  endedAt: z.string().nullish(),
  artifact: z.object({ structuredOutputs: z.unknown().optional() }).nullish(),
});
const outputSchema = z.object({ result: z.strictObject({ outcome: z.enum(Object.keys(notes) as CallbackResult["outcome"][]) }) });
const connected = new Set([
  "customer-ended-call", "assistant-ended-call", "assistant-ended-call-after-message-spoken",
  "assistant-ended-call-with-hangup-task", "assistant-said-end-call-phrase", "exceeded-max-duration", "silence-timed-out",
  "call.in-progress.sip-completed-call", "call.in-progress.twilio-completed-call", "vonage-completed",
]);
const connectionFailures = new Set([
  "sip-outbound-unallocated-number", "sip-outbound-carrier-released-call", "twilio-failed-to-connect-call",
  "twilio-reported-customer-misdialed", "vonage-failed-to-connect-call", "vonage-rejected",
  "assistant-join-timed-out",
]);
const interrupted = new Set(["worker-shutdown", "phone-call-provider-closed-websocket"]);

function result(outcome: CallbackResult["outcome"]): CallbackResult {
  return { outcome, note: notes[outcome] };
}

/** Only repeat this GET. A null result means the call or its analysis is still pending. */
export async function pollVapiCall(callId: string, request: Pick<CallbackRequest, "phone">): Promise<CallbackResult | null> {
  const cfg = config();
  if (!uuid.safeParse(callId).success || !phone.safeParse(request.phone).success) throw new Error("VAPI_INVALID_REQUEST");
  const raw = await requestCall(cfg.token, { id: callId });
  if (matchesCall(raw, cfg, request.phone) !== callId) throw new Error("VAPI_IDENTITY_MISMATCH");
  const state = callState.safeParse(raw);
  if (!state.success) throw new Error("VAPI_INVALID_STATE");
  const { status, endedReason, endedAt, artifact } = state.data;
  if (status !== "ended") return null;

  // Select exactly the configured output, never a transcript, summary or
  // arbitrary result from another output. Only CRM-authored notes leave here.
  const outputs = artifact?.structuredOutputs;
  const selected = outputs && typeof outputs === "object" && Object.hasOwn(outputs, cfg.outputId)
    ? (outputs as Record<string, unknown>)[cfg.outputId] : undefined;
  const parsed = outputSchema.safeParse(selected);
  if (parsed.success && parsed.data.result.outcome === "do_not_call") return result("do_not_call");
  if (["customer-busy", "customer-did-not-answer", "voicemail"].includes(endedReason ?? "")) return result("no_answer");
  if (endedReason && (connectionFailures.has(endedReason) || endedReason.startsWith("call.start.error-"))) return result("failed");
  // Even an interrupted call can have a delayed opt-out. Wait for the selected
  // output before closing it. The worker bounds polling if endedAt is missing.
  const age = Date.now() - Date.parse(endedAt ?? "");
  if (!parsed.success && (!Number.isFinite(age) || age < 300_000)) return null;
  if (endedReason && interrupted.has(endedReason)) return result("failed");
  if (!endedReason || !connected.has(endedReason) || !parsed.success) return result("unknown");
  return result(parsed.data.result.outcome);
}

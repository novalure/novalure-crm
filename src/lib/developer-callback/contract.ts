import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export const consentVersion = "novalure-callback-v1";
export const callbackRole = z.enum(["developer", "agent", "other", ""]);
const inputSchema = z.strictObject({
  submissionId: z.uuidv4(),
  language: z.enum(["en", "de", "es"]),
  name: z.string().trim().min(1).max(120),
  email: z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/),
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/),
  company: z.string().max(160),
  role: callbackRole,
  inquiry: z.string().max(1500),
  services: z.array(z.enum(["project_presentation", "campaigns", "qualification_handover", "full_journey", "other", "unsure"])).min(1).max(6),
  contactMethod: z.enum(["ai", "human", "email"]),
  callbackWindow: z.enum(["next", "morning", "afternoon"]),
  aiCallbackConsent: z.boolean(),
  consentVersion: z.string().max(64),
});
const envelope = z.strictObject({
  source: z.literal("novalure.eu"),
  clientHash: z.string().regex(/^[a-f0-9]{64}$/),
  contact: inputSchema,
});
export type CallbackRequest = z.infer<typeof inputSchema> & {
  requestedAt: string;
  scheduledAt: string;
  expiresAt: string;
};
export type CallbackResult = {
  outcome: "interested" | "human_requested" | "later" | "declined" | "do_not_call" | "no_answer" | "failed" | "unknown";
  note: string;
};

const dublin = new Intl.DateTimeFormat("en-IE", {
  timeZone: "Europe/Dublin", weekday: "short", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

function localMinutes(time: number) {
  const parts = dublin.formatToParts(time);
  const part = (type: string) => parts.find(item => item.type === type)?.value;
  if (!["Mon", "Tue", "Wed", "Thu", "Fri"].includes(part("weekday") ?? "")) return -1;
  return Number(part("hour")) * 60 + Number(part("minute"));
}

export function allowedWindows(time: number): CallbackRequest["callbackWindow"][] {
  const minutes = localMinutes(time);
  return minutes >= 480 && minutes < 1080 ? ["next", minutes < 720 ? "morning" : "afternoon"] : [];
}

// Advance by UTC hours to the next Dublin window, including weekends when DST changes.
export function schedule(time: number, window: CallbackRequest["callbackWindow"]) {
  const hour = 3600000;
  let start = Math.ceil(time / 60000) * 60000;
  for (let i = 0; i < 96; i++) {
    if (allowedWindows(start).includes(window)) {
      return {
        requestedAt: new Date(time).toISOString(),
        scheduledAt: new Date(start).toISOString(),
        expiresAt: new Date(start + 96 * hour).toISOString(),
      };
    }
    start = Math.floor(start / hour) * hour + hour;
  }
  throw new Error("No callback window");
}

export function verifiedBody(raw: string, headers: Headers, now: number) {
  const timestamp = headers.get("x-novalure-timestamp");
  const signature = headers.get("x-novalure-signature");
  const secret = process.env.NOVALURE_CALLBACK_SECRET ?? "";
  if (!/^[!-~]{32,256}$/.test(secret) || !timestamp || !/^\d{13}$/.test(timestamp) ||
      Math.abs(now - Number(timestamp)) > 300000 || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac("sha256", secret).update("callback-v1." + timestamp + "." + raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export function parseCallback(raw: string, now: number) {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return null; }
  const parsed = envelope.safeParse(data);
  if (!parsed.success) return null;
  const { contact, clientHash } = parsed.data;
  if (new Set(contact.services).size !== contact.services.length ||
      (contact.services.includes("unsure") && contact.services.length !== 1) ||
      [contact.name, contact.company, contact.inquiry].some(value => value.includes("\0"))) return null;
  if (contact.contactMethod === "ai") {
    if (!contact.aiCallbackConsent || contact.consentVersion !== consentVersion ||
        !canDial(contact.phone)) return null;
  } else if (contact.aiCallbackConsent || contact.consentVersion !== "" || contact.contactMethod !== "human") return null;
  return { clientHash, request: { ...contact, ...schedule(now, contact.callbackWindow) } };
}

const eu = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "));

export function canDial(phone: string) {
  const number = parsePhoneNumberFromString(phone, { extract: false });
  if (!number?.country || number.number !== phone || !eu.has(number.country) || !number.isValid()) return false;
  return ["FIXED_LINE", "MOBILE", "FIXED_LINE_OR_MOBILE"].includes(number.getType() ?? "");
}

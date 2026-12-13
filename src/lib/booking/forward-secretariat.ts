import "server-only";
import { randomUUID } from "node:crypto";
import { getVercelOidcToken } from "@vercel/oidc";
import { crmPayloadDigest } from "@/lib/crm-command";
import { BookingError } from "./types";

export async function forwardConfirmedStudioDecision(host: string, enquiry: unknown, command: Record<string, unknown>) {
  if (!/^[a-z0-9][a-z0-9-]*\.vercel\.app$/.test(host) ||
      process.env.VERCEL_ENV !== "production" || command.consent !== true) {
    throw new BookingError("SECRETARIAT_CALLER_DISABLED", 503);
  }
  const bearer = await getVercelOidcToken({ audience: "urn:novalure:secretariat:booking:production",
    jti: randomUUID(), skipCache: true });
  const decisionProof = await getVercelOidcToken({ audience: "urn:novalure:crm:booking-decision:" + crmPayloadDigest({ enquiry, command }),
    jti: randomUUID(), skipCache: true });
  const reply = await fetch(`https://${host}/api/booking`, { method: "POST", redirect: "error", cache: "no-store",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify({ ...command, enquiry, decisionProof }), signal: AbortSignal.timeout(45000) });
  if (!reply.ok) throw new BookingError("SECRETARIAT_DECISION_UNCONFIRMED", 503);
  const result = await reply.json();
  if (result?.bookingId !== command.bookingId || !["applied","already_applied"].includes(result.outcome)) {
    throw new BookingError("SECRETARIAT_DECISION_UNCONFIRMED", 503);
  }
}

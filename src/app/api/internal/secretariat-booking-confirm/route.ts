import { z } from "zod";
import { bookingBody } from "../../booking/_http";
import { getCrmMachineBearer, verifyCrmMachineToken } from "@/lib/crm-machine-auth";
import { dispatchBookingChannelAction } from "@/lib/booking/channels";
import { parseSecretariatTestDecision } from "@/lib/booking/secretariat-decision-contract";
import { snapshotSecretariatBookingDispatch } from "@/lib/booking/secretariat-booking-payload";
import { snapshotSecretariatRefreshStart } from "@/lib/booking/secretariat-refresh-start-contract";

export const runtime = "nodejs";
const signed = z.strictObject({
  proof: z.string().regex(/^[A-Za-z0-9_-]{1,2048}$/),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
const envelope = z.strictObject({
  sessionToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  sessionId: z.uuid(),
  publicId: z.string().min(1).max(200),
  candidate: z.unknown(),
  confirmation: z.unknown(),
  claim: signed,
  dispatch: signed,
  refresh: signed.extend({ start: z.unknown() }).optional(),
});
const reply = (status: number, body: object) => Response.json(body, {
  status, headers: { "cache-control": "private, no-store", "referrer-policy": "no-referrer" },
});

export async function POST(request: Request) {
  const grant = process.env.SECRETARIAT_BOOKING_ACTIVE_GRANT_ID;
  if (!grant || !z.uuid().safeParse(grant).success) return reply(404, { error: "unavailable" });
  const token = getCrmMachineBearer(request.headers);
  if (!token) return reply(401, { error: "unauthorized" });
  try {
    await verifyCrmMachineToken(token);
  } catch {
    return reply(401, { error: "unauthorized" });
  }
  try {
    const input = envelope.parse(await bookingBody(request));
    const candidate = parseSecretariatTestDecision(input.candidate);
    const confirmation = snapshotSecretariatBookingDispatch(input.confirmation);
    if (candidate.grantId !== grant || confirmation.action !== "confirm" ||
        candidate.connectionId !== process.env.SECRETARIAT_BOOKING_CONNECTION_ID) {
      return reply(403, { error: "booking_denied" });
    }
    const common = { request, candidate, confirmation, sessionId: input.sessionId };
    const result = await dispatchBookingChannelAction(input.sessionToken, "confirm", confirmation.body, request, {
      trustedBinding: { expectedChannel: "chat", expectedWorkspaceId: candidate.workspaceId,
        expectedPublicId: input.publicId, expectedBindingId: grant, expectedTypeIds: [candidate.appointmentTypeId] },
      secretariatClaimAuthorization: { ...common, ...input.claim },
      secretariatDispatchAuthorization: { ...common, ...input.dispatch },
      secretariatRefreshAuthorization: input.refresh && { ...input.refresh, request, start: snapshotSecretariatRefreshStart(input.refresh.start) },
    });
    if (!("booking" in result) || !result.booking) return reply(409, { error: "booking_unresolved" });
    return reply(200, { bookingId: confirmation.body.bookingId, state: result.booking.state });
  } catch {
    return reply(409, { error: "booking_unresolved" });
  }
}

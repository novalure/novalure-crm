import { NextResponse } from "next/server";
import { resolveWorkspaceScopedSession } from "@/lib/auth/session";
import { crmCommandErrorResponse, crmRequestMetadata, CrmCommandError } from "@/lib/crm-command";
import { parseServiceActorProvisionInput, provisionWebsiteSalesServiceActor } from "@/lib/db/website-sales-service-actor-repository";

export async function POST(request: Request) {
  const auth = await resolveWorkspaceScopedSession(request, { permission: "crm:write", capability: "settings:manage" });
  if (!auth.ok) return auth.response;
  let correlationId: string | undefined;
  try {
    const expectedActor = request.headers.get("x-novalure-expected-actor");
    // This optional integrity pin never grants authority. The new Owner UI
    // always supplies it; existing callers still pass every original guard.
    if (expectedActor !== null && (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(expectedActor)
      || expectedActor !== auth.session.userId)) {
      throw new CrmCommandError("EXPECTED_ACTOR_MISMATCH", "The authenticated actor changed", 403);
    }
    const input = parseServiceActorProvisionInput(await request.json());
    const metadata = crmRequestMetadata(request, { idempotencyKey: input.idempotencyKey, correlationId: input.correlationId });
    correlationId = input.correlationId;
    if (metadata.idempotencyKey !== input.idempotencyKey || metadata.correlationId !== input.correlationId) {
      throw new CrmCommandError("REQUEST_METADATA_MISMATCH", "Original request metadata must match");
    }
    const result = await provisionWebsiteSalesServiceActor(auth.session, input);
    return NextResponse.json({ ...result, persisted: !("status" in result && result.status === "NOT_FOUND") });
  } catch (error) { return crmCommandErrorResponse(error, correlationId); }
}

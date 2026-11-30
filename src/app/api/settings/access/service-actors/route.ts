import { NextResponse } from "next/server";
import { resolveWorkspaceScopedSession } from "@/lib/auth/session";
import { crmCommandErrorResponse, crmRequestMetadata, CrmCommandError } from "@/lib/crm-command";
import { parseServiceActorProvisionInput, provisionWebsiteSalesServiceActor } from "@/lib/db/website-sales-service-actor-repository";

export async function POST(request: Request) {
  const auth = await resolveWorkspaceScopedSession(request, { permission: "crm:write", capability: "settings:manage" });
  if (!auth.ok) return auth.response;
  let correlationId: string | undefined;
  try {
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

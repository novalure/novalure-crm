import { resolveWorkspaceScopedSession, type AppSession } from "@/lib/auth/session";
import { assertCrmUuid, crmCommandErrorResponse, crmRequestMetadata, CrmCommandError } from "@/lib/crm-command";
import { parseServiceProjectWriteInput, readServiceProjectPermission, serviceProjectWriteContract, setServiceProjectWrite } from "@/lib/db/website-sales-service-project-write-repository";

function expectedActor(request: Request, session: AppSession) {
  const pin = request.headers.get("x-novalure-expected-actor");
  if (pin === null || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(pin) || pin !== session.userId) throw new CrmCommandError("EXPECTED_ACTOR_MISMATCH", "The authenticated actor changed", 403);
}
export async function GET(request: Request) {
  const auth = await resolveWorkspaceScopedSession(request, { permission: "crm:write", capability: "settings:manage" });
  if (!auth.ok) return auth.response;
  try {
    expectedActor(request, auth.session);
    const url = new URL(request.url);
    return Response.json(await readServiceProjectPermission(auth.session, {
      projectId: assertCrmUuid(url.searchParams.get("projectId")), serviceActorId: assertCrmUuid(url.searchParams.get("serviceActorId")),
    }), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return crmCommandErrorResponse(error); }
}
export async function POST(request: Request) {
  const auth = await resolveWorkspaceScopedSession(request, { permission: "crm:write", capability: "settings:manage" });
  if (!auth.ok) return auth.response;
  let correlationId: string | undefined;
  try {
    expectedActor(request, auth.session);
    const input = parseServiceProjectWriteInput(await request.json()), metadata = crmRequestMetadata(request, input);
    correlationId = input.correlationId;
    if (metadata.idempotencyKey !== input.idempotencyKey || metadata.correlationId !== input.correlationId) {
      throw new CrmCommandError("REQUEST_METADATA_MISMATCH", "Original request metadata must match");
    }
    const result = await setServiceProjectWrite(auth.session, input);
    return Response.json({ ...result, contractVersion: serviceProjectWriteContract,
      persisted: !("status" in result && result.status === "NOT_FOUND") }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return crmCommandErrorResponse(error, correlationId); }
}

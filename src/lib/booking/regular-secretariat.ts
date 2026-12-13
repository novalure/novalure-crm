import "server-only";
import { verifyVercelOidcToken } from "@vercel/oidc";
import { CRM_MACHINE_ISSUER, CRM_MACHINE_OWNER_ID, CRM_MACHINE_PROJECT_ID, getCrmMachineBearer } from "@/lib/crm-machine-auth";
import { crmPayloadDigest } from "@/lib/crm-command";
import { withTenantTransaction, type TenantTransaction } from "@/lib/db/tenant-client";
import { readKnowledgeJson } from "@/lib/knowledge-center/http";
import { readSavedBookingGrant } from "./channel-bindings";
import { bookingChannelError, bookingChannelJson, dispatchTrustedBookingTool } from "./channel-http";
import { trustedStudioBookingKind } from "./channels";
import { lookupBookingPublication, publicationUuid } from "./publication";
import { verifyStudioChannelEnquiry } from "./studio-channel";
import { websiteSalesWorkspaceId } from "@/lib/website-sales-ingestion";
import { BookingError } from "./types";

function denied(): never { throw new BookingError("SECRETARIAT_CALLER_DENIED", 403); }

export async function receiveSecretariatDecision(request: Request) {
  try {
    const projectId = process.env.SECRETARIAT_WORKLOAD_PROJECT_ID ?? "";
    if (process.env.VERCEL_ENV !== "production" || !/^prj_[A-Za-z0-9]+$/.test(projectId) ||
        [CRM_MACHINE_PROJECT_ID, process.env.VERCEL_PROJECT_ID].includes(projectId) ||
        request.headers.has("origin") || request.headers.has("cookie") || new URL(request.url).search) denied();
    const token = getCrmMachineBearer(request.headers);
    if (!token) denied();
    const { payload: claims } = await verifyVercelOidcToken(token, {
      issuer: CRM_MACHINE_ISSUER, ownerId: CRM_MACHINE_OWNER_ID, projectId, environment: "production",
      audience: "urn:novalure:crm:secretariat-booking:production", algorithms: ["RS256"], typ: "JWT",
      requiredClaims: ["sub","jti","iat","nbf","exp"], maxTokenAge: "2 minutes",
    }).catch(denied);
    const input = await readKnowledgeJson(request, ["enquiry","command","decisionProof","decision"], 16384);
    const command = input.command as Record<string, unknown> | null;
    if (!command || !["status","confirm","reschedule","cancel"].includes(String(command.operation)) ||
        typeof command.token !== "string" || !publicationUuid.test(String(command.bookingId))) denied();
    const decision = input.decision as Record<string, unknown> | null;
    if (!decision || typeof input.decisionProof !== "string" || decision.consent !== true ||
        !["confirm","reschedule","cancel"].includes(String(decision.operation)) ||
        decision.bookingId !== command.bookingId || decision.token !== command.token) denied();
    if (command.operation !== "status" && crmPayloadDigest(command) !== crmPayloadDigest(decision)) denied();
    if (command.operation === "status" && Object.keys(command).some(k => !["operation","token","bookingId"].includes(k))) denied();
    await verifyVercelOidcToken(input.decisionProof, {
      issuer: CRM_MACHINE_ISSUER, ownerId: CRM_MACHINE_OWNER_ID, projectId: "prj_R32Okl6AHijTohvuKmryuTLjWMsk",
      subject: "owner:novalure:project:novalure-crm:environment:production", environment: "production",
      audience: "urn:novalure:crm:booking-decision:" + crmPayloadDigest({ enquiry: input.enquiry, command: decision }), algorithms: ["RS256"], typ: "JWT",
      requiredClaims: ["sub","jti","iat","nbf","exp"], maxTokenAge: "2 minutes",
    }).catch(denied);

    const relation = await verifyStudioChannelEnquiry(input.enquiry);
    const publication = await lookupBookingPublication(process.env.STUDIO_BOOKING_PUBLIC_ID ?? "");
    if (publication.workspaceId !== websiteSalesWorkspaceId || !publication.config.enabled || !publication.config.channels.chat) denied();
    const assignments = publication.config.assignments.filter(a => a.kind === "teams" && a.provider === "microsoft");
    if (assignments.length !== 1) denied();
    const [assignment] = assignments;
    const checkGrant = async (tx: TenantTransaction) => {
      const row = await tx.queryOne<{ config: unknown }>(
        `select b.config from public.secretariat_booking_callers c
         join public.bots b on b.workspace_id=c.workspace_id and b.project_id=c.project_id and b.id=c.bot_id
         join public.leads l on l.workspace_id=c.workspace_id and l.project_id=c.project_id and l.id=$8::uuid
         join public.studio_enquiry_transfers t on t.workspace_id=l.workspace_id and t.lead_id=l.id
         where c.workspace_id=$1 and c.organizer_id=$2 and c.assignment_id=$3 and c.public_id=$4
           and c.oidc_project_id=$5 and c.subject=$6 and c.channel='webchat' and c.enabled
           and c.expires_at>clock_timestamp() and t.operation_id=$7 and t.state='accepted'`,
        [publication.workspaceId, assignment.organizerId, assignment.id, publication.config.publicId,
          projectId, claims.sub, relation.sourceId, relation.leadId]);
      const grant = readSavedBookingGrant(row?.config,"chat");
      if (grant.publicId !== publication.config.publicId || !grant.typeIds.includes(assignment.id)) denied();
    };
    await withTenantTransaction({ workspaceId: publication.workspaceId, actorId: assignment.organizerId }, checkGrant);
    const authority = { workspaceId: publication.workspaceId, publicId: publication.config.publicId,
      typeIds: [assignment.id], bindingId: relation.sourceId, relation };
    const binding = { expectedWorkspaceId: authority.workspaceId, expectedPublicId: authority.publicId,
      expectedBindingId: authority.bindingId, expectedChannel: "chat" as const, expectedTypeIds: authority.typeIds };
    if (await trustedStudioBookingKind(command.token, relation, { trustedBinding: binding }) !== "teams") denied();
    return bookingChannelJson(await dispatchTrustedBookingTool(request,"chat",authority,command,{
      async authorize(tx, fresh) {
        if (fresh.workspaceId !== publication.workspaceId || fresh.userId !== assignment.organizerId) denied();
        await checkGrant(tx);
      },
    }));
  } catch (error) { return bookingChannelError(error); }
}

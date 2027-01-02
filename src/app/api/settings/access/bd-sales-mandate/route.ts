import { getTrustedAppOrigin } from "@/lib/auth/app-origin";
import { resolveWorkspaceScopedSession } from "@/lib/auth/session";
import { crmCommandErrorResponse, crmRequestMetadata, CrmCommandError } from "@/lib/crm-command";
import { scope } from "@/lib/db/bd-sales-mandate";
import { issuePairMandate } from "@/lib/db/bd-sales-owner";

export async function POST(request: Request) {
  const headers = {"Cache-Control":"private, no-store"};
  if (process.env.VERCEL_ENV !== "production" || process.env.VERCEL_PROJECT_ID !== "prj_R32Okl6AHijTohvuKmryuTLjWMsk" ||
      process.env.CRM_BD_SALES_MANDATE_ENABLED !== "1" ||
      request.headers.get("origin") !== getTrustedAppOrigin() || request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json" || request.headers.has("authorization") ||
      new URL(request.url).search !== "?workspaceId=" + scope.workspaceId) {
    return new Response(null,{status:403,headers});
  }
  const auth = await resolveWorkspaceScopedSession(request,{permission:"crm:write",capability:"settings:manage"});
  if (!auth.ok) return auth.response;
  try {
    const input = await request.json();
    if (!input || Object.keys(input).sort().join(",") !== "approvalMode,decision,operation,projectId,validUntil" ||
        input.approvalMode !== scope.approvalMode || input.decision !== "APPROVE" || input.operation !== scope.operation || input.projectId !== scope.projectId ||
        typeof input.validUntil !== "string" || auth.session.workspaceId !== scope.workspaceId ||
        request.headers.get("x-novalure-expected-actor") !== auth.session.userId) {
      throw new CrmCommandError("MANDATE_INVALID","Invalid mandate request",403);
    }
    const result = await issuePairMandate(auth.session,input.validUntil,crmRequestMetadata(request,{}));
    return Response.json(result,{headers});
  } catch (error) { return crmCommandErrorResponse(error); }
}

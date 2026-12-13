import {resolveWorkspaceScopedSession} from "@/lib/auth/session";
import {readSecretariatRefreshReviewList} from "@/lib/booking/secretariat-refresh-review-owner-read";
import {protectRefreshReviewResponse,refreshReviewResponse as response} from "@/lib/booking/secretariat-refresh-review-response";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
// Requires a qualified private DB envelope, actual cookie/session checks and
// release approval. No runtime setting or request can turn this gate on.
const routeEnabled=false;
export async function GET(request:Request):Promise<Response> {
  if(!routeEnabled)return response({error:"Not found"},404);
  return protectRefreshReviewResponse(async()=>{
    if(new URL(request.url).search)return response({error:"Nicht verfügbar"},400);
    const auth=await resolveWorkspaceScopedSession(request,{permission:"crm:read"});
    if(!auth.ok)return auth.response;
    if(!auth.session.authenticated||auth.session.source!=="cookie"||auth.session.serviceIdentity||
      !auth.session.authSessionId||!auth.session.authIdentityId)return response({error:"Nicht verfügbar"},403);
    return response({items:await readSecretariatRefreshReviewList(auth.session)},200);
  });
}

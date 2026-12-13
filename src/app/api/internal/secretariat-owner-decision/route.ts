import {resolveWorkspaceScopedSession} from "@/lib/auth/session";
import {readSecretariatOwnerCandidate} from "@/lib/booking/secretariat-owner-candidate";
import {confirmSecretariatOwnerForm} from "@/lib/booking/secretariat-owner-confirmation";
import {parseSecretariatOwnerRequest} from "@/lib/booking/secretariat-owner-request";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;

// Deliberately closed until the exact target, protected DB ports, UI/CSRF,
// independent review and release checks are qualified. This is not a grant.
const routeEnabled=false;
const headers={"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","Vary":"Cookie",
  "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow","Referrer-Policy":"no-referrer"};
const response=(body:unknown,status:number)=>Response.json(body,{status,headers});
function protect(original:Response):Response {
  const protectedHeaders=new Headers(original.headers);
  for(const [key,value] of Object.entries(headers))protectedHeaders.set(key,value);
  return new Response(original.body,{status:original.status,statusText:original.statusText,headers:protectedHeaders});
}
const owner=(session:{source:string;role:string;serviceIdentity?:unknown;authIdentityId?:string|null;authSessionId?:string|null})=>
  session.source==="cookie"&&session.role==="owner"&&!session.serviceIdentity&&!!session.authIdentityId&&!!session.authSessionId;

async function boundedBody(request:Request):Promise<unknown> {
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>32_768))throw new Error("invalid");
  if(!request.body)throw new Error("invalid");
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  try {for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;
    if(total>32_768){await reader.cancel();throw new Error("invalid");}chunks.push(value);}}
  finally {reader.releaseLock();}
  return parseSecretariatOwnerRequest(Buffer.concat(chunks).toString("utf8"));
}

/** Protected route is intentionally unavailable while its gate is closed. */
export async function GET(request:Request):Promise<Response> {
  if(!routeEnabled)return response({error:"Not found"},404);
  const auth=await resolveWorkspaceScopedSession(request,{permission:"crm:write",capability:"settings:manage"});
  if(!auth.ok)return protect(auth.response);
  if(!owner(auth.session))return response({error:"Nicht verfügbar"},403);
  const url=new URL(request.url),ids=url.searchParams.getAll("grantId");
  if(ids.length!==1||Array.from(url.searchParams.keys()).some(key=>key!=="grantId"))return response({error:"Nicht verfügbar"},400);
  try {const result=await readSecretariatOwnerCandidate(auth.session,ids[0]!);return response(result,200);}
  catch {return response({error:"Nicht verfügbar"},403);}
}

/** resolveWorkspaceScopedSession applies the existing one-time CSRF check for
 * cookie POSTs. Request fields are only a proposed snapshot; the DB rechecks
 * the personal MFA session and every value before recording. */
export async function POST(request:Request):Promise<Response> {
  if(!routeEnabled)return response({error:"Not found"},404);
  const auth=await resolveWorkspaceScopedSession(request,{permission:"crm:write",capability:"settings:manage"});
  if(!auth.ok)return protect(auth.response);
  if(!owner(auth.session))return response({error:"Nicht verfügbar"},403);
  try {
    const raw=await boundedBody(request);
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return response({error:"Ungültige Eingabe"},400);
    const value=raw as Record<string,unknown>;
    if(Object.keys(value).sort().join(",")!=="candidate,confirmTest,digest,grantId"||value.confirmTest!==true||
      typeof value.grantId!=="string"||typeof value.digest!=="string")return response({error:"Ungültige Eingabe"},400);
    const form=new FormData();form.set("confirmTest","yes");form.set("digest",value.digest);form.set("candidate",JSON.stringify(value.candidate));
    const result=await confirmSecretariatOwnerForm(auth.session,value.grantId,form);
    return response(result,200);
  } catch(error) {
    const code=error&&typeof error==="object"&&"code" in error?String(error.code):"";
    if(code==="SECRETARIAT_CONFIRMATION_COMMITTED_EXPIRED"||code==="SECRETARIAT_CONFIRMATION_UNCONFIRMED")
      return response({error:"Der Bestätigungsstand muss zuerst geprüft werden.",code},409);
    return response({error:"Nicht verfügbar"},403);
  }
}

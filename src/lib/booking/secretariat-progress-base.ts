import "server-only";
import type {AppSession} from "@/lib/auth/session";
import {assertProjectGrant,crmPayloadDigest,CrmCommandError,withCrmRead,type TenantTransactionOptions} from "@/lib/crm-command";
import {parseSecretariatCaseProgress} from "./secretariat-progress-contract";

const unavailable=():never=>{throw new CrmCommandError("SECRETARIAT_PROGRESS_UNAVAILABLE","Case progression is not available.",403);};
type StoredBase={leadVersion:string|number;requestHash:string;response:unknown};

/** Local consistency of independently loaded CRM rows only. A matching
 * receipt is historical; it does not prove a current Studio delegation,
 * qualification, confirmed selection, recipient consent or permission. */
export function matchesSecretariatProgressBase(raw:unknown,base:StoredBase):boolean {
  try {
    const candidate=parseSecretariatCaseProgress(raw);
    if(!base.response||typeof base.response!=="object"||Array.isArray(base.response))return false;
    const response=base.response as Record<string,unknown>,receipt=response.receipt;
    if(!receipt||typeof receipt!=="object"||Array.isArray(receipt))return false;
    const proof=receipt as Record<string,unknown>,initialVersion=proof.leadVersion;
    return response.status==="COMMITTED"&&response.persisted===true&&proof.receiptId===candidate.followupReceiptId&&
      proof.workspaceId===candidate.workspaceId&&proof.projectId===candidate.projectId&&
      proof.commandDigest===candidate.followupCommandDigest&&base.requestHash===candidate.followupCommandDigest&&
      crmPayloadDigest(proof.original)===crmPayloadDigest(candidate.original)&&
      typeof initialVersion==="number"&&Number.isSafeInteger(initialVersion)&&initialVersion>0&&
      Number(base.leadVersion)===candidate.expectedLeadVersion&&candidate.expectedLeadVersion>=initialVersion;
  } catch{return false;}
}

/** Unrouted, read-only observation using a caller-supplied AppSession. The
 * future route must obtain that session from the established cookie verifier;
 * checking its fields here does not validate a browser cookie. The existing
 * CRM transaction rechecks membership/session records and project write grant.
 * It cannot create an amendment: even a match returns a blocked status because
 * current Source authority and later evidence issuers have no proven common
 * transaction boundary. */
export async function inspectSecretariatProgressBase(session:AppSession,raw:unknown,options:TenantTransactionOptions={}):Promise<
  Readonly<{state:"BASE_MATCHED_EVIDENCE_UNAVAILABLE"}>> {
  if(!session.authenticated||session.source!=="cookie"||session.serviceIdentity||!session.authSessionId||!session.authIdentityId)return unavailable();
  let candidate:ReturnType<typeof parseSecretariatCaseProgress>;
  try {candidate=parseSecretariatCaseProgress(raw);}catch{return unavailable();}
  if(candidate.workspaceId!==session.workspaceId)return unavailable();
  return withCrmRead(session,async(tx,fresh)=>{
    if(fresh.source!=="cookie"||fresh.serviceIdentity||!fresh.permissions.includes("crm:write")||
      !fresh.productPermissions.includes("pipeline:write")||fresh.userId!==session.userId||
      fresh.authSessionId!==session.authSessionId||fresh.authIdentityId!==session.authIdentityId)return unavailable();
    await assertProjectGrant(tx,fresh,candidate.projectId,true);
    const base=await tx.queryOne<StoredBase>(`select l.version as "leadVersion",r.request_hash as "requestHash",r.response
      from public.leads l join public.crm_command_receipts r on r.workspace_id=l.workspace_id and r.project_id=l.project_id
       and r.resource_id=l.id and r.id=$4::uuid and r.operation='studio.followup.confirm'
      where l.workspace_id=$1::uuid and l.project_id=$2::uuid and l.id=$3::uuid
       and l.data_classification='NOVALURE_INTERNAL' and l.data_purpose='crm_sales'`,
      [fresh.workspaceId,candidate.projectId,candidate.original.leadId,candidate.followupReceiptId]);
    if(!base||!matchesSecretariatProgressBase(candidate,base))return unavailable();
    return Object.freeze({state:"BASE_MATCHED_EVIDENCE_UNAVAILABLE" as const});
  },options);
}

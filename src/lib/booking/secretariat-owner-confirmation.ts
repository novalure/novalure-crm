import "server-only";
import type {AppSession} from "@/lib/auth/session";
import {assertCrmUuid,CrmCommandError,withCrmRead,type TenantTransactionOptions} from "@/lib/crm-command";
import {secretariatTestDecisionBytes} from "./secretariat-decision-contract";
import {validateSecretariatOwnerCandidate} from "./secretariat-owner-candidate";
import {currentTenantTransaction} from "@/lib/db/transaction-context";
import {TenantCommitDeadlineError} from "@/lib/db/tenant-client";

const denied=():never=>{throw new CrmCommandError("SECRETARIAT_CONFIRMATION_UNAVAILABLE","The confirmation is not available.",403);};
const unknown=():never=>{throw new CrmCommandError("SECRETARIAT_CONFIRMATION_UNCONFIRMED","The confirmation outcome must be checked before retrying.",503);};

/** Unrouted server operation. The caller must display the protected candidate
 * and obtain an explicit personal action with CSRF protection. This function
 * does not prove a click or recipient consent. The staged DB RPC must freshly
 * lock and validate the personal MFA session, actual title, recipient and
 * organizer against these exact bytes before it records the decision. */
export async function confirmSecretariatOwnerDecision(session:AppSession,grantId:string,rawCandidate:unknown,expectedDigest:string,
  options:TenantTransactionOptions={}):Promise<Readonly<{decisionDigest:string}>> {
  if(currentTenantTransaction()||!session.authenticated||session.source!=="cookie"||session.serviceIdentity||session.role!=="owner"||!session.authSessionId||!session.authIdentityId)return denied();
  const owner=Object.freeze({...session});
  try {assertCrmUuid(grantId);assertCrmUuid(owner.workspaceId);assertCrmUuid(owner.userId);assertCrmUuid(owner.authSessionId);assertCrmUuid(owner.authIdentityId);}
  catch{return denied();}
  let bytes:string,digest:string,latestAllowed:number,deadline="";
  try {
    const snapshot=validateSecretariatOwnerCandidate(rawCandidate,owner,grantId);
    if(!/^[a-f0-9]{64}$/.test(expectedDigest)||snapshot.digest!==expectedDigest)return denied();
    digest=snapshot.digest;bytes=secretariatTestDecisionBytes(snapshot.candidate).toString("utf8");
    latestAllowed=Math.min(Date.parse(snapshot.candidate.expiresAt),Date.parse(snapshot.candidate.ownerPreparedAt)+300_000);
  } catch{return denied();}
  let invoked=false;
  try {
    return await withCrmRead(owner,async(tx,fresh)=>{
      if(fresh.role!=="owner"||fresh.serviceIdentity||fresh.source!=="cookie"||fresh.workspaceId!==owner.workspaceId||
        fresh.userId!==owner.userId||fresh.authIdentityId!==owner.authIdentityId||fresh.authSessionId!==owner.authSessionId)return denied();
      invoked=true;
      const row=await tx.queryOne<{decisionResult:unknown}>(
        "select public.crm_secretariat_booking_decide($1::uuid,$2::uuid,$3::text) as \"decisionResult\"",
        [grantId,fresh.authSessionId,bytes]);
      const result=row?.decisionResult;
      if(!result||typeof result!=="object"||Array.isArray(result))return unknown();
      const value=result as Record<string,unknown>;
      if(Object.keys(value).sort().join(",")!=="decisionHash,validUntil"||value.decisionHash!==digest||typeof value.validUntil!=="string"||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.validUntil)||
        !Number.isFinite(Date.parse(value.validUntil))||new Date(value.validUntil).toISOString()!==value.validUntil||Date.parse(value.validUntil)>latestAllowed)return unknown();
      deadline=value.validUntil;
      return Object.freeze({decisionDigest:digest});
    },{...options,requireExplicitCommit:true,commitDeadline:()=>deadline});
  } catch(error) {
    if(error instanceof TenantCommitDeadlineError&&error.outcome==="EXPIRED")
      throw new CrmCommandError("SECRETARIAT_CONFIRMATION_COMMITTED_EXPIRED","The recorded confirmation expired and must not be used.",409);
    return invoked?unknown():denied();
  }
}

/** Parse the confirmation form without treating its hidden fields as
 * authority. The outer handler must provide CSRF protection and the actual
 * authenticated cookie session; the database rechecks all claimed facts. */
export async function confirmSecretariatOwnerForm(session:AppSession,grantId:string,form:FormData,
  options:TenantTransactionOptions={}):Promise<Readonly<{decisionDigest:string}>> {
  const confirmations=form.getAll("confirmTest"),candidates=form.getAll("candidate"),digests=form.getAll("digest");
  if(confirmations.length!==1||confirmations[0]!=="yes"||candidates.length!==1||typeof candidates[0]!=="string"||
    candidates[0].length>16_384||digests.length!==1||typeof digests[0]!=="string")return denied();
  let candidate:unknown;try{candidate=JSON.parse(candidates[0]);}catch{return denied();}
  return confirmSecretariatOwnerDecision(session,grantId,candidate,digests[0],options);
}

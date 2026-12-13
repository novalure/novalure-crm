import "server-only";
import type {AppSession} from "@/lib/auth/session";
import {assertCrmUuid,CrmCommandError,withCrmRead,type TenantTransactionOptions} from "@/lib/crm-command";
import {currentTenantTransaction} from "@/lib/db/transaction-context";
import {prepareSecretariatRefreshReviewDisplay} from "./secretariat-refresh-review-display";

const denied=():never=>{throw new CrmCommandError("SECRETARIAT_REFRESH_REVIEW_UNAVAILABLE","The review list is not available.",403);};
const instant=(value:unknown):value is string=>typeof value==="string"&&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&!value.startsWith("0000-")&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

/** Unrouted until the private envelope RPC, ACL and release are qualified.
 * It reads only DB-originated rows; the caller must obtain the session using
 * the real cookie resolver. The result is not authority for another action. */
export async function readSecretariatRefreshReviewList(session:AppSession,options:TenantTransactionOptions={}) {
  if(currentTenantTransaction()||!session.authenticated||session.source!=="cookie"||session.serviceIdentity||
    !session.authSessionId||!session.authIdentityId)return denied();
  const viewer=Object.freeze({...session});
  try {assertCrmUuid(viewer.workspaceId);assertCrmUuid(viewer.userId);assertCrmUuid(viewer.authSessionId);assertCrmUuid(viewer.authIdentityId);}
  catch{return denied();}
  let deadline="";
  try {
    return await withCrmRead(viewer,async(tx,fresh)=>{
      if(!fresh.authenticated||fresh.source!=="cookie"||fresh.serviceIdentity||fresh.workspaceId!==viewer.workspaceId||
        fresh.userId!==viewer.userId||fresh.authIdentityId!==viewer.authIdentityId||fresh.authSessionId!==viewer.authSessionId)return denied();
      const row=await tx.queryOne<{envelope:unknown}>(
        'select public.crm_booking_refresh_owner_list_envelope($1::uuid,$2::uuid,$3::uuid) as "envelope"',
        [fresh.workspaceId,fresh.userId,fresh.authSessionId]);
      if(!row?.envelope||typeof row.envelope!=="object"||Array.isArray(row.envelope))return denied();
      const value=row.envelope as Record<string,unknown>;
      if(Object.keys(value).sort().join(",")!=="items,validUntil"||!instant(value.validUntil)||
        !Array.isArray(value.items)||value.items.length>100)return denied();
      const items=value.items.map(item=>prepareSecretariatRefreshReviewDisplay(item,fresh));
      if(new Set(items.map(item=>item.taskId)).size!==items.length||
        new Set(items.map(item=>item.refreshAttemptId)).size!==items.length)return denied();
      deadline=value.validUntil;
      return Object.freeze(items);
    },{...options,requireExplicitCommit:true,commitDeadline:()=>deadline});
  } catch{return denied();}
}

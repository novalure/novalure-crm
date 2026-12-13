import "server-only";
import { createHash } from "node:crypto";
import { createSignedOAuthState, parseSignedOAuthState } from "@/lib/integrations/calendar-oauth-state";

type PersonalBinding=Readonly<{workspaceId:string;userId:string;authIdentityId:string;authSessionId:string}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const purpose="secretariat-booking-reconnect-v1" as const;
function sessionHash(binding:PersonalBinding):string {
  if(![binding.workspaceId,binding.userId,binding.authIdentityId,binding.authSessionId].every(value=>typeof value==="string"&&uuid.test(value)))
    throw new Error("SECRETARIAT_RECONNECT_STATE_INVALID");
  return createHash("sha256").update(`booking-secretariat-session-v1\0${binding.workspaceId}\0${binding.userId}\0${binding.authIdentityId}\0${binding.authSessionId}`,"utf8").digest("hex");
}

/** Correlation only. The caller must independently obtain these IDs from the
 * actual authenticated personal cookie, verify current MFA/permissions and
 * store/consume the existing booking state under a qualified DB transaction.
 * Neither a signed state nor these supplied IDs authenticate a person. */
export function createSecretariatReconnectState(binding:PersonalBinding) {
  const snapshot=Object.freeze({...binding});
  return createSignedOAuthState({provider:"microsoft",returnTo:"/booking",workspaceId:snapshot.workspaceId,userId:snapshot.userId,
    reconnectBinding:{purpose,sessionHash:sessionHash(snapshot)}});
}

/** Check the signed correlation against a freshly authenticated cookie's IDs.
 * This does not consume DB state or authorize a token exchange or write. */
export function matchSecretariatReconnectState(value:string|null,binding:PersonalBinding) {
  try {
    const snapshot=Object.freeze({...binding}),expected=sessionHash(snapshot),parsed=parseSignedOAuthState(value,"microsoft");
    if(!parsed||parsed.workspaceId!==snapshot.workspaceId||parsed.userId!==snapshot.userId||
      parsed.reconnectBinding?.purpose!==purpose||parsed.reconnectBinding.sessionHash!==expected)return null;
    return Object.freeze({nonce:parsed.nonce,workspaceId:parsed.workspaceId,userId:parsed.userId});
  }catch{return null;}
}

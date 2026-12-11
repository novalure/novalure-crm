import "server-only";
import { fetchMailboxAccountIdentity } from "@/lib/integrations/mailbox-provider";
import { normalizeMicrosoftMailboxGuid, sameMicrosoftMailboxGuid, verifyMicrosoftMailboxIdentity,
  type MicrosoftVerifiedIdentity } from "@/lib/integrations/microsoft-oidc-identity";

export const bookingMicrosoftIdentityVersion = "booking-microsoft-oidc-v1" as const;
type IdentityInput = Readonly<{ idToken:string; accessToken:string } &
  ({ flow:"authorization"; expectedNonce:string } | { flow:"refresh"; expectedIdentity:MicrosoftVerifiedIdentity })>;

/** Prepare a booking-specific proof from the same token exchange. The caller must
 * obtain the nonce from the one-time consumed booking state, or the refresh
 * identity from the locked booking connection. This function does not consume
 * state, persist the result, authorize a booking or establish an organizer. */
export async function verifySecretariatBookingMicrosoftIdentity(input:IdentityInput):Promise<Readonly<{
  version:typeof bookingMicrosoftIdentityVersion;tenantId:string;objectId:string;subject:string;
}>> {
  try {
    // Copy primitive values before the first network wait; no caller-supplied
    // account ID, key loader, client ID or provider transport is accepted.
    const idToken=input.idToken,accessToken=input.accessToken,flow=input.flow;
    const nonce=flow==="authorization"?input.expectedNonce:undefined;
    const identity=flow==="refresh"?Object.freeze({...input.expectedIdentity}):undefined;
    const clientId=process.env.MICROSOFT_CLIENT_ID?.trim()??"";
    const authority=process.env.BOOKING_MICROSOFT_AUTHORITY?.trim()||"common";
    const authorityTenant=normalizeMicrosoftMailboxGuid(authority);
    // The pilot requires an explicitly pinned tenant; generic authorities do
    // not by themselves prove the token's tenant category or intended tenant.
    if(typeof idToken!=="string"||typeof accessToken!=="string"||!accessToken||!authorityTenant)throw new Error("invalid");
    const verified=await verifyMicrosoftMailboxIdentity(flow==="authorization"
      ?{flow,idToken,clientId,expectedNonce:nonce!}
      :{flow,idToken,clientId,expectedIdentity:identity!});
    if(authorityTenant&&verified.tenantId!==authorityTenant)throw new Error("invalid");
    const account=await fetchMailboxAccountIdentity("microsoft",accessToken);
    if(!sameMicrosoftMailboxGuid(account.accountId,verified.objectId))throw new Error("invalid");
    return Object.freeze({version:bookingMicrosoftIdentityVersion,...verified});
  } catch {
    // No token, provider response, email or verification failure details escape.
    throw new Error("SECRETARIAT_BOOKING_IDENTITY_UNVERIFIED");
  }
}

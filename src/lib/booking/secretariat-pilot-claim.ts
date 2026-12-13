import { createAzurePilotMarker } from "./secretariat-azure-marker";
import { consumeInvitationClaim } from "./secretariat-invitation-claim";

/** Configuration comes exclusively from the private operator channel. Azure
 * activation requires a journal-qualified, nonrefreshable pilot token. */
export async function claimPilotInvitation(provider: string | undefined, capability: string | undefined,
  receipt: Readonly<{grantId:string;binding:string;expiresAt:number}>, tokenDigest: string | undefined,
  authorize: () => Promise<void>, transport: typeof fetch = fetch) {
  const deny = () => new Error("SECRETARIAT_EXTERNAL_CLAIM_UNCONFIRMED");
  if (!capability || (provider !== "azure" && provider !== "vercel")) throw deny();
  await authorize();
  if (provider === "vercel")
    return consumeInvitationClaim(capability, receipt.grantId, receipt.binding, receipt.expiresAt, authorize, transport);
  try {
    const config = JSON.parse(capability);
    if (!tokenDigest || !/^[a-f0-9]{64}$/.test(tokenDigest) || config.tokenDigest !== tokenDigest ||
        config.binding !== receipt.binding || typeof config.account !== "string") throw deny();
    const expiry = Date.parse(new URL(config.url).searchParams.get("se") ?? "");
    await createAzurePilotMarker(config.account, receipt.grantId, receipt.binding, config.url, receipt.expiresAt, transport);
    await authorize();
    if (Date.now() >= Math.min(expiry, receipt.expiresAt)) throw deny();
  } catch { throw deny(); }
}

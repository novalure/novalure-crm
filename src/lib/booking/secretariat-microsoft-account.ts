import "server-only";
import { fetchMailboxAccountIdentity } from "@/lib/integrations/mailbox-provider";
import { sameMicrosoftMailboxGuid } from "@/lib/integrations/microsoft-oidc-identity";

/** Read the account represented by the exact booking access token. This does not
 * establish organizer ownership, host authority, or a provider-write fence.
 * The caller must compare the expected ID to the locked booking connection and
 * use the same privately snapshotted token for the eventual provider request. */
export async function assertSecretariatMicrosoftTokenAccount(token: string, accountId: string | null): Promise<void> {
  if (typeof token !== "string" || !token || !sameMicrosoftMailboxGuid(accountId, accountId))
    throw new Error("SECRETARIAT_MICROSOFT_ACCOUNT_UNVERIFIED");
  try {
    const identity = await fetchMailboxAccountIdentity("microsoft", token);
    if (!sameMicrosoftMailboxGuid(identity.accountId, accountId)) throw new Error("mismatch");
  } catch {
    // Neither the provider response, access token nor account label belongs in logs.
    throw new Error("SECRETARIAT_MICROSOFT_ACCOUNT_UNVERIFIED");
  }
}

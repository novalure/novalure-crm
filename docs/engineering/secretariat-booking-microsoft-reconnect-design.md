# Secretariat pilot: Microsoft booking identity reconnect

Status: design only. The existing pilot remains closed. This document neither
issues an authorization nor establishes an organizer's consent or identity.

The booking start path uses `getOAuthAuthorizationUrl`, whose Microsoft scope
set already includes `openid` and `User.Read`. The local draft sends the nonce
from the signed booking state to Microsoft and exposes it to the server only
after the one-use state consume. A separate local verifier checks the signed ID
token and `/me` account against a GUID-pinned booking tenant. Neither is yet
connected to the protected identity writer. The booking callback exchanges the
code and `saveBookingOAuthConnection` records a Graph `/me` account ID, but does
not currently validate an ID token or persist its tenant and subject. Refresh
also replaces the access token without an independent `/me` identity check.
The separately verified mailbox identity and its credentials are not authority
for this booking connection.

The existing-path change to qualify, before activation, is:

1. Complete qualification of the booking-specific authorization start, which
   now passes a fresh,
   state-bound Microsoft OIDC nonce to the existing authorization URL; consume
   the signed state once for the same workspace, actor and provider, and return
   that nonce only to the server-side callback. Preserve PKCE and all existing
   booking permissions. Do not equate state validation with ID-token validation;
   a database-backed one-time consume test is still required.
2. In that callback validate the returned ID token using the existing
   `verifyMicrosoftMailboxIdentity` primitive with the booking OAuth client ID
   and consumed nonce. Read `/me` with the access token from the same exchange;
   require its account ID to equal the verified object ID. Missing, invalid,
   expired, wrong-audience, wrong-tenant, wrong-nonce or ambiguous values deny.
3. Add a separately reviewed booking-specific persisted tenant/object/subject
   binding to the existing booking connection and use a locked, revision-aware
   transaction to prevent a reconnect from silently taking over another binding.
   Migrate existing connections as unverified, never infer verified values from
   a label, a mailbox connection, an unverified JWT or request body. Until a
   personal booking reconnect completes, the pilot denies the operation.
4. On refresh use the pinned booking tenant and verify the new ID token against
   the stored identity when the provider supplies the required proof; otherwise
   fail closed and require the existing personal booking reconnect. Read `/me`
   using the actual token and compare with the stored account. Qualify rotation,
   disconnect, concurrency and uncertain-commit behavior before use.
5. Before any pilot effect, recheck the actual privately snapshotted token via
   the existing read-only `/me` helper and compare it with the same locked
   connection, its revision, selected calendar and owner decision. An account ID
   match alone does not establish that the account owns the selected calendar or
   that an event's organizer address belongs to it; delegated calendars, aliases
   and absent or ambiguous provider fields remain denied until a separately
   reviewed authoritative binding exists. Hold the qualified executor/provider
   fence across the actual effect; the current callback and mock tests do not
   establish that boundary.

No additional scope or new provider-write API is proposed. Tests must cover
nonce replay and substitution, ID-token signature/audience/tenant failures,
account and connection changes, refresh and reconnect races, identity mismatch,
delegated calendars, missing organizer evidence and loss of provider responses.
Only synthetic data and mocked provider transport may be used for development;
no real reconnect, consent, calendar write or production activation follows from
this design.

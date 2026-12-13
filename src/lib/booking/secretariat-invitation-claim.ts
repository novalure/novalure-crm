/** Both the operator's revocation and this claim create the SAME permanent
 * marker. The successful create is the last cancellable dispatch boundary.
 * A missing reply cannot release a claim. Only reconcile its transaction. */
export async function consumeInvitationClaim(
  capability: string | undefined, grantId: string, binding: string, proofExpiry: number,
  authorizeEffect: () => Promise<void>,
  transport: typeof fetch = fetch,
): Promise<void> {
  const unavailable = () => new Error("SECRETARIAT_EXTERNAL_CLAIM_UNCONFIRMED");
  try {
    if (!capability || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(grantId) || !/^[0-9a-f]{64}$/.test(binding)) throw unavailable();
    const config = JSON.parse(capability);
    if (config.binding !== binding) throw unavailable();
    const url = new URL(config.url);
    const path = `secretariat/invitations/${grantId}`;
    const params = url.searchParams;
    const expiry = Number(params.get("vercel-blob-valid-until"));
    if (url.origin !== "https://vercel.com" || url.pathname !== "/api/blob/" || url.username || url.password || url.hash ||
        new Set(params.keys()).size !== Array.from(params.keys()).length || params.get("pathname") !== path ||
        !params.get("vercel-blob-delegation") || !params.get("vercel-blob-signature") ||
        !Number.isSafeInteger(expiry) || !Number.isSafeInteger(proofExpiry) || Math.min(expiry, proofExpiry) <= Date.now() ||
        params.get("vercel-blob-add-random-suffix") !== "false" || params.get("vercel-blob-allow-overwrite") !== "false" ||
        Array.from(params.keys()).some(key => /ttl|callback/i.test(key))) throw unavailable();
    const response = await transport(url, { method: "PUT", body: binding, cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(5000) });
    if (response.status !== 200 && response.status !== 201) throw unavailable();
    const result = await response.json();
    if (result.pathname !== path || Math.min(expiry, proofExpiry) <= Date.now()) throw unavailable();
    // The SQL session/receipt may have expired while the marker was committed.
    // A denial leaves the marker consumed and never opens a replacement claim.
    await authorizeEffect();
    if (Math.min(expiry, proofExpiry) <= Date.now()) throw unavailable();
  } catch {
    // Transport errors may contain the capability URL. Never propagate them.
    throw unavailable();
  }
}

/** Isolated transport candidate. The issuer chooses the account independently
 * of the capability. No production provider selection or credential fallback. */
export async function createAzurePilotMarker(account: string, grantId: string, binding: string,
  capability: string, validUntil: number, transport: typeof fetch): Promise<void> {
  const deny = () => new Error("SECRETARIAT_AZURE_MARKER_UNCONFIRMED");
  try {
    const url = new URL(capability), query = url.searchParams;
    const now = Date.now(), expiry = Date.parse(query.get("se") ?? "");
    const allowed = new Set(["sp","sr","sv","spr","st","se","sig","skoid","sktid","skt","ske","sks","skv"]);
    if (!/^[a-z0-9]{3,24}$/.test(account) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(grantId) ||
        !/^[0-9a-f]{64}$/.test(binding) || url.origin !== "https://"+account+".blob.core.windows.net" ||
        url.pathname !== "/secretariat-pilot/"+grantId || url.username || url.password || url.hash ||
        Array.from(query.keys()).some(key => !allowed.has(key) || query.getAll(key).length !== 1) ||
        !["sv","sig","skoid","sktid","skt","ske","skv"].every(key => query.get(key)) ||
        query.get("spr") !== "https" || query.get("sp") !== "c" || query.get("sr") !== "b" || query.get("sks") !== "b" ||
        !Number.isSafeInteger(validUntil) || !Number.isFinite(expiry) || expiry > validUntil || expiry <= now ||
        expiry > now + 300_000) throw deny();
    const response = await transport(url,{method:"PUT",body:binding,redirect:"error",cache:"no-store",
      signal:AbortSignal.timeout(5000),headers:{"x-ms-version":"2023-11-03","x-ms-blob-type":"BlockBlob","If-None-Match":"*"}});
    if (response.status !== 201 || !response.headers.get("etag") || !response.headers.get("x-ms-request-id") ||
        Date.now() >= expiry) throw deny();
  } catch { throw deny(); }
}
